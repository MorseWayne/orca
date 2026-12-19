import { readBounded, withRouteDirectory } from './route-files'
import { openSync, closeSync, readdirSync, renameSync } from 'node:fs'
import {
  mkdtempSync,
  writeFileSync,
  chmodSync,
  rmSync,
  lstatSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  mkdirSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import {
  draftRequest,
  routeView
} from '../../../../shared/rpc-contract/client-ui/worker-route-params'
import { propose, readRoutes, reviewLocal } from './route-storage'
import { resolveRouteView, routeDevice } from './route-rpc'

const roots: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})
const config =
  'version: 1\nlimits: {runtime: 3, rootTask: 1, maxDepth: 2}\nnativeDelegation: disabledRequired\nroles:\n  old: {agent: codex, model: gpt-5.4, effort: high, surface: chat}\n'
function setup(identity = 'a') {
  const owner = process.getuid?.() ?? 0
  const dir = mkdtempSync(join(tmpdir(), 'route-ui-'))
  roots.push(dir)
  const file = join(dir, 'worker-policy.yaml')
  writeFileSync(file, config, { mode: 0o640 })
  writeFileSync(join(dir, 'worker-policy.id'), identity.repeat(32), { mode: 0o640 })
  const read = () => readRoutes(dir, owner)
  const state = read()
  const rows = [{ ...state.rows[0], role: 'review' }]
  const input = { rows, version: state.version, runtimeId: 'r', submit: true }
  const run = (doc: string, digest?: string) => reviewLocal(dir, owner, doc, digest)
  const proposal = propose(state, state.version, rows, 'device')
  return { owner, dir, file, read, state, input, run, proposal }
}
it.runIf(process.platform === 'linux')(
  'allows eligible paired declarations to stage without conferring administrative authority',
  () => {
    expect(() => routeDevice({})).toThrow()
    const ctx = {
      callerScope: { kind: 'runtime-paired', grants: [] },
      caller: { kind: 'paired-device', deviceId: 'p' },
      clientKind: 'runtime',
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    } satisfies Parameters<typeof routeDevice>[0]
    expect(routeDevice(ctx)).toBe('p')
    expect(() => routeDevice({ ...ctx, caller: { ...ctx.caller, agent: true } })).toThrow()
    expect(() => routeDevice({ ...ctx, clientKind: 'mobile' })).toThrow()
    expect(() => routeDevice({ ...ctx, clientCapabilities: [] })).toThrow()
  }
)
it.runIf(process.platform === 'linux')(
  'round trips a device scoped draft through independent local confirmation and read-back',
  () => {
    const f = setup()
    const view = () => resolveRouteView(f.read(), 'enforce', 'a', 'r')
    expect(
      resolveRouteView(f.state, 'enforce', 'a', 'r', { ...f.input, submit: false }).pending
    ).toBeNull()
    const p = resolveRouteView(f.state, 'enforce', 'a', 'r', f.input).pending
    if (!p) {
      throw new Error('missing draft')
    }
    expect(p.state).toBe('pending')
    expect(view().pending).toEqual(p)
    expect(resolveRouteView(f.state, 'enforce', 'b', 'r').pending).toBeNull()
    expect(resolveRouteView(f.state, 'enforce', 'a', 'new').pending).toBeNull()
    expect(f.run(p.document).applied).toBe(false)
    expect(() => f.run(p.document, '0'.repeat(64))).toThrow()
    expect(readFileSync(f.file, 'utf8')).toBe(config)
    const old = lstatSync(f.file)
    expect(f.run(p.document, p.digest).applied).toBe(true)
    expect(lstatSync(f.file).ino).not.toBe(old.ino)
    expect(lstatSync(f.file).mode & 0o777).toBe(0o640)
    expect(view().pending?.state).toBe('applied')
    expect(view().rows).toEqual(f.input.rows)
    expect(f.read().policy.limits).toEqual(f.state.policy.limits)
    expect(view().nativeDelegation).toBe('disabledRequired')
    expect(() => f.run(p.document, p.digest)).toThrow()
    expect(() => f.run(f.proposal.document, f.proposal.digest)).toThrow()
  }
)
it.runIf(process.platform === 'linux')(
  'rejects unknown capabilities and client attempts to supply paths, approval, limits or new fields',
  () => {
    const f = setup()
    for (const extra of [
      { path: '/tmp/test' },
      { approve: true },
      { limits: {} },
      { nativeDelegation: 'outsideScope' },
      { rows: [{ ...f.input.rows[0], secret: 'x' }] }
    ]) {
      expect(draftRequest.safeParse({ ...f.input, ...extra }).success).toBe(false)
    }
    const view = resolveRouteView(f.state, 'audit', 'a', 'r')
    expect(routeView.safeParse({ ...view, protocol: 2 }).success).toBe(false)
    expect(() => resolveRouteView(f.state, 'audit', 'a', 'other', f.input)).toThrow()
    expect(() =>
      propose(f.state, f.input.version, [...f.input.rows, ...f.input.rows], 'a')
    ).toThrow()
    expect(() =>
      propose(f.state, f.input.version, [{ ...f.input.rows[0], effort: 'nonsense' }], 'a')
    ).toThrow()
    expect(() =>
      propose(f.state, f.input.version, [{ ...f.input.rows[0], surface: 'terminal' }], 'a')
    ).toThrow()
  }
)
it.runIf(process.platform === 'linux')(
  'fails closed on stale data, foreign host, concurrent approval, expiry and unsafe storage',
  () => {
    const a = setup(),
      b = setup('b')
    const p = a.proposal
    expect(() => b.run(p.document, p.digest)).toThrow()
    expect(readFileSync(b.file, 'utf8')).toBe(config)
    mkdirSync(join(b.dir, '.worker-policy.lock'))
    expect(() => b.run(b.proposal.document, b.proposal.digest)).toThrow('Policy locked')
    vi.useFakeTimers()
    vi.advanceTimersByTime(1801000)
    expect(() => a.run(p.document, p.digest)).toThrow()
    vi.useRealTimers()
    writeFileSync(a.file, `${config}\n`)
    expect(() => a.run(p.document, p.digest)).toThrow()
    expect(() => resolveRouteView(a.read(), 'audit', 'a', 'r', a.input)).toThrow()
    chmodSync(a.file, 0o666)
    expect(a.read).toThrow()
    unlinkSync(a.file)
    symlinkSync(b.file, a.file)
    expect(a.read).toThrow()
  }
)

