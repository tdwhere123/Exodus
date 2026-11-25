import {
  CommandId,
  type OrchestrationV2Run,
  PositiveInt,
  RunId,
  ThreadId,
} from "@exodus/contracts";
import {
  type BotId,
  BotModelReadiness,
  type CommandEnvelope,
  CommandError,
  type CommandReceipt,
  MainCancelQueuedItemPayload,
  MainEditQueuedItemPayload,
  MainPromoteQueuedItemToSteerPayload,
  MainQueueMutationResult,
  MainStopRunPayload,
  MainStopRunResult,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isActiveRun } from "../../orchestration-v2/policy/CommandPolicy.ts";
import * as ThreadManagement from "../../orchestration-v2/threads/ThreadManagementService.ts";
import type { CommandAdmission } from "../admission/CommandAdmission.ts";
import { readBotById } from "../bots/botStore.ts";
import { fingerprintRequest, readReceipt } from "../persistence/CommandReceipts.ts";
import {
  hasActiveProjectGrantInTx,
  readCurrentMainBindingInTx,
  readMainRunBindingInTx,
  readMainConversationInTx,
} from "./mainStore.ts";

type PositiveIntValue = typeof PositiveInt.Type;

const decodeStopPayload = Schema.decodeUnknownEffect(MainStopRunPayload);
const decodeEditPayload = Schema.decodeUnknownEffect(MainEditQueuedItemPayload);
const decodeCancelPayload = Schema.decodeUnknownEffect(MainCancelQueuedItemPayload);
const decodePromotePayload = Schema.decodeUnknownEffect(MainPromoteQueuedItemToSteerPayload);
const encodeStopResult = Schema.encodeEffect(MainStopRunResult);
const encodeQueueResult = Schema.encodeEffect(MainQueueMutationResult);

export type MainPreconditionError = Extract<
  CommandError,
  | { readonly _tag: "configuration_unavailable" }
  | { readonly _tag: "target_invalidated" }
  | { readonly _tag: "version_conflict" }
  | { readonly _tag: "permission_denied" }
  | { readonly _tag: "internal_fault" }
>;

export type MainRejectionReason =
  | "invalid_payload"
  | "bot_missing"
  | "bot_not_active"
  | "conversation_missing"
  | "binding_missing"
  | "binding_invalidated"
  | "project_grant_required"
  | "model_unready"
  | "held_queue_disposition_required"
  | "held_queue_not_active"
  | "invalid_steer_target"
  | "invalid_queue_target"
  | "run_not_active"
  | "version_conflict"
  | "request_conflict"
  | "configuration_unavailable"
  | "internal_fault";

export class MainCommandError extends Schema.TaggedError<
  MainCommandError,
  { readonly brand: unique symbol }
>()("MainCommandError", {
  reason: Schema.String,
  commandError: CommandError,
  readiness: Schema.optionalKey(BotModelReadiness),
  detail: Schema.optionalKey(Schema.String),
}) {}

const isMainCommandError = Schema.is(MainCommandError);

export interface MainControlDeps {
  readonly sql: Option.Option<SqlClient.SqlClient>;
  readonly admission: CommandAdmission["Service"];
  readonly threadManagement: Option.Option<ThreadManagement.ThreadManagementService["Service"]>;
}

const asPositiveInt = (value: number): PositiveIntValue =>
  Math.max(1, Math.trunc(value)) as PositiveIntValue;

export function mainError(
  reason: MainRejectionReason,
  commandError: CommandError,
  extra?: {
    readonly readiness?: BotModelReadiness;
    readonly detail?: string;
  },
): MainCommandError {
  return new MainCommandError({
    reason,
    commandError,
    ...(extra?.readiness === undefined ? {} : { readiness: extra.readiness }),
    ...(extra?.detail === undefined ? {} : { detail: extra.detail }),
  });
}

export function reasonFromCommandError(error: CommandError): MainRejectionReason {
  switch (error._tag) {
    case "permission_denied":
      return "project_grant_required";
    case "version_conflict":
      return "version_conflict";
    case "configuration_unavailable":
      return "configuration_unavailable";
    case "request_conflict":
      return "request_conflict";
    case "target_invalidated":
      return "binding_invalidated";
    case "unknown_outcome":
    case "PersonaDocumentTooLargeError":
    case "PersonaIntegrityError":
    case "internal_fault":
      return "internal_fault";
  }
}

