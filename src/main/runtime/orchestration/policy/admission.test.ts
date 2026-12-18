import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { verifyWorkerAcquisition } from './acquisition'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { observeWorkerStart } from './worker-policy'
import { verifyHost, verifyListing } from './admission'
import { claimWorkerRestartResume } from '../db/worker-dispatch/worker-restart-resume'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'

const config = `version: 1
limits: {runtime: 3, rootTask: 2, maxDepth: 1}
nativeDelegation: outsideScope
roles:
  build: {agent: codex, model: gpt-5.4, effort: high, surface: chat}
  review: {agent: claude, model: sonnet, effort: high, surface: chat}
  candidate: {agent: dsh, model: deepseek/test, effort: high, surface: chat}
  agy: {agent: antigravity, model: gemini-4-neon, effort: high, surface: chat}
`
let dir: string
let db: OrchestrationDb
function configure(source = config) {
  const path = join(dir, 'policy.yaml')
  writeFileSync(path, source)
  vi.stubEnv('ORCA_WORKER_POLICY_MODE', 'enforce')
  vi.stubEnv('ORCA_WORKER_POLICY_FILE', path)
}
function open() {
  return new OrchestrationDb(join(dir, 'test.db'))
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-reservations-'))
  configure()
  db = open()
})
afterEach(() => {
  db.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})
