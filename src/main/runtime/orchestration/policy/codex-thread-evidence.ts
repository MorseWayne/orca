import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { CodexAppServerConnection } from '../../../codex/app-server/codex-app-server-connection-types'

const features = [
  'multi_agent',
  'multi_agent_v2',
  'multi_agent_v2_dynamic_tools',
  'multi_agent_mode',
  'runtime_agent_instances'
]
const requirements = `[features]\n${features.map((name) => `${name} = false`).join('\n')}`

// Only the build and policy bytes exercised by the isolated experiment.
// These pins identify expected bytes. They cannot establish custody of those bytes.
export const codexLabProfile = Object.freeze({
  platform: 'linux',
  executable: '/opt/codex/bin/codex',
  executableSha256: 'b8c20a7af7f4608bd02dea61981fa42de10e49101ae19bfa9bff1ed6bc400ec0',
  version: '0.172.0-alpha.2',
  requirementsPath: '/etc/codex/requirements.toml',
  requirementsSha256: createHash('sha256').update(requirements).digest('hex'),
  custody: 'administrator-sealed-lifetime',
  transport: 'exclusive-local-stdio'
} as const)

type Connection = Pick<CodexAppServerConnection, 'pid' | 'closed' | 'relay' | 'request'>
export type CodexBinding = {
  connection: Connection
  sessionId: string
  threadId: string
  acquisitionGeneration: string
  fence: number
}

type Snapshot = typeof codexLabProfile & {
  processIdentity: object
  snapshotIdentity: object
  launcherPid: number
}

// Host capabilities, never serialized or obtained from RPC/worker preferences.
// The supervisor owns exclusive transport and immutable mounts until process exit.
// inspect returns null on revocation. enqueue must atomically recheck the lease
// and binding and write on its owned transport before yielding, or reject.
export type CodexCustodian = {
  current: () => CodexBinding | null
  inspect: (binding: Readonly<CodexBinding>) => Snapshot | null
  enqueue: (
    binding: Readonly<CodexBinding>,
    snapshot: Readonly<Snapshot>,
    method: 'turn/start' | 'turn/steer',
    params: Readonly<Record<string, unknown>>
  ) => Promise<unknown>
}

function requireEvidence(condition: unknown): asserts condition {
  if (!condition) {
    throw new Error('native_delegation_unverified')
  }
}

const managed = z.object({
  requirements: z.object({ featureRequirements: z.record(z.string(), z.unknown()) })
})
const listing = z.object({
  data: z.array(z.object({ name: z.string(), enabled: z.boolean() })),
  nextCursor: z.null(),
  threadId: z.string().optional()
})

// Protocol observations alone convey no authority. No fallback to config/read.
export async function observeCodexThread(
  connection: Connection,
  threadId: string,
  check: () => void
): Promise<void> {
  requireEvidence(threadId.trim())
  check()
  const result = managed.parse(
    await connection.request('configRequirements/read', {}, { timeoutMs: 5000 })
  )
  check()
  for (const name of features) {
    requireEvidence(result.requirements.featureRequirements[name] === false)
  }
  const flags = listing.parse(
    await connection.request(
      'experimentalFeature/list',
      { threadId, limit: 500 },
      { timeoutMs: 5000 }
    )
  )
  check()
  requireEvidence(flags.threadId === undefined || flags.threadId === threadId)
  for (const name of features) {
    const matches = flags.data.filter((entry) => entry.name === name)
    requireEvidence(matches.length === 1 && matches[0].enabled === false)
  }
}

function sameBinding(a: CodexBinding | null, b: CodexBinding): boolean {
  return (
    a !== null &&
    a.connection === b.connection &&
    a.sessionId === b.sessionId &&
    a.threadId === b.threadId &&
    a.acquisitionGeneration === b.acquisitionGeneration &&
    a.fence === b.fence
  )
}

function inspect(host: CodexCustodian, binding: CodexBinding): Snapshot {
  const c = binding.connection
  requireEvidence(
    c.closed === false && c.relay === undefined && c.pid && Number.isSafeInteger(c.pid) && c.pid > 0
  )
  requireEvidence(sameBinding(host.current(), binding))
  const snapshot = host.inspect(binding)
  requireEvidence(snapshot && snapshot.launcherPid === c.pid)
  for (const [key, value] of Object.entries(codexLabProfile)) {
    requireEvidence(Object.hasOwn(snapshot, key) && Reflect.get(snapshot, key) === value)
  }
  for (const token of [snapshot.processIdentity, snapshot.snapshotIdentity]) {
    requireEvidence(token !== null && typeof token === 'object')
  }
  return snapshot
}

// One stable custodian per session. A failed bind consumes the generation too.
// Keep superseded handles dead even if stale host state later reappears.
const generations = new WeakMap<CodexCustodian, { used: Set<string>; active: CodexBinding }>()

// Experimental only. No production custodian exists. Each open/resume must use
// its actual returned thread and a new acquisition generation. Never persist this handle.
export async function bindCodexLabThread(
  host: CodexCustodian,
  opened: CodexBinding,
  requestedResumeId: string | null
) {
  const binding = Object.freeze({ ...opened })
  requireEvidence(
    binding.sessionId.trim() &&
      binding.acquisitionGeneration.trim() &&
      Number.isSafeInteger(binding.fence) &&
      binding.fence >= 0
  )
  requireEvidence(sameBinding(host.current(), binding))
  const used = generations.get(host)?.used ?? new Set<string>()
  requireEvidence(!used.has(binding.acquisitionGeneration))
  used.add(binding.acquisitionGeneration)
  generations.set(host, { used, active: binding })
  requireEvidence(requestedResumeId === null || requestedResumeId === binding.threadId)
  const snapshot = Object.freeze({ ...inspect(host, binding) })
  let revoked = false
  let busy = false
  function check(): void {
    requireEvidence(!revoked && generations.get(host)?.active === binding)
    const live = inspect(host, binding)
    requireEvidence(
      live.processIdentity === snapshot.processIdentity &&
        live.snapshotIdentity === snapshot.snapshotIdentity &&
        live.launcherPid === snapshot.launcherPid
    )
  }
  const verify = () => observeCodexThread(binding.connection, binding.threadId, check)
  await verify()
  check()
  return Object.freeze({
    revoke() {
      revoked = true
    },
    async send(method: 'turn/start' | 'turn/steer', params: Record<string, unknown>) {
      requireEvidence(!busy && !revoked)
      busy = true
      try {
        requireEvidence(method === 'turn/start' || method === 'turn/steer')
        const message = Object.freeze({ ...params, threadId: binding.threadId })
        requireEvidence(!('threadId' in params) || params.threadId === binding.threadId)
        await verify()
        check()
        return await host.enqueue(binding, snapshot, method, message)
      } catch (error) {
        revoked = true
        throw error
      } finally {
        busy = false
      }
    }
  })
}
