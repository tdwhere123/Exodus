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
import { sharedMatters } from "../../../../../work/matter/sharedMatters.ts";
import { OrchestrationEventStore } from "../../../../../platform/sqlite/OrchestrationEventStore.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import { MatterSuggestion, MatterText } from "@exodus/contracts/work";
import {
  ExodusToolCategoryTag,
  MatterToolName,
} from "../../../../../access/tool-policy/toolCatalog.ts";
import { readToolExecutionCaller } from "../../../../../source/reader/personaAccess.ts";

const MatterInput = Schema.Struct({
  snapshotId: Schema.NullOr(Schema.NonEmptyString),
  collaborationId: Schema.optionalKey(Schema.NonEmptyString),
  expectedVersion: Schema.optionalKey(PositiveInt),
  ...MatterSuggestion.fields,
});

export const MatterTool = Tool.make(MatterToolName, {
  description:
    "Set snapshotId, progress and next to null to list approved snapshots and ongoing collaborations. Use snapshotId to read a frozen copy or propose progress or next for review. For live fields use collaborationId without a snapshot. To append progress or replace next directly, supply the current expectedVersion and only permitted changes. Re-read after a conflict.",
  parameters: MatterInput,
  success: Schema.Array(
    Schema.Union([
      Schema.Struct({
        snapshotId: Schema.String,
        title: Schema.String,
        text: Schema.NullOr(MatterText),
        pending: Schema.Boolean,
      }),
      Schema.Struct({
        collaborationId: Schema.String,
        version: PositiveInt,
        fields: Schema.Struct({
          title: Schema.optionalKey(MatterText.fields.title),
          goal: Schema.optionalKey(MatterText.fields.goal),
          decisions: Schema.optionalKey(MatterText.fields.decisions),
          progress: Schema.optionalKey(MatterText.fields.progress),
          next: Schema.optionalKey(MatterText.fields.next),
          questions: Schema.optionalKey(MatterText.fields.questions),
        }),
        permissions: Schema.Struct({ appendProgress: Schema.Boolean, replaceNext: Schema.Boolean }),
      }),
    ]),
  ),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SourceAuthorization,
    SqlClient.SqlClient,
    OrchestrationEventStore,
  ],
})
  .annotate(Tool.Title, "Review shared matters")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(McpSchema.EnabledWhen, enabledForExecution(MatterToolName, { allowWorker: false }));

const isMcpFailure = Schema.is(OrchestratorMcpFailure);
export const matterHandlers = {
  [MatterToolName]: McpToolAccess.actsAsCaller((input: typeof MatterInput.Type) =>
    Effect.gen(function* () {
      const denied = new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Use a current Main share with no conflicting pending suggestion.",
      });
      const credential = yield* requireExecutionCredential(MatterToolName, denied);
      const auth = yield* SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* readToolExecutionCaller(auth, credential, MatterToolName);
            if (caller?.kind !== "bot_main") return yield* denied;
            const result = yield* sharedMatters(caller.botId, input);
            if (!result) return yield* denied;
            return result;
          }),
        )
        .pipe(
          Effect.tap(() =>
            input.progress !== null || input.next !== null
              ? Effect.flatMap(OrchestrationEventStore, (events) => events.notifyExodusCommitted)
              : Effect.void,
          ),
          Effect.mapError((error) =>
            isMcpFailure(error)
              ? error
              : new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: "Shared matter unavailable.",
                }),
          ),
        );
    }),
  ),
};