function task(parentId?: string) {
  return db.createTask({ runId: 'run_legacy_local', spec: 'work', parentId }).id
}
function start(taskId: string, requestId = taskId, connection = db) {
  return connection.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 8,
    taskId,
    runtimeEpoch: 'test',
    mutationReceipt: {
      callerFingerprint: 'test',
      method: 'orchestration.workerStart',
      requestId,
      payloadHash: taskId
    },
    admission: observeWorkerStart({ role: 'build' }),
    startOptions: { agent: 'codex' }
  })
}
describe('transactional worker policy', () => {
  it('checks nested depth, acquisition and policy drift on the same claim', () => {
    const parent = start(task())
    const session = testOrcaSessionId('7d2e4a1b-9c3f-4e8a-8b12-3f4a5b6c7d8e')
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET assignee_orca_session_id=?, status='dispatched' WHERE id=?"
      )
      .run(session, parent.dispatch.id)
    const child = task(parent.task.id)
    const nested = () =>
      db.createStartingWorkerDispatch({
        creator: { kind: 'session', orcaSessionId: session },
        maxDepth: 8,
        taskId: child,
        runtimeEpoch: 'test',
        admission: observeWorkerStart({ role: 'build' }),
        startOptions: {}
      })
    expect(nested).toThrow('depth_limit')
    const record = {
      provider: 'codex',
      options: { model: 'gpt-5.4', effort: 'high' },
      providerHandleChain: []
    }
    verifyWorkerAcquisition(db, session, 'test', record)
    expect(() => verifyWorkerAcquisition(db, session, 'restart', record)).toThrow(
      'worker_resume_unverified'
    )
    expect(() =>
      verifyWorkerAcquisition(db, session, 'test', { ...record, providerHandleChain: [{}] })
    ).toThrow('worker_resume_unverified')
    configure(config.replace('maxDepth: 1', 'maxDepth: 2'))
    expect(nested).toThrow('parent_unverified')
    expect(() => verifyWorkerAcquisition(db, session, 'test', record)).toThrow(
      'worker_resume_unverified'
    )
  })
  it('reclaims a failed start only for a new accepted retry with matching role', () => {
    const previous = start(task())
    db.failWorkerStart(previous.dispatch.id, 'agent_readiness', 'refused')
    const retry = (role: string) =>
      db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 8,
        taskId: previous.task.id,
        retryOf: previous.dispatch.id,
        runtimeEpoch: 'test',
        admission: observeWorkerStart({ role }),
        startOptions: {}
      })
    expect(() => retry('review')).toThrow('retry_lineage')
    expect(retry('build').worker.state).toBe('starting')
  })
  it('checks the optional run limit independently', () => {
    configure(config.replace('runtime: 3', 'runtime: 3, run: 1'))
    start(task())
    expect(() => start(task())).toThrow('run_limit')
  })
  it('reserves once and rolls back failed claims across handles and restart', () => {
    const root = task()
    const tasks = Array.from({ length: 20 }, () => task(root))
    const other = open()
    try {
      const results = tasks.map((id, i) => {
        try {
          return start(id, id, i % 2 ? other : db).dispatch.id
        } catch (e) {
          expect(String(e)).toContain('root_limit')
          return null
        }
      })
      expect(results.filter(Boolean)).toHaveLength(2)
      expect(db.getMutationReceipt('test', tasks[2])).toBeFalsy()
      expect(db.getTask(tasks[2])?.status).toBe('ready')
      expect(() => start(tasks[0])).toThrow('durable acceptance')
      db.close()
      db = open()
      expect(() => start(tasks[2])).toThrow('root_limit')
      start(task())
      expect(() => start(task())).toThrow('runtime_limit')
    } finally {
      other.close()
    }
  })
  it.each(['starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown'])(
    'holds %s until terminal settlement',
    (state) => {
      configure(config.replace('runtime: 3', 'runtime: 1'))
      const id = start(task()).dispatch.id
      db.db.prepare('UPDATE worker_dispatches SET state=? WHERE dispatch_id=?').run(state, id)
      expect(() => start(task())).toThrow('runtime_limit')
      expect(claimWorkerRestartResume(db, id)).toBeNull()
      db.db.prepare("UPDATE dispatch_contexts SET status='completed' WHERE id=?").run(id)
      db.db.prepare("UPDATE worker_dispatches SET state='succeeded' WHERE dispatch_id=?").run(id)
      expect(start(task()).worker.state).toBe('starting')
    }
  )
  it('blocks existing assignments, disabled delegation without proof, and unknown settings', () => {
    expect(() =>
      db.createDispatchContext({
        taskId: task(),
        creator: { kind: 'system' },
        maxDepth: 1,
        assigneeHandle: 'term_x'
      })
    ).toThrow('direct_dispatch')
    configure(config.replace('maxDepth: 1', 'maxDepth: 0'))
    expect(() => start(task())).toThrow('depth_limit')
    configure(config.replace('outsideScope', 'disabledRequired'))
    for (const role of ['build', 'review', 'candidate', 'agy']) {
      expect(() => observeWorkerStart({ role })).toThrow('native_delegation_unverified')
    }
    configure('invalid')
    expect(() => observeWorkerStart({ role: 'build' })).toThrow('invalid_policy')
  })
  it('requires an exact observed catalog row and effort', () => {
    expect(() => observeWorkerStart({ role: 'candidate' })).toThrow('dsh_unverified')
    for (const role of ['build', 'review', 'agy']) {
      const { selected } = observeWorkerStart({ role })!
      expect(() => verifyListing(selected, { origin: 'unknown' }, 5)).toThrow('catalog_unverified')
      const model = {
        id: selected.model,
        label: 'test',
        isDefault: false,
        efforts: [{ value: 'high', label: 'high' }]
      }
      expect(() =>
        verifyListing(selected, { origin: 'probe', models: [model], fetchedAt: 1 }, 5)
      ).not.toThrow()
      expect(() =>
        verifyListing(selected, { origin: 'probe', models: [model, model], fetchedAt: 1 }, 5)
      ).toThrow('selection_unverified')
    }
  })
  it.each(['wsl', 'ssh', 'remote'])(
    'refuses nonlocal %s execution before catalog access',
    async (kind) => {
      const harness = createOrchestrationRpcHarness()
      const {
        ctx: { runtime }
      } = harness.setup()
      try {
        vi.spyOn(runtime, 'detectProjectLaunchContext').mockResolvedValue({
          agents: ['codex'],
          executionContext: {
            kind: 'host',
            projectRuntime: { status: 'resolved', runtime: { kind } }
          }
        } as never)
        await expect(
          verifyHost(
            runtime,
            observeWorkerStart({ role: 'build' })!,
            { id: 'test', repoId: 'repo' },
            'structured',
            'codex',
            { model: 'gpt-5.4', effort: 'high' }
          )
        ).rejects.toThrow('host_unverified')
      } finally {
        harness.cleanup()
      }
    }
  )
  it('denies a Runtime request before creating a worker', async () => {
    const harness = createOrchestrationRpcHarness()
    const { ctx } = harness.setup()
    try {
      await expect(
        harness.call(
          'orchestration.workerStart',
          { from: 'term_coord', spec: 'test', role: 'build', on: 'remote' },
          ctx
        )
      ).rejects.toThrow('remote')
      await expect(
        harness.call(
          'orchestration.workerStart',
          { from: 'term_coord', spec: 'test', role: 'build', terminal: 'term_x' },
          ctx
        )
      ).rejects.toThrow('reuse')
    } finally {
      harness.cleanup()
    }
  })
})
