import { AutomationProposalToolName } from "@exodus/contracts/automation";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as Effect from "effect/Effect";
import { McpInvocationContext } from "../../../../../protocol/command/McpInvocationContext.ts";
import { proposeAutomation } from "../../../../../automation/rule/automationDraftProposal.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import { AutomationProposalToolkit } from "./tools.ts";

const denied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Only an authorized Main Bot can propose an automation.",
});
export const layer = McpToolAccess.toLayer(AutomationProposalToolkit, {
  [AutomationProposalToolName]: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext;
      const thread = scope.thread;
      if (
        !thread?.execution ||
        thread.subagent ||
        scope.client ||
        scope.executionKind !== "bot_main" ||
        !scope.toolCallId
      )
        return yield* denied;
      return yield* proposeAutomation(
        {
          threadId: thread.threadId,
          providerInstanceId: thread.providerInstanceId,
          execution: thread.execution,
        },
        scope.toolCallId,
        input,
      ).pipe(Effect.mapError(() => denied));
    }),
  ),
});
