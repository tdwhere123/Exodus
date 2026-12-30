import { BindingId, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { McpSchema, Tool } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ExodusRuntimeAdapter } from "../../../../../conversation/main/ExodusRuntimeAdapter.ts";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import {
  ContinueContextToolName,
  ExodusToolCategoryTag,
} from "../../../../../access/tool-policy/toolCatalog.ts";
import { requestMainContextTransfer } from "../../../../../conversation/main/mainContextTransfer.ts";
import * as ThreadManagementService from "../../../../../execution/threads/ThreadManagementService.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import { readToolExecutionCaller } from "../../../../../source/reader/personaAccess.ts";
import {
  enabledForExecution,
  requireExecutionCredential,
} from "../../../access/executionToolAccess.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";

const input = Schema.Struct({
  bindingId: Schema.optionalKey(BindingId),
  topic: Schema.optionalKey(TrimmedNonEmptyString),
});
export const ContinueContextTool = Tool.make(ContinueContextToolName, {
  description:
    "Continue this request in another Main segment only for a clear change of work focus. Give either a known history bindingId or an exact topic phrase from this user message matching one previous conversation. Call alone before answering or acting. Never use for lookup.",
  parameters: input,
  success: Schema.Struct({ handoffRequested: Schema.Literal(true) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SourceAuthorization,
    SqlClient.SqlClient,
  ],
})
  .annotate(Tool.Title, "Continue previous work")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(ContinueContextToolName, { allowWorker: false }),
  );

const denied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Cannot resume that context automatically. Keep this turn here.",
});

export const continueContextHandlers = {
  [ContinueContextToolName]: McpToolAccess.actsAsCaller((target: typeof input.Type) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const callId = scope.toolCallId;
      if (!callId || scope.client !== undefined) return yield* denied;
      const credential = yield* requireExecutionCredential(ContinueContextToolName, denied);
      const auth = yield* SourceAuthorization;
      const adapter = yield* Effect.serviceOption(ExodusRuntimeAdapter);
      if (Option.isNone(adapter)) return yield* denied;
      const accepted = yield* requestMainContextTransfer(
        readToolExecutionCaller(auth, credential, ContinueContextToolName),
        credential.execution.runId,
        callId,
        target,
        adapter.value.prepareContextTransfer,
      ).pipe(Effect.mapError(() => denied));
      if (!accepted) return yield* denied;
      return { handoffRequested: true as const };
    }),
  ),
};
