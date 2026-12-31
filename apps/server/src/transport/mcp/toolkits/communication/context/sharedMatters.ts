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
import { PositiveInt, RequestId } from "@exodus/contracts/protocol/identity";
import {
  MatterChangeResult,
  MatterSuggestion,
  MatterText,
  OwnMatterCommand,
  OwnMatterFocusCommand,
  OwnMatterFocusResult,
  OwnMatterRecord,
} from "@exodus/contracts/work";
import { requestNextMatterFocus } from "../../../../../conversation/main/mainNextMatterFocus.ts";
import { manageOwnMatter } from "../../../../../work/matter/matters.ts";
import { CommandAdmission } from "../../../../../execution/binding/CommandAdmission.ts";
import { canonicalJsonDigest } from "../../../../../protocol/command/UnifiedCommandReceiptStore.ts";
import { readCurrentMainBindingInTx } from "../../../../../conversation/main/mainStore.ts";
import {
  ExodusToolCategoryTag,
  MatterToolName,
} from "../../../../../access/tool-policy/toolCatalog.ts";
import { readToolExecutionCaller } from "../../../../../source/reader/personaAccess.ts";

const MatterInput = Schema.Struct({
  // The own branch does not require a share. Shared commands retain their established contract.
  own: Schema.optionalKey(Schema.Union([OwnMatterCommand, OwnMatterFocusCommand])),
  snapshotId: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  collaborationId: Schema.optionalKey(Schema.NonEmptyString),
  expectedVersion: Schema.optionalKey(PositiveInt),
  progress: Schema.optionalKey(MatterSuggestion.fields.progress),
  next: Schema.optionalKey(MatterSuggestion.fields.next),
});

export const MatterTool = Tool.make(MatterToolName, {
  description:
    "Maintain your own ongoing work without a share or project. Use own:{action:'list'} to find existing matters (latest 100), own:{action:'create',text:{title,goal,decisions,progress,next,questions}} to record a durable goal, or own:{action:'read',matterId} to get its full notes and version. Use own:{action:'update',matterId,expectedVersion,appendProgress?,next?,title?,goal?,decisions?,questions?} to maintain it, and own:{action:'setStatus',matterId,expectedVersion,status} for ongoing, paused or completed. Only record real work worth following up, not ordinary chatter; prefer updating an existing matter. This does not move the current conversation or start background work. After creating or updating your own matter, if the user clearly wants this to be the ongoing focus, request own:{action:'focusNext',matterId,expectedVersion} before completing your answer. Do not use focusNext for lookup or comparison. It only selects the next plain user turn if your current turn settles and the request remains valid; it never replays your answer or grants access. Separately, without own, set snapshotId, progress and next to null to list approved snapshots and collaborations. Use snapshotId to read a frozen copy or suggest progress or next; use collaborationId with current expectedVersion to update only granted live fields. Re-read after conflicts.",
  parameters: MatterInput,
  success: Schema.Array(
    Schema.Union([
      OwnMatterRecord,
      OwnMatterFocusResult,
      MatterChangeResult,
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
    CommandAdmission,
  ],
})
  .annotate(Tool.Title, "Maintain matters")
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
      if (input.own !== undefined) {
        const ownDenied = new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only the current Main can manage its own matters.",
        });
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (
          !scope.toolCallId ||
          scope.client !== undefined ||
          scope.thread?.subagent ||
          scope.executionKind !== "bot_main" ||
          input.snapshotId != null ||
          input.collaborationId !== undefined ||
          input.expectedVersion !== undefined ||
          input.progress != null ||
          input.next != null
        )
          return yield* ownDenied;
        const caller = yield* readToolExecutionCaller(auth, credential, MatterToolName).pipe(
          Effect.mapError(() => ownDenied),
        );
        if (caller?.kind !== "bot_main") return yield* ownDenied;
        // Verify the same caller and pointer at commit, including exact receipt replay.
        const verifyCaller = Effect.gen(function* () {
          const live = yield* readToolExecutionCaller(auth, credential, MatterToolName);
          if (
            live?.kind !== "bot_main" ||
            live.botId !== caller.botId ||
            live.conversationId !== caller.conversationId
          )
            return false;
          const current = yield* readCurrentMainBindingInTx(live.conversationId);
          return current?.bindingId === live.bindingId && current.generation === live.generation;
        }).pipe(Effect.orElseSucceed(() => false));
        const requestId = RequestId.make(
          "matter-own:" +
            canonicalJsonDigest([
              caller.botId,
              caller.bindingId,
              credential.execution.runId,
              scope.toolCallId,
            ]),
        );
        const own = input.own;
        const operation = Effect.gen(function* () {
          return own.action === "focusNext"
            ? yield* requestNextMatterFocus(
                caller,
                credential.execution.runId,
                requestId,
                own,
                verifyCaller,
              )
            : yield* manageOwnMatter(caller.botId, requestId, own, verifyCaller);
        });
        return yield* operation.pipe(
          Effect.mapError((error) => {
            if (error._tag === "permission_denied") return ownDenied;
            if (error._tag === "version_conflict" || error._tag === "request_conflict")
              return new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  "Matter changed or request conflicted. Read the current matter before updating again.",
              });
            if (error._tag === "target_invalidated")
              return new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  "Matter is paused, completed, or the requested change or next focus is invalid.",
              });
            return new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Own matter unavailable.",
            });
          }),
        );
      }
      // Native MCP omits nullable optional fields. Absence means list/read,
      // never an implicit write or share; the existing shared handler still
      // authorizes every returned snapshot and every proposed change.
      const sharedInput = {
        snapshotId: input.snapshotId ?? null,
        progress: input.progress ?? null,
        next: input.next ?? null,
        ...(input.collaborationId === undefined ? {} : { collaborationId: input.collaborationId }),
        ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
      };
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* readToolExecutionCaller(auth, credential, MatterToolName);
            if (caller?.kind !== "bot_main") return yield* denied;
            const result = yield* sharedMatters(caller.botId, sharedInput);
            if (!result) return yield* denied;
            return result;
          }),
        )
        .pipe(
          Effect.tap(() =>
            sharedInput.progress !== null || sharedInput.next !== null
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
