import {
  BotHistoryContextInput,
  BotHistoryContextResult,
  BotHistoryReadInput,
  BotHistoryReadResult,
  BotHistorySearchInput,
  BotHistorySearchResult,
  HistoryContextToolName,
  HistoryReadToolName,
  HistorySearchToolName,
} from "@exodus/contracts/conversation";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { McpSchema, Tool } from "effect/ai";
import {
  enabledForExecution,
  requireExecutionCredential,
} from "../../../access/executionToolAccess.ts";
import * as ThreadManagementService from "../../../../../execution/threads/ThreadManagementService.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import * as SourceAuthorization from "../../../../../access/disclosure/SourceAuthorization.ts";
import * as Option from "effect/Option";
import { BotHistoryService } from "../../../../../conversation/history/BotHistoryService.ts";
import type {
  BotHistoryError,
  BotHistoryPrincipal,
} from "../../../../../conversation/history/historyScope.ts";
import {
  ExodusToolCategoryTag,
  ExodusToolExposureHintsTag,
} from "../../../../../access/tool-policy/toolCatalog.ts";

const historyToolDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  SourceAuthorization.SourceAuthorization,
] as const;

const HistorySearchTool = Tool.make(HistorySearchToolName, {
  description:
    "Search authorized history by keyword. Main normally stays in the current matter. To consult another Main topic without switching, set topic to an exact phrase in this user message instead of a scope or ID. Returns snippets, exodus://history links and sourceRefs.",
  parameters: BotHistorySearchInput,
  success: BotHistorySearchResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...historyToolDependencies],
})
  .annotate(Tool.Title, "Search conversation history")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false })
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(HistorySearchToolName, { allowWorker: false }),
  );

const HistoryReadTool = Tool.make(HistoryReadToolName, {
  description:
    "Page through one authorized conversation within its history scope, optionally by bindingId or time.",
  parameters: BotHistoryReadInput,
  success: BotHistoryReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...historyToolDependencies],
})
  .annotate(Tool.Title, "Read conversation history")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false })
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(HistoryReadToolName, { allowWorker: false }),
  );

const HistoryContextTool = Tool.make(HistoryContextToolName, {
  description:
    "Expand a hit by sourceId or conversationId with messageId, roomSeq or bindingId + turnItemId. For a topic search hit, repeat the same topic.",
  parameters: BotHistoryContextInput,
  success: BotHistoryContextResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...historyToolDependencies],
})
  .annotate(Tool.Title, "Read history context")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false })
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(HistoryContextToolName, { allowWorker: false }),
  );

export const historyTools = [HistorySearchTool, HistoryReadTool, HistoryContextTool] as const;

const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const historyFailure = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const historyDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "History inspection requires a live authorized Bot Run.",
});

const mapHistoryFailure = (error: BotHistoryError | OrchestratorMcpFailure) => {
  if (isMcpFailure(error)) return error;
  switch (error._tag) {
    case "capability_denied":
      return new OrchestratorMcpFailure({ code: "capability_denied", message: error.reason });
    case "invalid_request":
      return new OrchestratorMcpFailure({ code: "invalid_request", message: error.reason });
    default:
      return historyFailure("History inspection failed.");
  }
};

const runHistoryTool = Effect.fn("ExodusMcp.runHistoryTool")(function* <A>(
  toolName: string,
  invoke: (
    service: BotHistoryService["Service"],
    principal: BotHistoryPrincipal,
  ) => Effect.Effect<A, BotHistoryError>,
) {
  const credential = yield* requireExecutionCredential(toolName, historyDenied);
  const service = yield* Effect.serviceOption(BotHistoryService);
  if (Option.isNone(service)) return yield* historyFailure("History inspection is unavailable.");
  return yield* invoke(service.value, { kind: "credential", credential }).pipe(
    Effect.mapError(mapHistoryFailure),
  );
});

export const historyHandlers = {
  [HistorySearchToolName]: McpToolAccess.actsAsCaller((input: BotHistorySearchInput) =>
    runHistoryTool(HistorySearchToolName, (service, principal) => service.search(principal, input)),
  ),
  [HistoryReadToolName]: McpToolAccess.actsAsCaller((input: BotHistoryReadInput) =>
    runHistoryTool(HistoryReadToolName, (service, principal) => service.read(principal, input)),
  ),
  [HistoryContextToolName]: McpToolAccess.actsAsCaller((input: BotHistoryContextInput) =>
    runHistoryTool(HistoryContextToolName, (service, principal) =>
      service.context(principal, input),
    ),
  ),
};
