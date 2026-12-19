import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { TaskRow } from '../db/orchestration-records'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-model-catalog-wire'
import { deny, enforcing, policyForHost, type Admission } from './worker-policy'

export function verifyListing(
  selected: Admission['selected'],
  listing: AgentSessionModelCatalogResult,
  now: number
) {
  if (
    listing.origin === 'unknown' ||
    listing.listingInProgress ||
    listing.waitExpired ||
    listing.unavailable ||
    !Number.isFinite(listing.fetchedAt) ||
    listing.fetchedAt > now ||
    now - listing.fetchedAt > 300000
  ) {
    deny('catalog_unverified')
  }
  const matches = listing.models.filter((m) => m.id === selected.model)
  const model = matches[0]
  if (
    matches.length !== 1 ||
    model.effortsKnown === false ||
    !model.efforts.some((e) => e.value === selected.effort)
  ) {
    deny('selection_unverified')
  }
}

export async function verifyHost(
  runtime: OrcaRuntimeService,
  admission: Admission,
  workspace: { id: string; repoId: string } | undefined,
  mode: string,
  agent: string | undefined,
  preferences?: { model?: string; effort?: string }
) {
  const { selected } = admission
  if (
    !workspace ||
    (mode === 'structured' ? 'chat' : mode) !== selected.surface ||
    agent !== selected.agent ||
    preferences?.model !== selected.model ||
    preferences.effort !== selected.effort
  ) {
    deny('placement_changed')
  }
  const context = await runtime.detectProjectLaunchContext(workspace.repoId, selected.agent)
  const location = context.executionContext
  if (
    location.kind !== 'host' ||
    location.projectRuntime.status !== 'resolved' ||
    !['windows-host', 'local-host'].includes(location.projectRuntime.runtime.kind) ||
    !context.agents.includes(selected.agent)
  ) {
    deny('host_unverified')
  }
  const workspacePath = await runtime.resolveStructuredAgentCatalogWorkspacePath(
    `id:${workspace.id}`
  )
  if (!workspacePath) {
    deny('workspace_unverified')
  }
  const catalog = await runtime.structuredAgentModelCatalog()
  if (!catalog) {
    deny('catalog_unverified')
  }
  const listing = await catalog.read({
    agent: selected.agent,
    workspacePath,
    waitForListing: true,
    progress: false
  })
  verifyListing(selected, listing, Date.now())
}

function taskRoot(db: OrchestrationDb, task: TaskRow) {
  const visited = new Set<string>()
  let cursor = task
  while (cursor.parent_id !== null) {
    if (visited.has(cursor.id)) {
      deny('cyclic_lineage')
    }
    visited.add(cursor.id)
    const parent = db.getTask(cursor.parent_id)
    if (!parent || parent.run_id !== task.run_id) {
      deny('unknown_lineage')
    }
    cursor = parent
  }
  return cursor.id
}

type Slot = {
  id: string
  runId: string
  root: string | null
  depth: number
  epoch: string | null
  digest: string | null
}
const slotsSql = `SELECT d.id, d.run_id runId, d.depth, w.runtime_epoch epoch,
 json_extract(w.start_options,'$.policy.root') root,
 json_extract(w.start_options,'$.policy.digest') digest
 FROM worker_dispatches w LEFT JOIN dispatch_contexts d ON d.id=w.dispatch_id
 WHERE w.state IN ('starting','ready','start_unknown','stopping','stop_unknown')
 OR d.status IN ('pending','dispatched')`

/** The existing starting row is the reservation. A rollback undoes the Task claim and receipt too. */
export function reserveWorker(
  db: OrchestrationDb,
  admission: Admission | undefined,
  task: TaskRow,
  creator: string | null,
  depth: number,
  epoch?: string,
  retry?: string
) {
  if (!enforcing() && !admission) {
    return
  }
  if (!admission || !epoch || !db.db.isTransaction) {
    deny('missing_reservation')
  }
  const { digest, limits } = admission.policy
  if (policyForHost()?.policy.digest !== digest) {
    deny('policy_changed')
  }
  if (db.getPeerRun(task.run_id)) {
    deny('peer_run')
  }
  const root = taskRoot(db, task)
  const slots = db.db.prepare(slotsSql).all() as Slot[]
  const unmanaged = db.db
    .prepare(`SELECT 1 FROM dispatch_contexts d
    WHERE d.status IN ('pending','dispatched')
    AND NOT EXISTS (SELECT 1 FROM worker_dispatches w WHERE w.dispatch_id=d.id) LIMIT 1`)
    .get()
  if (unmanaged || slots.some((s) => !s.root || !s.id || !s.digest)) {
    deny('unmanaged_work')
  }
  if (depth > limits.maxDepth) {
    deny('depth_limit')
  }
  if (creator || depth > 1) {
    const parent = slots.find((s) => s.id === creator)
    if (
      !parent ||
      parent.epoch !== epoch ||
      parent.digest !== digest ||
      parent.depth + 1 !== depth ||
      parent.root !== root ||
      parent.runId !== task.run_id
    ) {
      deny('parent_unverified')
    }
  }
  if (retry) {
    const previous = db.getDispatchContextById(retry)
    const worker = db.getWorkerDispatch(retry)
    if (
      !previous ||
      !worker ||
      previous.depth !== depth ||
      previous.task_id !== task.id ||
      slots.some((s) => s.id === retry)
    ) {
      deny('retry_unverified')
    }
    const prior = JSON.parse(worker.start_options).policy
    if (prior?.root !== root || prior.role !== admission.role) {
      deny('retry_lineage')
    }
  }
  if (slots.length >= limits.runtime) {
    deny('runtime_limit')
  }
  if (
    limits.run !== undefined &&
    slots.filter((s) => s.runId === task.run_id).length >= limits.run
  ) {
    deny('run_limit')
  }
  if (slots.filter((s) => s.root === root).length >= limits.rootTask) {
    deny('root_limit')
  }
  return { digest, root, role: admission.role, selected: admission.selected }
}
