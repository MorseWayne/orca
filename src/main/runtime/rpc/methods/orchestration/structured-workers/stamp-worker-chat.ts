import { markWorkerChat } from '../../../../orchestration/policy/acquisition'
import { stampWorkerChatActsFor } from '../../../../../bots/team-share/bot-share-chats'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
/** Whom a new worker chat acts for, stamped before it is founded, once its host can tell it is new. */
export async function stampWorkerChat(
  runtime: OrcaRuntimeService,
  worktreeId: string,
  sessionId: string,
  dispatchId: string
): Promise<void> {
  markWorkerChat(runtime.getOrchestrationDb(), dispatchId, sessionId)
  const dispatch = runtime.getOrchestrationDb().getDispatchContextById(dispatchId)
  if (dispatch) {
    await runtime.ensureStructuredAgentSessionHost()
    stampWorkerChatActsFor(runtime, worktreeId, sessionId, dispatch.starter_person ?? 'owner')
  }
}
