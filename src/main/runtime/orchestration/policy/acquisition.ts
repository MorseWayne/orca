import type { OrchestrationDb } from '../db/orchestration-db'
import { deny, enforcing, policyForHost } from './worker-policy'

/** A known worker can only acquire a fresh provider conversation under the original claim. */
export function verifyWorkerAcquisition(
  db: OrchestrationDb,
  session: string,
  epoch: string,
  record: {
    provider: string
    providerHandleChain: readonly unknown[]
    options?: Readonly<Record<string, string>>
  }
) {
  const rows = db.db
    .prepare(`SELECT d.assignee_orca_session_id bound, json_extract(w.start_options,'$.policy.session') marked, w.runtime_epoch epoch, w.state, d.status,
 json_extract(w.start_options,'$.policy.digest') digest,
 json_extract(w.start_options,'$.policy.role') role
 FROM dispatch_contexts d LEFT JOIN worker_dispatches w ON w.dispatch_id=d.id
 WHERE d.assignee_orca_session_id=? OR json_extract(w.start_options,'$.policy.session')=? LIMIT 2`)
    .all(session, session) as {
    bound: string | null
    marked: string | null
    epoch: string | null
    state: string | null
    status: string
    digest: string | null
    role: string | null
  }[]
  if (!rows.length) {
    return
  }
  const row = rows[0]
  const policy = policyForHost()?.policy
  const selected =
    policy && row.role && Object.hasOwn(policy.roles, row.role) && policy.roles[row.role]
  if (
    rows.length !== 1 ||
    row.bound !== session ||
    row.marked !== session ||
    row.epoch !== epoch ||
    row.state !== 'starting' ||
    !['pending', 'dispatched'].includes(row.status) ||
    record.providerHandleChain.length ||
    !selected ||
    policy?.digest !== row.digest ||
    selected.agent !== record.provider ||
    (selected.agent === 'claude' && record.options?.fastMode !== 'false') ||
    selected.model !== record.options?.model ||
    selected.effort !== record.options?.effort
  ) {
    deny('worker_resume_unverified')
  }
}

/** Commit the association before the first write to the separate chat store. */
export function markWorkerChat(db: OrchestrationDb, dispatch: string, session: string) {
  if (!enforcing()) {
    return
  }
  if (
    db.db.isTransaction ||
    db.db
      .prepare(`UPDATE worker_dispatches
 SET start_options=json_set(start_options,'$.policy.session',?)
 WHERE dispatch_id=? AND state='starting' AND json_extract(start_options,'$.policy.digest') IS NOT NULL
 AND json_extract(start_options,'$.policy.session') IS NULL`)
      .run(session, dispatch).changes !== 1
  ) {
    deny('worker_marker_failed')
  }
}

export function managedSession(worker: { start_options: string }): string | undefined {
  let value: unknown
  try {
    value = JSON.parse(worker.start_options)?.policy?.session
  } catch {
    return undefined
  }
  return typeof value === 'string' ? value : undefined
}

export function activeSelection(db: OrchestrationDb | null, session: string) {
  if (!enforcing() || !db) {
    return
  }
  const row = db.db
    .prepare(`SELECT w.dispatch_id dispatch, json_extract(w.start_options,'$.policy.selected.agent') agent,
 json_extract(w.start_options,'$.policy.selected.model') model,
 json_extract(w.start_options,'$.policy.selected.effort') effort,
 json_extract(w.start_options,'$.policy.drift') drift
 FROM worker_dispatches w JOIN dispatch_contexts d ON w.dispatch_id=d.id
 WHERE (d.assignee_orca_session_id=? OR json_extract(w.start_options,'$.policy.session')=?)
 AND json_extract(w.start_options,'$.policy.digest') IS NOT NULL
 AND (w.state IN ('starting','ready','start_unknown','stopping','stop_unknown') OR d.status IN ('pending','dispatched')) LIMIT 1`)
    .get(session, session) as
    | { dispatch: string; agent: string; model: string; effort: string; drift: number | null }
    | undefined
  return row
}

export function checkBrief(
  db: OrchestrationDb,
  dispatch: string,
  session: string,
  record: { provider: string; options?: Readonly<Record<string, string>> }
) {
  const worker = db.getWorkerDispatch(dispatch)
  const selected = activeSelection(db, session)
  if (
    !worker ||
    managedSession(worker) !== session ||
    db.getDispatchContextById(dispatch)?.assignee_orca_session_id !== session ||
    !selected ||
    selected.dispatch !== dispatch ||
    selected.drift ||
    selected.agent !== record.provider ||
    (selected.agent === 'claude' && record.options?.fastMode !== 'false') ||
    selected.model !== record.options?.model ||
    selected.effort !== record.options?.effort
  ) {
    deny('worker_selection_unverified')
  }
}

export function observeSelection(
  db: OrchestrationDb | null,
  session: string,
  observed: { model?: string | null; effort?: string | null; fastMode?: boolean }
) {
  const lock = activeSelection(db, session)
  if (
    !db ||
    !lock ||
    lock.drift ||
    ((lock.agent !== 'claude' || observed.fastMode === undefined || observed.fastMode === false) &&
      (!observed.model || observed.model === lock.model) &&
      (!observed.effort || observed.effort === lock.effort))
  ) {
    return
  }
  db.db
    .prepare(
      "UPDATE worker_dispatches SET start_options=json_set(start_options,'$.policy.drift',1) WHERE dispatch_id=?"
    )
    .run(lock.dispatch)
  console.warn('[worker-policy] provider_selection_changed', lock.dispatch)
}

/** A marker alone cannot prove the separate chat store never committed. Keep the slot until close is proven. */
export async function reconcileUnboundWorker(
  db: OrchestrationDb,
  dispatchId: string,
  session: string,
  close: () => Promise<{ stopped: boolean; whenStartEnds?: Promise<boolean> }>
) {
  const outcome = await close()
  if (!outcome.stopped && !(await outcome.whenStartEnds)) {
    return false
  }
  const worker = db.getWorkerDispatch(dispatchId)
  const dispatch = db.getDispatchContextById(dispatchId)
  if (
    !dispatch ||
    worker?.state !== 'start_unknown' ||
    managedSession(worker) !== session ||
    dispatch.assignee_orca_session_id
  ) {
    return false
  }
  return (
    db.settleWorkerReport({
      taskId: dispatch.task_id,
      dispatchId,
      outcome: 'failed',
      result: 'Worker chat closed after restart before task delivery.'
    }).action === 'settled'
  )
}
