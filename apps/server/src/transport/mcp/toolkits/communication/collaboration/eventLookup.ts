import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { isExodusMcpToolAllowed } from "@exodus/provider-core/server/toolCeiling";
import { McpSchema, Tool } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as SourceAuthorization from "../../../../../access/disclosure/SourceAuthorization.ts";
import {
  EventReadToolName,
  EventSearchToolName,
  ExodusToolCategoryTag,
  ExodusToolExposureHintsTag,
} from "../../../../../access/tool-policy/toolCatalog.ts";
import {
  EventReadInput,
  EventReadResult,
  EventSearchInput,
  EventSearchResult,
} from "@exodus/contracts/observation";
import { readEvent, searchEvents } from "../../../../../observation/awareness/eventLookup.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import {
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../../../../source/reader/personaAccess.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";

const enabledForEventLookup = (toolName: string) =>
  McpToolAccess.onlyFromCallingThreadWhen(() => {
    const fiber = Fiber.getCurrent();
    const scope =
      fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
    return (
      scope?.thread?.execution !== undefined &&
      scope.executionToolIds !== undefined &&
      isExodusMcpToolAllowed(scope.executionToolIds, toolName)
    );
  });

const eventLookupDependencies = [
  McpInvocationContext.McpInvocationContext,
  SourceAuthorization.SourceAuthorization,
  SqlClient.SqlClient,
] as const;

export const EventSearchTool = Tool.make(EventSearchToolName, {
  description:
    "Search or page authorized observation events (read-only). Optional filters: query, sourceKind, subscriptionId, eventType, from, through, cursor, limit; omit query to paginate in order. Returns status, items, and nextCursor. Searching only inspects readable events and does not mark them processed.",
  parameters: EventSearchInput,
  success: EventSearchResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...eventLookupDependencies],
})
  .annotate(Tool.Title, "Search observation events")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: true })
  .annotate(McpSchema.EnabledWhen, enabledForEventLookup(EventSearchToolName));

export const EventReadTool = Tool.make(EventReadToolName, {
  description:
    "Read one authorized observation event's content (read-only). Requires eventId and revision; optional cursor and limit paginate long text. Returns status, text, and nextCursor.",
  parameters: EventReadInput,
  success: EventReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...eventLookupDependencies],
})
  .annotate(Tool.Title, "Read observation event")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: true })
  .annotate(McpSchema.EnabledWhen, enabledForEventLookup(EventReadToolName));

const isMcpFailure = Schema.is(OrchestratorMcpFailure);

const eventLookupDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Event lookup requires a live authorized Bot Run.",
});

const eventLookupFailed = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "Event lookup failed.",
});

const runEventLookup = Effect.fn("ExodusMcp.runEventLookup")(function* <A>(
  toolName: typeof EventSearchToolName | typeof EventReadToolName,
  invoke: (
    caller: ExecutionCallerContext,
  ) => Effect.Effect<
    A,
    SqlError | { readonly _tag: "permission_denied" | "internal_fault" },
    SqlClient.SqlClient | SourceAuthorization.SourceAuthorization
  >,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, toolName);
  if (scope.client !== undefined || thread.execution === undefined) {
    return yield* eventLookupDenied;
  }
  const credential: ToolExecutionCredential = {
    threadId: thread.threadId,
    providerInstanceId: thread.providerInstanceId,
    execution: thread.execution,
  };
  const auth = yield* SourceAuthorization.SourceAuthorization;
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const caller = yield* readToolExecutionCaller(auth, credential, toolName);
        if (
          caller === undefined ||
          (scope.executionKind !== undefined && scope.executionKind !== caller.kind)
        ) {
          return yield* eventLookupDenied;
        }
        return yield* invoke(caller);
      }),
    )
    .pipe(
      Effect.mapError((error) => {
        if (isMcpFailure(error)) return error;
        if (error._tag === "permission_denied") return eventLookupDenied;
        return eventLookupFailed;
      }),
    );
});

export const eventLookupHandlers = {
  [EventSearchToolName]: McpToolAccess.readsAsCaller((input: typeof EventSearchInput.Type) =>
    runEventLookup(EventSearchToolName, (caller) => searchEvents(caller, input)),
  ),
  [EventReadToolName]: McpToolAccess.readsAsCaller((input: typeof EventReadInput.Type) =>
    runEventLookup(EventReadToolName, (caller) => readEvent(caller, input)),
  ),
};