export function toPreconditionError(error: CommandError): MainPreconditionError {
  switch (error._tag) {
    case "configuration_unavailable":
    case "target_invalidated":
    case "version_conflict":
    case "permission_denied":
    case "internal_fault":
      return error;
    case "request_conflict":
    case "unknown_outcome":
    case "PersonaDocumentTooLargeError":
    case "PersonaIntegrityError":
      return { _tag: "internal_fault" };
  }
}

function mapOrchestratorFailureToMainError(
  error: unknown,
  fallbackVersion?: { readonly expected: number; readonly actual: number },
): MainCommandError {
  const detail =
    typeof error === "object" &&
    error !== null &&
    "cause" in error &&
    typeof error.cause === "string"
      ? error.cause
      : typeof error === "object" &&
          error !== null &&
          "message" in error &&
          typeof error.message === "string"
        ? error.message
        : "Orchestrator command rejected.";
  const normalized = detail.toLowerCase();
  if (
    normalized.includes("version conflict") ||
    normalized.includes("revision or status conflict")
  ) {
    return mainError(
      "version_conflict",
      {
        _tag: "version_conflict",
        expectedVersion: asPositiveInt(fallbackVersion?.expected ?? 1),
        actualVersion: asPositiveInt(fallbackVersion?.actual ?? 1),
      },
      { detail },
    );
  }
  if (normalized.includes("user-stop pause")) {
    return mainError(
      "held_queue_disposition_required",
      { _tag: "configuration_unavailable" },
      { detail },
    );
  }
  return mainError(
    "target_invalidated" as MainRejectionReason,
    { _tag: "target_invalidated" },
    { detail },
  );
}

function requireQueuedRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  runId: RunId,
  expectedRevision: number,
): Effect.Effect<OrchestrationV2Run, MainCommandError> {
  const run = runs.find((candidate) => candidate.id === runId);
  if (run === undefined || run.status !== "queued") {
    return Effect.fail(mainError("invalid_queue_target", { _tag: "target_invalidated" }));
  }
  const actualRevision = run.queueRevision ?? 0;
  if (actualRevision !== expectedRevision) {
    return Effect.fail(
      mainError(
        "version_conflict",
        {
          _tag: "version_conflict",
          expectedVersion: asPositiveInt(expectedRevision + 1),
          actualVersion: asPositiveInt(actualRevision + 1),
        },
        { detail: `Queued item ${runId} revision mismatch.` },
      ),
    );
  }
  return Effect.succeed(run);
}

const requireSql = (sql: Option.Option<SqlClient.SqlClient>) =>
  Effect.fromOption(sql).pipe(
    Effect.mapError(() =>
      mainError(
        "configuration_unavailable",
        { _tag: "configuration_unavailable" },
        {
          detail: "SQLite connection is unavailable.",
        },
      ),
    ),
  );

export const checkExistingMainReceipt = Effect.fn("ExodusMainControl.checkReceipt")(function* <T>(
  deps: MainControlDeps,
  envelope: CommandEnvelope,
  decodeSuccess: (value: unknown) => Effect.Effect<T, Schema.SchemaError>,
): Effect.fn.Return<
  Option.Option<{ readonly receipt: CommandReceipt; readonly result: T }>,
  MainCommandError
> {
  const sql = yield* requireSql(deps.sql);
  const stored = yield* readReceipt(sql, envelope.requestId).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })),
  );
  if (stored === undefined) return Option.none();
  const fingerprint = fingerprintRequest(envelope);
  if (
    stored.requestDigest !== fingerprint.requestDigest ||
    stored.payloadHash !== fingerprint.payloadHash
  ) {
    return yield* mainError("request_conflict", {
      _tag: "request_conflict",
      requestId: envelope.requestId,
    });
  }
  const receipt: CommandReceipt = {
    requestId: stored.requestId,
    receiptId: stored.receiptId,
    outcome: stored.outcome,
    createdAt: stored.createdAt,
  };
  if (receipt.outcome.kind === "error") {
    return yield* mainError(reasonFromCommandError(receipt.outcome.error), receipt.outcome.error);
  }
  const decoded = yield* decodeSuccess(receipt.outcome.value).pipe(
    Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })),
  );
  return Option.some({ receipt, result: decoded });
});

