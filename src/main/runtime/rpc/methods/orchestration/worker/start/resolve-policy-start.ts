import { observeWorkerStart, deny } from '../../../../../orchestration/policy/worker-policy'
import type { RpcContext } from '../../../../core'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { snapshotCoordinatorChatPermission } from './worker-chat-permission'
import type { WorkerStartInput } from './worker-start-input'

export function resolvePolicyStart(
  startParams: WorkerStartInput,
  {
    orchestrationMutation,
    orchestrationCaller
  }: Pick<RpcContext, 'orchestrationMutation' | 'orchestrationCaller'>,
  startFollowUp: boolean
) {
  const admission = observeWorkerStart(startParams)
  if (admission) {
    if (startFollowUp) {
      deny('follow_up_unverified')
    }
    if (!orchestrationCaller || orchestrationCaller.kind === 'peer') {
      deny('caller_unverified')
    }
    if (!orchestrationMutation) {
      deny('request_id_required')
    }
    if (!startParams.task) {
      deny('explicit_task_required')
    }
    const { agent, model, effort } = admission.selected
    startParams = { ...startParams, agent, model, effort }
  }
  if (startParams.origin !== undefined && startParams.on) {
    throw new OrchestrationError(
      'invalid_argument',
      "--item can't be combined with --on: worker-start --item starts workers on this computer, where the item is. No effects were applied.",
      { effectsApplied: false }
    )
  }
  // A permission switch during preflight must not change the choice this start inherits.
  const parentPermission =
    startParams.on || startParams.terminal
      ? undefined
      : snapshotCoordinatorChatPermission(orchestrationCaller)
  if (admission && (!parentPermission || !['codex', 'claude'].includes(parentPermission.agent))) {
    deny('coordinator_unverified')
  }
  return { startParams, admission, parentPermission }
}