it.runIf(process.platform === 'linux')(
  'preserves a private policy and rejects empty changes',
  () => {
    const f = setup()
    chmodSync(f.file, 0o600)
    const state = f.read()
    expect(() => propose(state, state.version, state.rows, 'client')).toThrow('No route changes')
    const p = propose(state, state.version, f.input.rows, 'client')
    f.run(p.document, p.digest)
    expect(lstatSync(f.file).mode & 0o777).toBe(0o600)
  }
)

it.runIf(process.platform === 'linux')(
  'rejects unsafe directories before locking, caps input and checks the opened file',
  () => {
    const f = setup()
    const p = f.proposal
    chmodSync(f.dir, 0o777)
    expect(() => f.run(p.document, p.digest)).toThrow('Unsafe policy directory')
    expect(readdirSync(f.dir)).toHaveLength(2)
    chmodSync(f.dir, 0o700)
    const other = setup('b')
    const link = join(other.dir, 'link')
    symlinkSync(f.dir, link)
    expect(() => reviewLocal(link, f.owner, p.document, p.digest)).toThrow()
    expect(() => reviewLocal(f.dir, f.owner + 1, p.document, p.digest)).toThrow(
      'Unsafe policy directory'
    )
    const fd = openSync(f.file, 'r')
    try {
      expect(() => readBounded(fd, 8)).toThrow('byte limit')
    } finally {
      closeSync(fd)
    }
    writeFileSync(f.file, 'x'.repeat(65537))
    expect(f.read).toThrow()
  }
)
it.runIf(process.platform === 'linux')('pins the directory across pathname replacement', () => {
  const f = setup()
  const moved = join(f.dir, 'original')
  const other = setup('b')
  withRouteDirectory(other.dir, other.owner, (root) => {
    renameSync(other.dir, moved)
    mkdirSync(other.dir)
    expect(readFileSync(join(root, 'worker-policy.yaml'), 'utf8')).toBe(config)
    expect(readdirSync(other.dir)).toHaveLength(0)
  })
})
it.runIf(process.platform === 'linux')(
  'requires the explicit host and YAML scope on preview and apply',
  () => {
    const f = setup()
    const doc = JSON.parse(f.proposal.document)
    expect(f.run(f.proposal.document).scope).toBe('host-and-yaml-only')
    for (const patch of [
      { scope: 'runtime' },
      { mode: 'enforce' },
      { expires: Date.now() + 3600000 }
    ]) {
      const altered = JSON.stringify({ ...doc, ...patch })
      expect(() => f.run(altered)).toThrow()
      expect(() => f.run(altered, f.proposal.digest)).toThrow()
    }
  }
)
it.runIf(process.platform === 'linux')(
  'shares one host file across two device drafts while preserving device isolation and version conflicts',
  () => {
    const f = setup('d')
    const current = (device: string) =>
      resolveRouteView(f.read(), 'enforce', device, 'shared-runtime')
    const input = { ...f.input, runtimeId: 'shared-runtime' }
    const one = resolveRouteView(f.state, 'enforce', 'device-1', 'shared-runtime', input)
    const two = resolveRouteView(f.state, 'enforce', 'device-2', 'shared-runtime', {
      ...input,
      rows: [{ ...input.rows[0], role: 'different' }]
    })
    if (!one.pending || !two.pending) {
      throw new Error('Expected two pending drafts')
    }
    expect(one.pending.digest).not.toBe(two.pending.digest)
    expect(current('device-1').pending).toEqual(one.pending)
    expect(current('device-2').pending).toEqual(two.pending)
    expect(current('device-2').rows).toEqual(f.state.rows)
    f.run(one.pending.document, one.pending.digest)
    const a = current('device-1'),
      b = current('device-2')
    expect(a.pending?.state).toBe('applied')
    expect(b.pending?.state).toBe('conflict')
    expect(a.version).toEqual(b.version)
    expect(a.rows).toEqual(input.rows)
    expect(b.rows).toEqual(a.rows)
    const stale = two.pending
    expect(() => f.run(stale.document, stale.digest)).toThrow('stale policy')
    expect(current('device-1').version).toEqual(a.version)
  }
)