export const recordRejectedMainReceipt = Effect.fn("ExodusMainControl.recordRejectedReceipt")(
  function* (deps: MainControlDeps, envelope: CommandEnvelope, err: MainCommandError) {
    if (err.commandError._tag !== "request_conflict") {
      yield* deps.admission
        .admit(envelope, Effect.fail(toPreconditionError(err.commandError)))
        .pipe(Effect.ignore);
    }
    return yield* err;
  },
);

const commitControlReceipt = Effect.fn("ExodusMainControl.commitControlReceipt")(function* <T>(
  deps: MainControlDeps,
  envelope: CommandEnvelope,
  value: Schema.Json,
  result: T,
) {
  const receipt = yield* deps.admission
    .admit(envelope, Effect.succeed({ value, changes: [], effects: [] }))
    .pipe(Effect.mapError((commandError) => mainError("internal_fault", commandError)));
  if (receipt.outcome.kind === "error") {
    return yield* mainError(reasonFromCommandError(receipt.outcome.error), receipt.outcome.error);
  }
  return { receipt, result };
});

const loadControlBinding = Effect.fn("ExodusMainControl.loadControlBinding")(function* (
  deps: MainControlDeps,
  botId: BotId,
  runId: RunId,
  options: { readonly requireActiveBot: boolean; readonly requireActiveGrant: boolean },
) {
  const sql = yield* requireSql(deps.sql);
  const threadManagement = yield* Effect.fromOption(deps.threadManagement).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const resolved = yield* Effect.gen(function* () {
    const bot = yield* readBotById(botId);
    if (bot === undefined) return yield* mainError("bot_missing", { _tag: "target_invalidated" });
    if (options.requireActiveBot ? bot.lifecycle !== "active" : bot.lifecycle === "deleted") {
      return yield* mainError("bot_not_active", { _tag: "target_invalidated" });
    }
    const conversation = yield* readMainConversationInTx(bot.botId);
    if (conversation === undefined) {
      return yield* mainError("conversation_missing", { _tag: "target_invalidated" });
    }
    const binding =
      (yield* readMainRunBindingInTx(conversation.conversationId, botId, runId)) ??
      (yield* readCurrentMainBindingInTx(conversation.conversationId));
    if (binding === undefined || (options.requireActiveGrant && binding.status !== "valid")) {
      return yield* mainError("binding_invalidated", { _tag: "target_invalidated" });
    }
    if (
      options.requireActiveGrant &&
      binding.projectId !== null &&
      !(yield* hasActiveProjectGrantInTx(bot.botId, binding.projectId))
    ) {
      return yield* mainError("project_grant_required", { _tag: "permission_denied" });
    }
    return { bot, conversation, binding };
  }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError((error) =>
      isMainCommandError(error) ? error : mainError("internal_fault", { _tag: "internal_fault" }),
    ),
  );
  const projection = yield* threadManagement.getThreadProjection(resolved.binding.threadId).pipe(
    Effect.mapError(() =>
      mainError(
        "binding_missing",
        { _tag: "target_invalidated" },
        {
          detail: "Main thread projection is not initialized.",
        },
      ),
    ),
  );
  return { ...resolved, sql, projection, threadManagement };
});

