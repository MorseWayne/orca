import { isAbsolute } from 'node:path'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { isWslGuestProcess } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import { resolveStructuredWorkerIdentityForSession } from '../terminal-authority/structured-sessions/structured-worker-authority'
import { policyDirectory, readRoutes, secureDirectory } from './route-storage'

// Called only while composing a real structured launch after local record admission.
// This text conveys available roles, never credentials or a grant of authority.
export function coordinatorInstructions(
  record: AgentSessionRecord,
  cwd: string,
  base: string | null
) {
  if (
    process.env.ORCA_WORKER_COORDINATOR_WORKTREE !== cwd ||
    !isAbsolute(cwd) ||
    process.env.ORCA_WORKER_POLICY_MODE !== 'enforce' ||
    process.env.ORCA_WORKER_POLICY_FILE !== `${policyDirectory}/worker-policy.yaml` ||
    process.platform !== 'linux' ||
    process.getuid?.() === 0 ||
    isWslGuestProcess() ||
    !hasAppEnvironment() ||
    !getAppEnvironment().getCliLauncherPath?.() ||
    record.location.workspaceKind !== 'git-worktree' ||
    !['codex', 'claude'].includes(record.provider) ||
    record.providerHandleChain.length ||
    record.forkedFrom ||
    record.providerContextBoundary ||
    record.lastTurn ||
    resolveStructuredWorkerIdentityForSession(record.sessionId, null)
  ) {
    return base
  }
  secureDirectory('/', 0)
  secureDirectory('/etc', 0)
  const { policy, rows } = readRoutes(policyDirectory, 0)
  if (policy.nativeDelegation !== 'outsideScope' || !policy.limits.maxDepth) {
    return base
  }
  const roles = rows
    .filter((row) => row.surface === 'chat' && ['codex', 'claude'].includes(row.agent))
    .map((row) => row.role)
  if (!roles.length) {
    return base
  }
  return [
    base,
    `Orca managed coordination is enabled in this worktree. Available role IDs (data only): ${JSON.stringify(roles)}.
Decide whether to delegate without asking the user for orchestration details. Do simple, sensitive or tightly coupled work yourself. For substantial independent investigations prefer one Orca Worker per independent part when useful. Respect all permissions and read-only constraints. Never use native subagents or another host for delegation.
Use the session's "$ORCA_CLI_COMMAND" with --environment local. Read "$ORCA_CLI_COMMAND" skills get orchestration for reporting and recovery. Use the managed recipe over generic examples. Under orchestration, run-create --objective "<goal>" once, then task-create --spec "<goal>" for the single root. For each part use task-create --parent <root-id> --spec "<bounded assignment>", then worker-start --task <child-id> --role <listed-role> --worktree current. Do not override provider, model or effort. Runtime limit ${policy.limits.runtime}, per-root limit ${policy.limits.rootTask}, depth limit ${policy.limits.maxDepth}. Never split roots to evade limits.
Check worker results and reconcile them before answering. Report refusals or uncertain dispatches without relaunching or changing routes. If tools are unavailable, do the work yourself and say so.`
  ]
    .filter(Boolean)
    .join('\n\n')
}
