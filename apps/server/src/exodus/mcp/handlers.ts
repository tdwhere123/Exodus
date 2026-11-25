import { OrchestratorMcpFailure } from "@exodus/contracts";
import {
  CreateBotsToolName,
  type BotBatchCreateItem,
  type ExecutionCallerContext,
  type RequestId,
  PersonaDocumentTooLargeError,
  type Revision,
  RichViewCreateError,
  RoomId,
  type SourceId,
  StartWorkerResult,
  WorkItemId,
  WorkStartWorkerCommand,
  RequestId as WorkRequestId,
} from "@exodus/contracts/exodus";
import {
  isExodusMcpToolAllowed,
  resolvePiToolCeiling,
} from "@exodus/provider-pi/server/toolCeiling";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { BotService } from "../bots/BotService.ts";
import * as PersonaDocuments from "../persona/PersonaDocuments.ts";
import { requireHumanSourceRef, requirePersonaCaller } from "./personaAccess.ts";
import { RichContentService } from "../rich-content/richContentService.ts";
import { readConversationState } from "../rich-content/richContentStore.ts";
import {
  ExodusToolkit,
  ExodusUiToolName,
  StartWorkerToolName,
  WorkerGrantRequired,
} from "./tools.ts";
import { WorkService } from "../work/workService.ts";

const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const isCreateViewError = Schema.is(RichViewCreateError);
const decodeWorkerReceipt = Schema.decodeUnknownEffect(
  Schema.Union([StartWorkerResult, WorkerGrantRequired]),
);
const isTooLarge = Schema.is(PersonaDocumentTooLargeError);
const failWrite = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const toWriteFailure = (error: unknown) => {
  if (isMcpFailure(error)) return Effect.fail(error);
  if (isTooLarge(error)) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "Persona document exceeds the maximum size.",
      }),
    );
  }
  return Effect.fail(failWrite("Persona self-write failed."));
};

const writeAgreement = Effect.fn("ExodusMcp.updateSelfAgreement")(function* (input: {
  readonly expectedRevision: Revision | null;
  readonly change: string;
  readonly sourceRef: SourceId;
}) {
  const caller = yield* requirePersonaCaller();
  yield* requireHumanSourceRef(caller, input.sourceRef);
  const documents = yield* PersonaDocuments.PersonaDocuments;
  return yield* documents.updateSelfAgreement({
    botId: caller.botId,
    expectedRevision: input.expectedRevision,
    change: input.change,
    sourceRef: input.sourceRef,
  });
});

const writeHabits = Effect.fn("ExodusMcp.updateSelfHabits")(function* (input: {
  readonly expectedRevision: Revision | null;
  readonly change: string;
}) {
  const caller = yield* requirePersonaCaller();
  const documents = yield* PersonaDocuments.PersonaDocuments;
  return yield* documents.updateSelfHabits({
    botId: caller.botId,
    expectedRevision: input.expectedRevision,
    change: input.change,
  });
});

const inPersonaTransaction = Effect.fn("ExodusMcp.validateAndWritePersona")(function* <A, E, R>(
  write: Effect.Effect<A, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(write);
});

const batchDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "Creating Bots requires an authorized Main Bot binding and a readable human user message sourceRef.",
});

const createBots = Effect.fn("ExodusMcp.createBots")(function* (input: {
  readonly batchRequestId: RequestId;
  readonly sourceRef: SourceId;
  readonly items: ReadonlyArray<BotBatchCreateItem>;
  readonly retryFailedOnly?: boolean;
}) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "Create Bots");
  if (thread.execution === undefined) return yield* batchDenied;
  const authorization = yield* SourceAuthorization;
  const allowedToolIds = yield* authorization.readAuthorizedToolIds({
    ...thread,
    execution: thread.execution,
  });
  if (allowedToolIds === undefined) return yield* batchDenied;
  const ceiling = yield* Effect.try({
    try: () => resolvePiToolCeiling({ allowedToolIds }),
    catch: () => batchDenied,
  });
  if (!isExodusMcpToolAllowed(ceiling, CreateBotsToolName)) return yield* batchDenied;
  const caller = yield* authorization.readLiveCallerByThread(thread.threadId);
  if (
    caller?.bindingId !== thread.execution.bindingId ||
    caller.generation !== thread.execution.bindingGeneration
  ) {
    return yield* batchDenied;
  }
  const bots = yield* BotService;
  return yield* bots.batchCreateBots({ ...input, caller });
});

const uiDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Creating a structured view requires a live authorized Bot Run.",
});

const resolveViewAudience = Effect.fn("ExodusMcp.resolveViewAudience")(function* (
  caller: ExecutionCallerContext,
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) return { roomId: null, workItemId: null };
  let roomId: RoomId | null = null;
  let workItemId: WorkItemId | null = null;
  if (caller.kind === "room_member") {
    const conversation = yield* readConversationState(caller.conversationId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql.value),
    );
    roomId = conversation?.roomId == null ? null : RoomId.make(conversation.roomId);
  }
  if (caller.kind === "ephemeral_worker") {
    const [row] = yield* sql.value<{ readonly workItemId: string }>`
      SELECT work_item_id AS workItemId
      FROM exodus_work_attempts
      WHERE child_thread_id = ${caller.threadId}
      LIMIT 1
    `;
    if (row !== undefined) workItemId = WorkItemId.make(row.workItemId);
  }
  return { roomId, workItemId };
});