const stopMainRunWithDeps = Effect.fn("ExodusMainControl.stopMainRun")(function* (
  deps: MainControlDeps,
  envelope: CommandEnvelope,
) {
  const payload = yield* decodeStopPayload(envelope.payload).pipe(
    Effect.mapError(() => mainError("invalid_payload", { _tag: "target_invalidated" })),
  );
  const existing = yield* checkExistingMainReceipt(
    deps,
    envelope,
    Schema.decodeUnknownEffect(MainStopRunResult),
  );
  if (Option.isSome(existing)) return existing.value;

  const outcome = yield* Effect.result(
    Effect.gen(function* () {
      const { conversation, binding, projection, threadManagement } = yield* loadControlBinding(
        deps,
        payload.botId,
        payload.runId,
        { requireActiveBot: false, requireActiveGrant: false },
      );
      const run = projection.runs.find((candidate) => candidate.id === payload.runId);
      if (run === undefined)
        return yield* mainError("run_not_active", { _tag: "target_invalidated" });
      if (run.activeAttemptId !== payload.expectedVersion) {
        const expectedAttempt = projection.attempts.find((a) => a.id === payload.expectedVersion);
        const actualAttempt = projection.attempts.find((a) => a.id === run.activeAttemptId);
        return yield* mainError("version_conflict", {
          _tag: "version_conflict",
          expectedVersion: asPositiveInt(expectedAttempt?.attemptOrdinal ?? 1),
          actualVersion: asPositiveInt(actualAttempt?.attemptOrdinal ?? 1),
        });
      }
      yield* threadManagement
        .dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`server:exodus:main:${envelope.requestId}`),
          threadId: binding.threadId,
          runId: payload.runId,
          expectedVersion: payload.expectedVersion,
          ...(payload.reason === undefined ? {} : { reason: payload.reason }),
        })
        .pipe(Effect.mapError((err) => mapOrchestratorFailureToMainError(err)));
      const resultValue: MainStopRunResult = {
        botId: payload.botId,
        conversationId: conversation.conversationId,
        bindingId: binding.bindingId,
        threadId: binding.threadId,
        runId: payload.runId,
      };
      const encoded = yield* encodeStopResult(resultValue).pipe(
        Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })),
      );
      return { resultValue, encoded: encoded as Schema.Json };
    }),
  );
  if (Result.isFailure(outcome)) {
    return yield* recordRejectedMainReceipt(deps, envelope, outcome.failure);
  }
  return yield* commitControlReceipt(
    deps,
    envelope,
    outcome.success.encoded,
    outcome.success.resultValue,
  );
});

interface CommittedNativeEventRow {
  readonly eventType: string;
  readonly metadataJson: string;
  readonly payloadJson: string;
}

interface ParsedCommittedNativeEvent {
  readonly eventType: string;
  readonly runId: string | undefined;
  readonly payload: Record<string, unknown> | undefined;
}

interface QueueMutationSpec<P> {
  readonly commandType: "queued-run.edit" | "queued-run.cancel" | "queued-message.promote-to-steer";
  readonly matchesEvents: (
    payload: P,
    events: ReadonlyArray<ParsedCommittedNativeEvent>,
  ) => boolean;
}

function parseJsonRecord(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function hasCancelledRunEvent(
  events: ReadonlyArray<ParsedCommittedNativeEvent>,
  runId: RunId,
  expectedRevision: number,
): boolean {
  return events.some((event) => {
    if (event.eventType !== "run.updated" || event.runId !== runId) return false;
    return (
      event.payload?.id === runId &&
      event.payload.status === "cancelled" &&
      (typeof event.payload.queueRevision === "number" ? event.payload.queueRevision : 0) ===
        expectedRevision + 1
    );
  });
}

const checkCommittedNativeQueueReceipt = Effect.fn(
  "ExodusMainControl.checkCommittedNativeQueueReceipt",
)(function* <P extends { readonly expectedRevision: number }>(input: {
  readonly sql: SqlClient.SqlClient;
  readonly requestId: CommandEnvelope["requestId"];
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly payload: P;
  readonly spec: QueueMutationSpec<P>;
}): Effect.fn.Return<boolean, MainCommandError> {
  const { sql, requestId, commandId, threadId, payload, spec } = input;
  const [receiptRow] = yield* sql<{
    readonly aggregateKind: string;
    readonly aggregateId: string;
    readonly commandType: string;
    readonly status: string;
    readonly error: string | null;
  }>`
    SELECT
      aggregate_kind AS aggregateKind,
      aggregate_id AS aggregateId,
      command_type AS commandType,
      status,
      error
    FROM orchestration_command_receipts
    WHERE command_id = ${commandId}
  `.pipe(Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })));

  if (receiptRow === undefined) return false;
  if (
    receiptRow.aggregateKind !== "thread" ||
    receiptRow.aggregateId !== threadId ||
    receiptRow.commandType !== spec.commandType
  ) {
    return yield* mainError("request_conflict", {
      _tag: "request_conflict",
      requestId,
    });
  }
  if (receiptRow.status === "rejected") {
    return yield* mapOrchestratorFailureToMainError(
      { cause: receiptRow.error ?? "Orchestrator command rejected." },
      { expected: payload.expectedRevision + 1, actual: payload.expectedRevision + 1 },
    );
  }
  if (receiptRow.status !== "accepted") {
    return yield* mainError("internal_fault", { _tag: "internal_fault" });
  }

  const eventRows = yield* sql<CommittedNativeEventRow>`
    SELECT
      event_type AS eventType,
      metadata_json AS metadataJson,
      payload_json AS payloadJson
    FROM orchestration_events
    WHERE command_id = ${commandId}
      AND aggregate_kind = 'thread'
      AND stream_id = ${threadId}
      AND application_event_version = 2
    ORDER BY sequence ASC
  `.pipe(Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })));

  const parsedEvents: ReadonlyArray<ParsedCommittedNativeEvent> = eventRows.map((row) => {
    const metadata = parseJsonRecord(row.metadataJson);
    const payloadRecord = parseJsonRecord(row.payloadJson);
    const runId =
      typeof metadata?.runId === "string"
        ? metadata.runId
        : typeof payloadRecord?.runId === "string"
          ? payloadRecord.runId
          : undefined;
    return {
      eventType: row.eventType,
      runId,
      payload: payloadRecord,
    };
  });

  if (!spec.matchesEvents(payload, parsedEvents)) {
    return yield* mainError("request_conflict", {
      _tag: "request_conflict",
      requestId,
    });
  }
  return true;
});

