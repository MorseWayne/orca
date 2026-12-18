import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import { checkAgentLaunchModelPreferences } from '../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { OrchestrationError } from '../orchestration-error'

const limit = z.number().int().positive()
const roleId = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)
const route = z.strictObject({
  agent: z.enum(['codex', 'claude', 'dsh', 'antigravity']),
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_./:@#+-]{0,255}$/),
  effort: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  surface: z.enum(['chat', 'terminal'])
})
const schema = z.strictObject({
  version: z.literal(1),
  limits: z.strictObject({
    runtime: limit,
    rootTask: limit,
    run: limit.optional(),
    maxDepth: z.number().int().nonnegative()
  }),
  nativeDelegation: z.enum(['disabledRequired', 'outsideScope']),
  roles: z.record(roleId, route)
})
export type WorkerPolicy = z.infer<typeof schema> & { digest: string }
export type PolicyRequest = {
  role?: string
  agent?: string
  model?: string
  effort?: string
  terminal?: string
  on?: string
}

export function deny(reason: string): never {
  throw new OrchestrationError('worker_policy_denied', `Worker policy refused: ${reason}`, {
    reason,
    effectsApplied: false
  })
}

export function parseWorkerPolicy(source: string): WorkerPolicy {
  if (Buffer.byteLength(source) > 65536) {
    deny('invalid_policy')
  }
  const doc = parseDocument(source, { uniqueKeys: true, strict: true })
  if (doc.errors.length || doc.warnings.length || doc.directives?.yaml.version !== '1.2') {
    deny('invalid_policy')
  }
  const policy = schema.parse(doc.toJS({ maxAliasCount: 0 }))
  if (!Object.keys(policy.roles).length) {
    deny('empty_roles')
  }
  for (const choice of Object.values(policy.roles)) {
    const checked = checkAgentLaunchModelPreferences(choice)
    if ('refusal' in checked) {
      deny('unsupported_selection')
    }
  }
  return { ...policy, digest: createHash('sha256').update(source).digest('hex') }
}

export function evaluateRoute(policy: WorkerPolicy, input: PolicyRequest) {
  if (input.on !== undefined) {
    return { reason: 'remote' } as const
  }
  if (input.terminal !== undefined) {
    return { reason: 'reuse' } as const
  }
  if (!input.role || !Object.hasOwn(policy.roles, input.role)) {
    return { reason: 'unknown_role' } as const
  }
  const selected = policy.roles[input.role]
  for (const key of ['agent', 'model', 'effort'] as const) {
    if (input[key] !== undefined && input[key] !== selected[key]) {
      return { reason: 'selection_conflict' } as const
    }
  }
  if (policy.nativeDelegation === 'disabledRequired') {
    return { reason: 'native_delegation_unverified' } as const
  }
  return { selected } as const
}

export function policyForHost() {
  const mode = process.env.ORCA_WORKER_POLICY_MODE
  if (mode === undefined || mode === 'off') {
    return
  }
  if (mode !== 'audit' && mode !== 'enforce') {
    deny('invalid_mode')
  }
  try {
    const path = process.env.ORCA_WORKER_POLICY_FILE
    if (!path || !isAbsolute(path)) {
      deny('invalid_policy')
    }
    const info = statSync(path)
    if (!info.isFile() || info.size > 65536) {
      deny('invalid_policy')
    }
    return { mode, policy: parseWorkerPolicy(readFileSync(path, 'utf8')) } as const
  } catch {
    if (mode === 'enforce') {
      deny('invalid_policy')
    }
    console.warn('[worker-policy] invalid_policy')
    return undefined
  }
}

export function observeWorkerStart(input: PolicyRequest) {
  const host = policyForHost()
  if (!host) {
    if (input.role && process.env.ORCA_WORKER_POLICY_MODE !== 'audit') {
      deny('policy_off')
    }
    return
  }
  const result = evaluateRoute(host.policy, input)
  if (host.mode === 'enforce') {
    if (result.reason) {
      deny(result.reason)
    }
    const selected = result.selected
    if (selected.agent === 'dsh') {
      deny('dsh_unverified')
    }
    if (selected.surface !== 'chat') {
      deny('terminal_unverified')
    }
    return { policy: host.policy, selected, role: input.role! }
  }
  console.info(
    '[worker-policy]',
    JSON.stringify({
      mode: host.mode,
      digest: host.policy.digest,
      reason: result.reason ?? 'candidate',
      selected: result.selected
    })
  )
  return undefined
}

export type Admission = NonNullable<ReturnType<typeof observeWorkerStart>>

export function enforcing() {
  const mode = process.env.ORCA_WORKER_POLICY_MODE
  return mode !== undefined && mode !== 'audit' && mode !== 'off'
}

export function refuseUnverified(reason: string) {
  if (enforcing()) {
    deny(reason)
  }
  if (process.env.ORCA_WORKER_POLICY_MODE === 'audit') {
    console.info('[worker-policy]', reason)
  }
}
