import { isWslGuestProcess } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { z } from 'zod'
import type { draftRequest } from '../../../../shared/rpc-contract/client-ui/worker-route-params'
import {
  routeView,
  type RouteView
} from '../../../../shared/rpc-contract/client-ui/worker-route-params'
import { isPersonCaller } from '../../rpc/methods/orchestration/access/worker-approval-access'
import { InvalidArgumentError, type RpcContext } from '../../rpc/core'
import { policyDirectory, readRoutes, secureDirectory, propose } from './route-storage'

let standalone = false
export function registerStandaloneRouteHost() {
  standalone = true
}
const drafts = new Map<string, ReturnType<typeof propose>>()
export function routeDevice(
  ctx: Pick<
    RpcContext,
    | 'callerScope'
    | 'caller'
    | 'clientKind'
    | 'clientCapabilities'
    | 'orchestrationCaller'
    | 'plugin'
  >
) {
  if (
    ctx.callerScope?.kind !== 'runtime-paired' ||
    ctx.callerScope.browser ||
    ctx.caller?.kind !== 'paired-device' ||
    ctx.clientKind !== 'runtime' ||
    !ctx.caller.deviceId ||
    ctx.plugin ||
    !isPersonCaller(ctx)
  ) {
    throw new InvalidArgumentError(
      'A paired Runtime device declaring the required UI capability can stage a draft. Only a local Linux administrator can apply it.'
    )
  }
  return ctx.caller.deviceId
}

export function resolveRouteView(
  state: ReturnType<typeof readRoutes>,
  mode: RouteView['mode'],
  device: string,
  runtimeId: string,
  input?: z.infer<typeof draftRequest>
) {
  const key = JSON.stringify([runtimeId, state.hostId, device])
  if (input) {
    if (input.runtimeId !== runtimeId) {
      throw new Error('Runtime changed. Reload settings.')
    }
    const proposal = propose(state, input.version, input.rows, device)
    if (input.submit) {
      for (const [id, draft] of drafts) {
        if (draft.expires <= Date.now()) {
          drafts.delete(id)
        }
      }
      if (!drafts.has(key) && drafts.size >= 128) {
        throw new Error('Draft limit reached')
      }
      drafts.set(key, proposal)
    }
  }
  let pending: RouteView['pending'] = null
  const item = drafts.get(key)
  if (item) {
    const { document, digest, expected } = item
    const applied = state.policy.digest === expected
    const request = JSON.parse(document)
    if (request.expires <= Date.now()) {
      drafts.delete(key)
    } else {
      pending = {
        document,
        digest,
        state: applied ? 'applied' : request.version === state.version ? 'pending' : 'conflict'
      }
    }
  }
  return routeView.parse({
    protocol: 1,
    hostId: state.hostId,
    runtimeId,
    version: state.version,
    mode,
    nativeDelegation: state.policy.nativeDelegation,
    rows: state.rows,
    pending
  })
}

export function workerRouteSettings(ctx: RpcContext, input?: z.infer<typeof draftRequest>) {
  const device = routeDevice(ctx)
  const mode = process.env.ORCA_WORKER_POLICY_MODE
  if (
    !standalone ||
    process.platform !== 'linux' ||
    isWslGuestProcess() ||
    process.getuid?.() === 0 ||
    process.env.ORCA_WORKER_ROUTE_EDITOR !== 'enabled' ||
    process.env.ORCA_WORKER_POLICY_FILE !== `${policyDirectory}/worker-policy.yaml` ||
    (mode !== 'audit' && mode !== 'enforce')
  ) {
    throw new InvalidArgumentError(
      'Requires an opted-in non-root Linux host and administrator-managed policy v1.'
    )
  }
  let state
  try {
    secureDirectory('/', 0)
    secureDirectory('/etc', 0)
    state = readRoutes(policyDirectory, 0)
  } catch {
    throw new InvalidArgumentError(
      'Incompatible policy. Check YAML v1, host identity, permissions and supported roles (1–128).'
    )
  }
  try {
    return resolveRouteView(state, mode, device, ctx.runtime.getRuntimeId(), input)
  } catch (error) {
    throw new InvalidArgumentError(
      error instanceof Error ? error.message : 'Policy validation failed'
    )
  }
}
