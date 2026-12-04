import { CommandId, type EnvironmentId } from "@exodus/contracts/protocol/identity";

import { newExodusRequestId } from "~/state/exodus";
import { dispatchOrchestrationCommand } from "~/state/use-orchestration-command";
import { useAtomCommand } from "~/state/use-atom-command";

import type {
  TimelineApprovalResponseInput,
  TimelineRuntimeRequestRespondInput,
  TimelineUserInputResponseInput,
} from "../TimelineRuntimeRequestCard";

export function useTimelineRuntimeRequestResponder(environmentId: EnvironmentId | null) {
  const sendRuntimeCommand = useAtomCommand(dispatchOrchestrationCommand, {
    reportFailure: false,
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

  return {
    respondToRuntimeRequest,
    respondApproval: ({ item, requestId, decision }: TimelineApprovalResponseInput) =>
      respondToRuntimeRequest({ item, requestId, payload: { decision } }),
    respondUserInput: ({ item, requestId, answers }: TimelineUserInputResponseInput) =>
      respondToRuntimeRequest({ item, requestId, payload: { answers } }),
  };
}
