import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { sendStructuredWorkerPreamble } from '../../rpc/methods/orchestration/structured-workers/orchestration-structured-worker-session'
import { settleRestartCutStart } from '../workers/turn-stops/awaiting-worker-start-report'
import { formatOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { workerSelectionRefusal } from '../../../native-chat/agent-session-wire/options/worker-selection-lock'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  activeSelection,
  reconcileUnboundWorker,
  checkBrief,
  observeSelection,
  markWorkerChat,
  verifyWorkerAcquisition
} from './acquisition'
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
  it('fences a crash after persistent chat creation before ownership binding', async () => {
    const initial = start(task())
    const session = testOrcaSessionId('7d2e4a1b-9c3f-4e8a-8b12-3f4a5b6c7d8e')
    markWorkerChat(db, initial.dispatch.id, session)
    const record = {
      provider: 'codex',
      options: { model: 'gpt-5.4', effort: 'high' },
      providerHandleChain: []
    }
    expect(() => verifyWorkerAcquisition(db, session, 'test', record)).toThrow(
      'worker_resume_unverified'
    )
    const interrupted = await createQueuedMessageTestRig({ sessionId: session, restartable: true })
    try {
      expect(interrupted.store.getRecord(session)?.sessionId).toBe(session)
      db.close()
      await interrupted.crashRestartHostFromDisk()
      db = open()
      const recovered = interrupted.store.getRecord(session)
      expect(recovered?.sessionId).toBe(session)
      expect(() => verifyWorkerAcquisition(db, session, 'new', recovered!)).toThrow(
        'worker_resume_unverified'
      )
      expect(interrupted.dispatch).not.toHaveBeenCalled()
    } finally {
      await interrupted.dispose()
    }
    verifyWorkerAcquisition(db, 'ordinary', 'new', record)
    expect(() => verifyWorkerAcquisition(db, session, 'new', record)).toThrow(
      'worker_resume_unverified'
    )
    const settled = settleRestartCutStart(db, initial.dispatch.id, {
      getRuntimeId: () => 'new',
      notifyMessageArrived: vi.fn()
    })
    expect(settled?.state).toBe('start_unknown')
    expect(
      await reconcileUnboundWorker(db, initial.dispatch.id, session, async () => ({
        stopped: false
      }))
    ).toBe(false)
    expect(db.getWorkerDispatch(initial.dispatch.id)?.state).toBe('start_unknown')
    expect(
      await reconcileUnboundWorker(db, initial.dispatch.id, session, async () => ({
        stopped: true
      }))
    ).toBe(true)
    expect(db.getWorkerDispatch(initial.dispatch.id)?.state).toBe('failed')
    expect(() => verifyWorkerAcquisition(db, session, 'new', record)).toThrow(
      'worker_resume_unverified'
    )
  })
  it('runs a deterministic worker double from preamble check to settled report, holding the selection lock only while active', async () => {
    const session = testOrcaSessionId('7d2e4a1b-9c3f-4e8a-8b12-3f4a5b6c7d8e')
    const taskId = db.createTask({ runId: 'run_legacy_local', spec: 'sum 2 3' }).id
    const { dispatch } = start(taskId)
    markWorkerChat(db, dispatch.id, session)
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: formatOrcaSessionAddress(session),
      paneKey: null,
      processIncarnation: null,
      worktreeId: 'repo::worktree',
      effects: [],
      setupState: 'not_applicable'
    })
    const record = {
      provider: 'codex',
      options: { model: 'gpt-5.4', effort: 'high' },
      providerHandleChain: []
    }
    verifyWorkerAcquisition(db, session, 'test', record)
    checkBrief(db, dispatch.id, session, record)
    const deps = { workerSelectionLock: (id: string) => activeSelection(db, id) }
    expect(workerSelectionRefusal(deps, session, record)).toBeUndefined()
    expect(workerSelectionRefusal(deps, session, { key: 'model' })?.ok).toBe(false)
    expect(workerSelectionRefusal(deps, session, { key: 'effort' })?.ok).toBe(false)
    expect(
      workerSelectionRefusal(deps, session, { ...record, selection: { model: 'other' } })?.ok
    ).toBe(false)
    expect(workerSelectionRefusal(deps, 'normal', { key: 'model' })).toBeUndefined()
    const rig = await createQueuedMessageTestRig({ sessionId: session, hostDeps: deps })
    let result: string
    try {
      const fence = rig.store.requireWritableRecord(session).lease.runtimeFence
      await rig.store.replaceSessionOptions({
        sessionId: session,
        fence,
        options: record.options,
        now: Date.now()
      })
      checkBrief(db, dispatch.id, session, rig.store.requireWritableRecord(session))
      const receipt = await sendStructuredWorkerPreamble({
        host: rig.host,
        sessionId: session,
        dispatchId: dispatch.id,
        preamble: db.getTask(taskId)!.spec,
        from: { kind: 'agent', senders: [], orchestration: null },
        budgetMs: 300
      })
      expect(receipt).toBe('pending')
      await vi.waitFor(() => expect(rig.dispatch).toHaveBeenCalledTimes(1), { timeout: 5000 })
      const message = rig.dispatch.mock.calls[0][0]
      expect(message.executionOptions).toMatchObject(record.options)
      const block = message.body.blocks.find((b) => b.type === 'text')
      if (!block || block.type !== 'text') {
        throw new Error('missing test task')
      }
      expect(block.text).toBe('sum 2 3')
      await rig.settleAccepted(message.clientMessageId, 'policy-test')
      expect((await rig.submission(message.clientMessageId))?.dispatchState).toBe('accepted')
      db.markWorkerDispatchReady(dispatch.id)
      result = String(
        block.text
          .split(' ')
          .slice(1)
          .reduce((n, s) => n + Number(s), 0)
      )
    } finally {
      await rig.dispose()
    }
    expect(
      db.settleWorkerReport({ dispatchId: dispatch.id, taskId, outcome: 'succeeded', result })
    ).toMatchObject({ action: 'settled' })
    expect(db.getWorkerDispatch(dispatch.id)?.state).toBe('succeeded')
    expect(db.getTask(taskId)).toMatchObject({ status: 'completed', result: '5' })
    expect(workerSelectionRefusal(deps, session, { key: 'model' })).toBeUndefined()
  })
  it('records Claude Fast mode drift only in enforce mode', () => {
    const session = 'claude-worker'
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 8,
      taskId: task(),
      runtimeEpoch: 'test',
      admission: observeWorkerStart({ role: 'review' }),
      startOptions: {}
    })
    markWorkerChat(db, dispatch.id, session)
    vi.stubEnv('ORCA_WORKER_POLICY_MODE', 'audit')
    observeSelection(db, session, { fastMode: true })
    vi.stubEnv('ORCA_WORKER_POLICY_MODE', 'enforce')
    expect(activeSelection(db, session)?.drift).toBeNull()
    observeSelection(db, session, { fastMode: true })
    expect(activeSelection(db, session)?.drift).toBe(1)
  })
  it('blocks later sends after a provider reports drift', () => {
    const session = 'worker'
    const { dispatch } = start(task())
    markWorkerChat(db, dispatch.id, session)
    observeSelection(db, session, { model: 'different' })
    expect(activeSelection(db, session)?.drift).toBe(1)
    expect(
      workerSelectionRefusal({ workerSelectionLock: (id) => activeSelection(db, id) }, session, {
        provider: 'codex',
        options: { model: 'gpt-5.4', effort: 'high' }
      })?.ok
    ).toBe(false)
  })
  it('checks nested depth, acquisition and policy drift on the same claim', () => {
    const parent = start(task())
    const session = testOrcaSessionId('7d2e4a1b-9c3f-4e8a-8b12-3f4a5b6c7d8e')
    markWorkerChat(db, parent.dispatch.id, session)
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
