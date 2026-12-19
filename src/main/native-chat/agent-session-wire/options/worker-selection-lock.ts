import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
export type WorkerSelectionDeps = {
  /** Throws while a terminal may still write the record's head conversation; run before a spawn. */
  assertNoTerminalWriter?: (record: AgentSessionRecord) => Promise<void>

  workerSelectionLock?: (
    session: string
  ) => { agent: string; model: string; effort: string; drift: number | null } | undefined
  observeWorkerSelection?: (
    session: string,
    observed: { model?: string | null; effort?: string | null; fastMode?: boolean }
  ) => void
}

type Options = Readonly<Record<string, string>>
export function workerSelectionRefusal(
  deps: Pick<WorkerSelectionDeps, 'workerSelectionLock'>,
  id: string,
  change:
    | { key: string }
    | { target: true }
    | { provider: string; options?: Options; selection?: Options; staged?: unknown }
) {
  const lock = deps.workerSelectionLock?.(id)
  if (!lock) {
    return
  }
  if ('key' in change) {
    if (
      change.key !== 'model' &&
      change.key !== 'effort' &&
      !(lock.agent === 'claude' && change.key === 'fastMode')
    ) {
      return
    }
  } else if ('provider' in change) {
    const next = change.selection ?? change.options
    if (
      !change.staged &&
      (lock.agent !== 'claude' ||
        (next?.fastMode === 'false' &&
          (change.options?.fastMode === undefined || change.options.fastMode === 'false'))) &&
      !lock.drift &&
      change.provider === lock.agent &&
      next?.model === lock.model &&
      next?.effort === lock.effort
    ) {
      return
    }
  }
  return {
    ok: false as const,
    refusal: refuse(
      'agent_session_operation_invalid',
      { reason: 'optionRejected' },
      'Managed worker model, effort and dependent options are locked for this assignment.'
    )
  }
}
