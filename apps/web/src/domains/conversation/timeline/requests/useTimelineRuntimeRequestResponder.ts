import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { CommandId, MessageId, type EnvironmentId } from "@exodus/contracts/protocol/identity";

import { newExodusRequestId } from "~/environments/exodus";
import { dispatchOrchestrationCommand } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";

import type {
  TimelineApprovalResponseInput,
  TimelineRuntimeRequestRespondInput,
  TimelineUserInputResponseInput,
} from "../TimelineRuntimeRequestCard";

export function useTimelineRuntimeRequestResponder(environmentId: EnvironmentId | null) {
  const sendRuntimeCommand = useAtomCommand(dispatchOrchestrationCommand, {
    reportFailure: false,
  });
  const sendRetryCommand = useAtomCommand(dispatchOrchestrationCommand, {
    reportFailure: true,
  });

  const respondToRuntimeRequest = async ({
    item,
    requestId,
    payload,
  }: TimelineRuntimeRequestRespondInput): Promise<boolean> => {
    if (environmentId === null) return false;
    const result = await sendRuntimeCommand({
      environmentId,
      input: {
        type: "runtime-request.respond",
        commandId: CommandId.make(newExodusRequestId()),
        threadId: item.threadId,
        requestId,
        ...payload,
        answeredBy: { kind: "user" },
      },
    });
    return result._tag === "Success";
  };

  /** Retries a failed run via manual continuation so the original user message is never duplicated. */
  const retryFailedRun = async (item: TimelineWindowItem): Promise<boolean> => {
    if (environmentId === null || item.runId === null) return false;
    const result = await sendRetryCommand({
      environmentId,
      input: {
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(newExodusRequestId()),
        threadId: item.threadId,
        messageId: MessageId.make(`msg-${newExodusRequestId()}`),
        text: "",
        attachments: [],
        manualContinuationOfRunId: item.runId,
        dispatchMode: { type: "start_immediately" },
      },
    });
    return result._tag === "Success";
  };

  return {
    respondToRuntimeRequest,
    retryFailedRun,
    respondApproval: ({ item, requestId, decision }: TimelineApprovalResponseInput) =>
      respondToRuntimeRequest({ item, requestId, payload: { decision } }),
    respondUserInput: ({ item, requestId, answers }: TimelineUserInputResponseInput) =>
      respondToRuntimeRequest({ item, requestId, payload: { answers } }),
  };
}
