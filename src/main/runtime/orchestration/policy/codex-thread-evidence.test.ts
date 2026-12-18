import { expect, it, vi } from 'vitest'
import {
  bindCodexLabThread,
  codexLabProfile,
  type CodexBinding,
  type CodexCustodian
} from './codex-thread-evidence'

function fixture() {
  const names = [
    'multi_agent',
    'multi_agent_v2',
    'multi_agent_v2_dynamic_tools',
    'multi_agent_mode',
    'runtime_agent_instances'
  ]
  const featureRequirements = Object.fromEntries(names.map((name) => [name, false]))
  const data = names.map((name) => ({ name, enabled: false }))
  const flags: { data: typeof data; nextCursor: string | null; threadId?: string } = {
    data,
    nextCursor: null
  }
  const request = vi.fn(async (method: string): Promise<unknown> =>
    method === 'configRequirements/read' ? { requirements: { featureRequirements } } : flags
  )
  const connection = { pid: 21, closed: false, request }
  const current: CodexBinding = {
    connection,
    threadId: 'actual',
    sessionId: 'session',
    acquisitionGeneration: 'g1',
    fence: 1
  }
  const snapshot = {
    ...codexLabProfile,
    processIdentity: {},
    snapshotIdentity: {},
    launcherPid: 21
  }
  const enqueue = vi.fn(async () => ({ status: 'fixture-only' }))
  const host: CodexCustodian = { current: () => current, inspect: () => snapshot, enqueue }
  return {
    featureRequirements,
    data,
    flags,
    request,
    connection,
    current,
    snapshot,
    host,
    enqueue,
    open: (id: string | null = null) => bindCodexLabThread(host, current, id)
  }
}
it('checks open and each enqueue, binds both methods, requires fresh evidence on resume', async () => {
  const f = fixture()
  const initial = await f.open()
  await expect(initial.send('turn/start', {})).resolves.toEqual({ status: 'fixture-only' })
  await initial.send('turn/steer', {})
  expect(f.request).toHaveBeenCalledTimes(6)
  expect(f.request).toHaveBeenLastCalledWith(
    'experimentalFeature/list',
    { threadId: 'actual', limit: 500 },
    { timeoutMs: 5000 }
  )
  expect(f.enqueue).toHaveBeenLastCalledWith(f.current, f.snapshot, 'turn/steer', {
    threadId: 'actual'
  })
  f.current.acquisitionGeneration = 'g2'
  await expect(initial.send('turn/start', {})).rejects.toThrow()
  await expect(f.open('other')).rejects.toThrow()
  await expect(f.open('actual')).rejects.toThrow()
  f.current.acquisitionGeneration = 'g3'
  const renewed = await f.open('actual')
  await renewed.send('turn/start', {})
  expect(f.request).toHaveBeenCalledTimes(10)
  expect(f.enqueue).toHaveBeenCalledTimes(3)
  f.current.acquisitionGeneration = 'g4'
  f.featureRequirements.multi_agent = true
  await expect(f.open('actual')).rejects.toThrow()
})
it.each([
  ['version', 'unknown'],
  ['platform', 'win32'],
  ['executable', '/tmp/codex'],
  ['executableSha256', 'other'],
  ['requirementsPath', '/home/user/requirements.toml'],
  ['requirementsSha256', 'changed'],
  ['transport', 'shared'],
  ['custody', 'user'],
  ['launcherPid', 22],
  ['processIdentity', null],
  ['snapshotIdentity', undefined]
])('rejects untrusted %s before querying', async (key, value) => {
  const f = fixture()
  Object.assign(f.snapshot, { [key]: value })
  await expect(f.open()).rejects.toThrow()
  expect(f.request).not.toHaveBeenCalled()
})
type Fixture = ReturnType<typeof fixture>
const cases: Record<string, (f: Fixture) => void> = {
  'no custody': (f) => {
    f.host.inspect = () => null
  },
  'no current session': (f) => {
    f.host.current = () => null
  },
  'other connection same PID': (f) => {
    f.current.connection = { ...f.connection }
  },
  'other thread': (f) => {
    f.current.threadId = 'different'
  },
  'other session': (f) => {
    f.current.sessionId = 'different'
  },
  'other fence': (f) => {
    f.current.fence++
  },
  closed: (f) => {
    f.connection.closed = true
  },
  relay: (f) => {
    Object.assign(f.connection, { relay: {} })
  },
  'process replacement': (f) => {
    f.snapshot.processIdentity = {}
  },
  remount: (f) => {
    f.snapshot.snapshotIdentity = {}
  },
  'changed bytes': (f) => {
    Object.assign(f.snapshot, { requirementsSha256: 'new' })
  },
  'user configuration only': (f) => {
    delete f.featureRequirements.multi_agent
  },
  'requirements drift': (f) => {
    f.featureRequirements.multi_agent = true
  },
  'thread drift': (f) => {
    f.data[1].enabled = true
  },
  missing: (f) => {
    f.data.pop()
  },
  duplicate: (f) => {
    f.data.push(f.data[0])
  },
  'wrong echo': (f) => {
    f.flags.threadId = 'other'
  },
  partial: (f) => {
    f.flags.nextCursor = 'more'
  },
  timeout: (f) => {
    f.request.mockRejectedValueOnce(new Error('timeout'))
  },
  malformed: (f) => {
    f.request.mockResolvedValueOnce({})
  },
  'restore during query': (f) => {
    f.request
      .mockResolvedValueOnce({ requirements: { featureRequirements: f.featureRequirements } })
      .mockImplementationOnce(async () => {
        f.current.acquisitionGeneration = 'g2'
        return f.flags
      })
  }
}
it.each(Object.keys(cases))('revokes on %s before enqueue', async (name) => {
  const f = fixture()
  const handle = await f.open()
  cases[name](f)
  await expect(handle.send('turn/start', {})).rejects.toThrow()
  await expect(handle.send('turn/start', {})).rejects.toThrow('native_delegation_unverified')
  expect(f.enqueue).not.toHaveBeenCalled()
})
it('rejects mismatched delivery and revocation in flight', async () => {
  const f = fixture()
  const handle = await f.open()
  await expect(handle.send('turn/start', { threadId: 'other' })).rejects.toThrow()
  f.current.acquisitionGeneration = 'g2'
  const next = await f.open()
  const pending = next.send('turn/steer', {})
  next.revoke()
  await expect(pending).rejects.toThrow()
  expect(f.enqueue).not.toHaveBeenCalled()
})
it('never retries uncertain enqueue on the same handle', async () => {
  const f = fixture()
  f.enqueue.mockRejectedValueOnce(new Error('lost'))
  const handle = await f.open()
  await expect(handle.send('turn/start', {})).rejects.toThrow('lost')
  await expect(handle.send('turn/start', {})).rejects.toThrow('native_delegation_unverified')
  expect(f.enqueue).toHaveBeenCalledTimes(1)
})

it('rejects replay after supersession even if the host rolls back', async () => {
  const f = fixture()
  const old = await f.open()
  f.current.acquisitionGeneration = 'g2'
  await f.open('actual')
  f.current.acquisitionGeneration = 'g1'
  await expect(old.send('turn/start', {})).rejects.toThrow()
  await expect(f.open('actual')).rejects.toThrow()
  expect(f.enqueue).not.toHaveBeenCalled()
})