const runQueueMutation = Effect.fn("ExodusMainControl.runQueueMutation")(function* <
  P extends { readonly botId: BotId; readonly expectedRevision: number } & (
    | { readonly runId: RunId }
    | { readonly queuedRunId: RunId }
  ),
>(
  deps: MainControlDeps,
  envelope: CommandEnvelope,
  decode: (value: unknown) => Effect.Effect<P, Schema.SchemaError>,
  spec: QueueMutationSpec<P>,
  execute: (input: {
    readonly payload: P;
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly threadManagement: ThreadManagement.ThreadManagementService["Service"];
  }) => Effect.Effect<void, MainCommandError>,
) {
  const payload = yield* decode(envelope.payload).pipe(
    Effect.mapError(() => mainError("invalid_payload", { _tag: "target_invalidated" })),
  );
  const existing = yield* checkExistingMainReceipt(
    deps,
    envelope,
    Schema.decodeUnknownEffect(MainQueueMutationResult),
  );
  if (Option.isSome(existing)) return existing.value;

  const outcome = yield* Effect.result(
    Effect.gen(function* () {
      const { conversation, binding, sql, projection, threadManagement } =
        yield* loadControlBinding(
          deps,
          payload.botId,
          "runId" in payload ? payload.runId : payload.queuedRunId,
          {
            requireActiveBot: true,
            requireActiveGrant: true,
          },
        );
      const commandId = CommandId.make(`server:exodus:main:${envelope.requestId}`);
      // A process stop between native dispatch and Main receipt commit leaves the native
      // command receipt and events committed while projection already reflects the mutation.
      const alreadyCommitted = yield* checkCommittedNativeQueueReceipt({
        sql,
        requestId: envelope.requestId,
        commandId,
        threadId: binding.threadId,
        payload,
        spec,
      });
      if (!alreadyCommitted) {
        yield* execute({
          payload,
          runs: projection.runs,
          threadId: binding.threadId,
          commandId,
          threadManagement,
        });
      }
      const resultValue: MainQueueMutationResult = {
        botId: payload.botId,
        conversationId: conversation.conversationId,
        bindingId: binding.bindingId,
        threadId: binding.threadId,
      };
      const encoded = yield* encodeQueueResult(resultValue).pipe(
        Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })),
      );
      return { resultValue, encoded: encoded as Schema.Json };
    }),
  );
  if (Result.isFailure(outcome)) {
    return yield* recordRejectedMainReceipt(deps, envelope, outcome.failure);
  }
  return yield* commitControlReceipt(
    deps,
    envelope,
    outcome.success.encoded,
    outcome.success.resultValue,
  );
});