const createUiView = Effect.fn("ExodusMcp.createUiView")(function* (input: {
  readonly title: string | null;
  readonly components: ReadonlyArray<unknown>;
}) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, ExodusUiToolName);
  const execution = thread.execution;
  if (execution === undefined) return yield* uiDenied;
  const auth = yield* SourceAuthorization;
  const ids = yield* auth
    .readAuthorizedToolIds({ ...thread, execution })
    .pipe(Effect.mapError(() => uiDenied));
  if (ids === undefined) return yield* uiDenied;
  const ceiling = yield* Effect.try({
    try: () => resolvePiToolCeiling({ allowedToolIds: ids }),
    catch: () => uiDenied,
  });
  if (!isExodusMcpToolAllowed(ceiling, ExodusUiToolName)) return yield* uiDenied;
  const caller = yield* auth
    .readLiveCallerByThread(thread.threadId)
    .pipe(Effect.mapError(() => uiDenied));
  if (
    caller === undefined ||
    caller.bindingId !== execution.bindingId ||
    caller.generation !== execution.bindingGeneration
  ) {
    return yield* uiDenied;
  }
  const rich = yield* Effect.serviceOption(RichContentService);
  if (Option.isNone(rich)) return yield* failWrite("Structured views are unavailable.");
  const audience = yield* resolveViewAudience(caller);
  const created = yield* rich.value.createView({
    author: { kind: "bot", botId: caller.botId, originBindingId: caller.bindingId },
    conversationId: caller.conversationId,
    roomId: audience.roomId,
    workItemId: audience.workItemId,
    projectId: caller.projectId,
    title: input.title,
    components: input.components,
  });
  return {
    viewId: created.view.viewId,
    version: created.view.sourceVersion,
    status: created.view.status,
    components: created.view.components,
    degradedCount: created.degradedComponentIds.length,
    view: {
      viewId: created.view.viewId,
      title: created.view.title,
      conversationId: created.view.conversationId,
      sourceVersion: created.view.sourceVersion,
      status: created.view.status,
    },
  };
});

export const layer = McpToolAccess.toLayer(ExodusToolkit, {
  [StartWorkerToolName]: McpToolAccess.actsAsCaller(({ requestId, ...input }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, StartWorkerToolName);
      const unauthorized = new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Worker admission requires a live authorized Bot Run.",
      });
      const execution = thread.execution;
      if (execution === undefined) return yield* unauthorized;
      const auth = yield* SourceAuthorization;
      const ids = yield* auth
        .readAuthorizedToolIds({ ...thread, execution })
        .pipe(Effect.mapError(() => unauthorized));
      if (
        ids === undefined ||
        !isExodusMcpToolAllowed(resolvePiToolCeiling({ allowedToolIds: ids }), StartWorkerToolName)
      )
        return yield* unauthorized;
      const caller = yield* auth
        .readLiveCallerByThread(thread.threadId)
        .pipe(Effect.mapError(() => unauthorized));
      if (
        caller === undefined ||
        caller.kind === "ephemeral_worker" ||
        caller.bindingId !== execution.bindingId ||
        caller.generation !== execution.bindingGeneration
      )
        return yield* unauthorized;
      const workers = yield* Effect.serviceOption(WorkService);
      if (Option.isNone(workers)) return yield* failWrite("Worker admission is unavailable.");
      const receipt = yield* workers.value
        .startWorker(
          {
            command: WorkStartWorkerCommand,
            expectedVersion: null,
            requestId: WorkRequestId.make(`worker:${caller.bindingId}:${requestId}`),
            payload: {
              ...input,
              responsibleBotId: caller.botId,
              parentRunId: execution.runId,
              origin: {
                bindingId: caller.bindingId,
                conversationId: caller.conversationId,
                initiator: { kind: "bot", botId: caller.botId },
                audience: { kind: "bot_private", botId: caller.botId },
                messageId: null,
              },
            },
          },
          { kind: "bot", caller, runId: execution.runId },
        )
        .pipe(Effect.mapError(() => failWrite("Worker admission failed.")));
      if (receipt.outcome.kind === "error")
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Worker admission rejected (${receipt.outcome.error._tag}).`,
        });
      return yield* decodeWorkerReceipt(receipt.outcome.value).pipe(
        Effect.mapError(() => failWrite("Worker admission returned an invalid receipt.")),
      );
    }),
  ),
  [ExodusUiToolName]: McpToolAccess.actsAsCaller((input) =>
    createUiView({ title: input.title ?? null, components: input.components }).pipe(
      Effect.mapError((error) => {
        if (isMcpFailure(error)) return error;
        if (isCreateViewError(error) && error._tag === "invalid_view") {
          return new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `The view is invalid (${error.reason}).`,
          });
        }
        return failWrite("Structured view creation failed.");
      }),
    ),
  ),
  [CreateBotsToolName]: McpToolAccess.actsAsCaller((input) =>
    createBots(input).pipe(
      Effect.mapError((error) => {
        if (isMcpFailure(error)) return error;
        switch (error._tag) {
          case "permission_denied":
            return batchDenied;
          case "request_conflict":
            return new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "The batchRequestId conflicts with a previous batch or item.",
            });
          default:
            return failWrite("Bot batch creation failed.");
        }
      }),
    ),
  ),
  update_self_agreement: McpToolAccess.actsAsCaller((input) =>
    inPersonaTransaction(writeAgreement(input)).pipe(Effect.catch(toWriteFailure)),
  ),
  update_self_habits: McpToolAccess.actsAsCaller((input) =>
    inPersonaTransaction(writeHabits(input)).pipe(Effect.catch(toWriteFailure)),
  ),
});