const editQueueMutationSpec: QueueMutationSpec<MainEditQueuedItemPayload> = {
  commandType: "queued-run.edit",
  matchesEvents: (payload, events) => {
    const runUpdated = events.some(
      (event) =>
        event.eventType === "run.updated" &&
        event.runId === payload.runId &&
        event.payload?.id === payload.runId &&
        (typeof event.payload?.queueRevision === "number" ? event.payload.queueRevision : 0) ===
          payload.expectedRevision + 1,
    );
    const messageUpdated = events.some(
      (event) =>
        event.eventType === "message.updated" &&
        event.runId === payload.runId &&
        event.payload?.text === payload.text,
    );
    return runUpdated && messageUpdated;
  },
};

const cancelQueueMutationSpec: QueueMutationSpec<MainCancelQueuedItemPayload> = {
  commandType: "queued-run.cancel",
  matchesEvents: (payload, events) =>
    hasCancelledRunEvent(events, payload.runId, payload.expectedRevision),
};

const promoteQueueMutationSpec: QueueMutationSpec<MainPromoteQueuedItemToSteerPayload> = {
  commandType: "queued-message.promote-to-steer",
  matchesEvents: (payload, events) =>
    hasCancelledRunEvent(events, payload.queuedRunId, payload.expectedRevision) &&
    events.some(
      (event) => event.eventType === "message.updated" && event.runId === payload.targetRunId,
    ),
};

export function makeMainControlHandlers(deps: MainControlDeps) {
  return {
    stopMainRun: (envelope: CommandEnvelope) => stopMainRunWithDeps(deps, envelope),
    editMainQueuedItem: (envelope: CommandEnvelope) =>
      runQueueMutation(
        deps,
        envelope,
        decodeEditPayload,
        editQueueMutationSpec,
        ({ payload, runs, threadId, commandId, threadManagement }) =>
          Effect.gen(function* () {
            yield* requireQueuedRun(runs, payload.runId, payload.expectedRevision);
            yield* threadManagement
              .dispatch({
                type: "queued-run.edit",
                commandId,
                threadId,
                runId: payload.runId,
                expectedRevision: payload.expectedRevision,
                text: payload.text,
              })
              .pipe(
                Effect.mapError((err) =>
                  mapOrchestratorFailureToMainError(err, {
                    expected: payload.expectedRevision + 1,
                    actual: payload.expectedRevision + 1,
                  }),
                ),
              );
          }),
      ),
    cancelMainQueuedItem: (envelope: CommandEnvelope) =>
      runQueueMutation(
        deps,
        envelope,
        decodeCancelPayload,
        cancelQueueMutationSpec,
        ({ payload, runs, threadId, commandId, threadManagement }) =>
          Effect.gen(function* () {
            yield* requireQueuedRun(runs, payload.runId, payload.expectedRevision);
            yield* threadManagement
              .dispatch({
                type: "queued-run.cancel",
                commandId,
                threadId,
                runId: payload.runId,
                expectedRevision: payload.expectedRevision,
              })
              .pipe(
                Effect.mapError((err) =>
                  mapOrchestratorFailureToMainError(err, {
                    expected: payload.expectedRevision + 1,
                    actual: payload.expectedRevision + 1,
                  }),
                ),
              );
          }),
      ),
    promoteMainQueuedItemToSteer: (envelope: CommandEnvelope) =>
      runQueueMutation(
        deps,
        envelope,
        decodePromotePayload,
        promoteQueueMutationSpec,
        ({ payload, runs, threadId, commandId, threadManagement }) =>
          Effect.gen(function* () {
            yield* requireQueuedRun(runs, payload.queuedRunId, payload.expectedRevision);
            const target = runs.find((candidate) => candidate.id === payload.targetRunId);
            if (target === undefined || !isActiveRun(target)) {
              return yield* mainError("invalid_steer_target", { _tag: "target_invalidated" });
            }
            yield* threadManagement
              .dispatch({
                type: "queued-message.promote-to-steer",
                commandId,
                threadId,
                queuedRunId: payload.queuedRunId,
                targetRunId: payload.targetRunId,
                expectedRevision: payload.expectedRevision,
              })
              .pipe(
                Effect.mapError((err) =>
                  mapOrchestratorFailureToMainError(err, {
                    expected: payload.expectedRevision + 1,
                    actual: payload.expectedRevision + 1,
                  }),
                ),
              );
          }),
      ),
  };
}
