import {
  CommandId,
  PositiveInt,
  RunId,
  ThreadId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import {
  CommandReceiptResultProofJson,
  OrchestrationV2Command,
  type OrchestrationV2Run,
} from "@exodus/contracts/execution";
import { BotModelReadiness } from "@exodus/contracts/bot";
import {
  CommandError,
  type CommandEnvelope,
  type CommandReceipt,
  type CommandResultFor,
  type ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import {
  MainCancelQueuedItemCommand,
  MainCancelQueuedItemPayload,
  MainEditQueuedItemCommand,
  MainEditQueuedItemPayload,
  MainPromoteQueuedItemToSteerCommand,
  MainPromoteQueuedItemToSteerPayload,
  MainQueueMutationResult,
  MainResumeQueueCommand,
  MainResumeQueuePayload,
  MainResumeQueueResult,
  MainClearQueueCommand,
  MainClearQueuePayload,
  MainClearQueueResult,
  MainStopRunCommand,
  MainStopRunPayload,
  MainStopRunResult,
} from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { isActiveRun } from "../../execution/engine/policy/CommandPolicy.ts";
import * as ThreadManagement from "../../execution/engine/threads/ThreadManagementService.ts";
import type { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import {
  fingerprintRequest,
  isCommandReceiptFor,
  readReceipt,
} from "../../protocol/command/CommandReceipts.ts";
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

export const checkExistingMainReceipt = Effect.fn("ExodusMainControl.checkReceipt")(function* <
  K extends ExodusCommandTag,
  T,
>(
  deps: MainControlDeps,
  envelope: CommandEnvelope<K> & { readonly command: K },
  decodeSuccess: (value: unknown) => Effect.Effect<T, Schema.SchemaError>,
): Effect.fn.Return<
  Option.Option<{ readonly receipt: CommandReceipt<K>; readonly result: T }>,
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
    stored.payloadHash !== fingerprint.payloadHash ||
    !isCommandReceiptFor(stored.receipt, envelope.command)
  ) {
    return yield* mainError("request_conflict", {
      _tag: "request_conflict",
      requestId: envelope.requestId,
    });
  }
  const receipt = stored.receipt;
  if (receipt.outcome.kind === "error") {
    return yield* mainError(reasonFromCommandError(receipt.outcome.error), receipt.outcome.error);
  }
  const decoded = yield* decodeSuccess(receipt.outcome.value).pipe(
    Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })),
  );
  return Option.some({ receipt, result: decoded });
});

export const recordRejectedMainReceipt = Effect.fn("ExodusMainControl.recordRejectedReceipt")(
  function* <K extends ExodusCommandTag>(
    deps: MainControlDeps,
    envelope: CommandEnvelope<K>,
    err: MainCommandError,
  ) {
    if (err.commandError._tag !== "request_conflict") {
      yield* deps.admission
        .admit(envelope, Effect.fail(toPreconditionError(err.commandError)))
        .pipe(Effect.ignore);
    }
    return yield* err;
  },
);

type NativeMainControl = Extract<
  OrchestrationV2Command,
  {
    readonly type:
      | "run.interrupt"
      | "queued-run.edit"
      | "queued-run.cancel"
      | "queue.resume"
      | "queue.clear"
      | "queued-message.promote-to-steer";
  }
>;

const ReservedMainControl = Schema.Struct({
  command: OrchestrationV2Command,
  target: MainQueueMutationResult,
});
const decodeReservedMainControl = Schema.decodeUnknownEffect(ReservedMainControl);
const encodeReservedMainControl = Schema.encodeEffect(ReservedMainControl);

const resolveControlTarget = Effect.fn("ExodusMainControl.resolveTarget")(function* (
  botId: BotId,
  runId: RunId | undefined,
  stopping: boolean,
) {
  const bot = yield* readBotById(botId);
  if (bot === undefined) return yield* mainError("bot_missing", { _tag: "target_invalidated" });
  if (stopping ? bot.lifecycle === "deleted" : bot.lifecycle !== "active") {
    return yield* mainError("bot_not_active", { _tag: "target_invalidated" });
  }
  const conversation = yield* readMainConversationInTx(botId);
  if (conversation === undefined) {
    return yield* mainError("conversation_missing", { _tag: "target_invalidated" });
  }
  const binding =
    (runId === undefined
      ? undefined
      : yield* readMainRunBindingInTx(conversation.conversationId, botId, runId)) ??
    (yield* readCurrentMainBindingInTx(conversation.conversationId));
  if (binding === undefined || (!stopping && binding.status !== "valid")) {
    return yield* mainError("binding_invalidated", { _tag: "target_invalidated" });
  }
  if (
    !stopping &&
    binding.projectId !== null &&
    !(yield* hasActiveProjectGrantInTx(botId, binding.projectId))
  ) {
    return yield* mainError("project_grant_required", { _tag: "permission_denied" });
  }
  return {
    botId,
    conversationId: conversation.conversationId,
    bindingId: binding.bindingId,
    threadId: binding.threadId,
  } satisfies MainQueueMutationResult;
});

function controlRunId(command: NativeMainControl): RunId | undefined {
  if (command.type === "queued-message.promote-to-steer") return command.queuedRunId;
  return "runId" in command ? command.runId : undefined;
}

const validateNativeTarget = Effect.fn("ExodusMainControl.validateNativeTarget")(function* (
  threads: ThreadManagement.ThreadManagementService["Service"],
  command: NativeMainControl,
) {
  const { thread, runs, attempts } = yield* threads
    .getThreadProjection(command.threadId)
    .pipe(Effect.mapError(() => mainError("binding_missing", { _tag: "target_invalidated" })));
  if (command.type === "queue.resume" || command.type === "queue.clear") {
    const pause = thread.queuePause;
    if (pause?.hold == null || command.expectedPauseVersion === undefined) {
      return yield* mainError("held_queue_not_active", { _tag: "target_invalidated" });
    }
    if (command.expectedPauseVersion !== pause.version) {
      return yield* mainError("version_conflict", {
        _tag: "version_conflict",
        expectedVersion: command.expectedPauseVersion,
        actualVersion: pause.version,
      });
    }
    return;
  }
  const runId =
    command.type === "queued-message.promote-to-steer" ? command.queuedRunId : command.runId;
  if (command.type === "run.interrupt") {
    const run = runs.find((candidate) => candidate.id === runId);
    if (run === undefined)
      return yield* mainError("run_not_active", { _tag: "target_invalidated" });
    if (run.activeAttemptId !== command.expectedVersion) {
      const expected = attempts.find((attempt) => attempt.id === command.expectedVersion);
      const actual = attempts.find((attempt) => attempt.id === run.activeAttemptId);
      return yield* mainError("version_conflict", {
        _tag: "version_conflict",
        expectedVersion: asPositiveInt(expected?.attemptOrdinal ?? 1),
        actualVersion: asPositiveInt(actual?.attemptOrdinal ?? 1),
      });
    }
    return;
  }
  yield* requireQueuedRun(runs, runId, command.expectedRevision);
  if (command.type === "queued-message.promote-to-steer") {
    const target = runs.find((candidate) => candidate.id === command.targetRunId);
    if (target === undefined || !isActiveRun(target)) {
      return yield* mainError("invalid_steer_target", { _tag: "target_invalidated" });
    }
  }
});

const readNativeControlReceipt = Effect.fn("ExodusMainControl.readNativeReceipt")(function* (
  sql: SqlClient.SqlClient,
  command: NativeMainControl,
) {
  const [receipt] = yield* sql<{
    readonly aggregateKind: string;
    readonly aggregateId: string;
    readonly commandType: string;
    readonly status: string;
    readonly error: string | null;
    readonly proof: string | null;
  }>`
    SELECT aggregate_kind AS aggregateKind, aggregate_id AS aggregateId,
      command_type AS commandType, status, error, result_proof_json AS proof
    FROM orchestration_command_receipts WHERE command_id = ${command.commandId}
  `;
  if (receipt === undefined) return;
  if (
    receipt.aggregateKind !== "thread" ||
    receipt.aggregateId !== command.threadId ||
    receipt.commandType !== command.type ||
    (receipt.status !== "accepted" && receipt.status !== "rejected")
  ) {
    return yield* Effect.fail({ _tag: "internal_fault" } as const);
  }
  const proof = yield* decodeNullableCommandReceiptResultProof(receipt.proof).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  return { status: receipt.status, error: receipt.error, proof };
});

const decodeNullableCommandReceiptResultProof = Schema.decodeEffect(
  Schema.NullOr(CommandReceiptResultProofJson),
);
const decodeResumeQueuePayload = Schema.decodeUnknownEffect(MainResumeQueuePayload);
const decodeResumeQueueResult = Schema.decodeUnknownEffect(MainResumeQueueResult);
const decodeClearQueuePayload = Schema.decodeUnknownEffect(MainClearQueuePayload);
const decodeClearQueueResult = Schema.decodeUnknownEffect(MainClearQueueResult);
const decodeStopRunResult = Schema.decodeUnknownEffect(MainStopRunResult);
const decodeQueueMutationResult = Schema.decodeUnknownEffect(MainQueueMutationResult);

const executeReservedControl = Effect.fn("ExodusMainControl.executeReserved")(function* (
  sql: SqlClient.SqlClient,
  threads: ThreadManagement.ThreadManagementService["Service"],
  intent: Schema.Json,
) {
  const { command, target } = yield* decodeReservedMainControl(intent).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  if (
    (command.type !== "run.interrupt" &&
      command.type !== "queued-run.edit" &&
      command.type !== "queued-run.cancel" &&
      command.type !== "queue.resume" &&
      command.type !== "queue.clear" &&
      command.type !== "queued-message.promote-to-steer") ||
    command.threadId !== target.threadId
  ) {
    return yield* Effect.fail({ _tag: "internal_fault" } as const);
  }
  const write = (recorded: Effect.Success<ReturnType<typeof readNativeControlReceipt>>) => {
    if (command.type === "queue.resume" || command.type === "queue.clear") {
      const proof = recorded?.proof;
      if (
        proof?.target.kind !== "thread" ||
        proof.target.threadId !== target.threadId ||
        proof.commandType !== command.type ||
        proof.pauseVersion === null ||
        proof.pauseVersion !== (command.expectedPauseVersion ?? 0) + 1
      )
        return;
      const outcome = proof.outcome;
      if (command.type === "queue.resume" && outcome.kind === "resumed") {
        return Effect.succeed({
          value: {
            ...target,
            pauseVersion: proof.pauseVersion,
            resumedRunIds: outcome.resumedRunIds,
          },
          changes: [],
        });
      }
      if (command.type === "queue.clear" && outcome.kind === "cleared") {
        return Effect.succeed({
          value: {
            ...target,
            pauseVersion: proof.pauseVersion,
            cancelledRunIds: outcome.cancelledRunIds,
          },
          changes: [],
        });
      }
      return;
    }
    const result = command.type === "run.interrupt" ? { ...target, runId: command.runId } : target;
    return Effect.succeed({ value: result, changes: [] });
  };

  // The reserved command id belongs to this fingerprint and frozen target.
  // Its native receipt remains usable after event retention prunes the command events.
  const recorded = yield* readNativeControlReceipt(sql, command);
  if (recorded?.status === "accepted") return write(recorded);
  if (recorded?.status === "rejected") {
    return Effect.fail(mapOrchestratorFailureToMainError({ cause: recorded.error }).commandError);
  }

  const preflight = yield* Effect.result(
    Effect.gen(function* () {
      const current = yield* resolveControlTarget(
        target.botId,
        controlRunId(command),
        command.type === "run.interrupt",
      );
      if (current.bindingId !== target.bindingId || current.threadId !== target.threadId) {
        return yield* mainError("binding_invalidated", { _tag: "target_invalidated" });
      }
      yield* validateNativeTarget(threads, command);
    }),
  );
  if (Result.isFailure(preflight)) {
    if (!isMainCommandError(preflight.failure)) return yield* preflight.failure;
    return Effect.fail(preflight.failure.commandError);
  }
  const dispatched = yield* Effect.result(threads.dispatch(command));
  if (Result.isSuccess(dispatched)) return write(yield* readNativeControlReceipt(sql, command));

  const reconciled = yield* readNativeControlReceipt(sql, command);
  if (reconciled?.status === "accepted") return write(reconciled);
  if (reconciled?.status === "rejected") {
    return Effect.fail(mapOrchestratorFailureToMainError(dispatched.failure).commandError);
  }
  // Transport and persistence faults leave the durable reservation unresolved.
  return undefined;
});

type MainControlCommandTag =
  | typeof MainStopRunCommand
  | typeof MainEditQueuedItemCommand
  | typeof MainCancelQueuedItemCommand
  | typeof MainPromoteQueuedItemToSteerCommand
  | typeof MainResumeQueueCommand
  | typeof MainClearQueueCommand;

type MainQueueControlCommandTag =
  | typeof MainEditQueuedItemCommand
  | typeof MainCancelQueuedItemCommand
  | typeof MainPromoteQueuedItemToSteerCommand;

const runReservedMainControlImpl = Effect.fn("ExodusMainControl.runReserved")(function* (
  deps: MainControlDeps,
  envelope: CommandEnvelope<MainControlCommandTag>,
  botId: BotId,
  runId: RunId | undefined,
  stopping: boolean,
  makeCommand: (threadId: ThreadId, commandId: CommandId) => NativeMainControl,
  decodeResult: (
    value: unknown,
  ) => Effect.Effect<CommandResultFor<MainControlCommandTag>, Schema.SchemaError>,
) {
  const sql = yield* requireSql(deps.sql);
  const threads = yield* Effect.fromOption(deps.threadManagement).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const reserve = deps.admission.admitWithNativeControl;
  if (reserve === undefined) {
    return yield* mainError("configuration_unavailable", { _tag: "configuration_unavailable" });
  }
  const receipt = yield* reserve(
    envelope,
    Effect.gen(function* () {
      const target = yield* resolveControlTarget(botId, runId, stopping);
      const command = makeCommand(
        target.threadId,
        CommandId.make(`server:exodus:main-control:${uuidV4Unsafe()}`),
      );
      const intent = yield* encodeReservedMainControl({ command, target }).pipe(
        Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
      return {
        intent: intent as Schema.Json,
        nativeCommands: [{ commandId: command.commandId, messageId: null }],
      };
    }).pipe(Effect.mapError((error) => (isMainCommandError(error) ? error.commandError : error))),
    (intent) => executeReservedControl(sql, threads, intent),
  ).pipe(Effect.mapError((error) => mainError(reasonFromCommandError(error), error)));
  if (receipt.outcome.kind === "error") {
    return yield* mainError(reasonFromCommandError(receipt.outcome.error), receipt.outcome.error);
  }
  const result = yield* decodeResult(receipt.outcome.value).pipe(
    Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })),
  );
  return { receipt, result };
});

function runReservedMainControl<
  E extends CommandEnvelope<MainControlCommandTag>,
  T extends CommandResultFor<E["command"]>,
>(
  deps: MainControlDeps,
  envelope: E,
  botId: BotId,
  runId: RunId | undefined,
  stopping: boolean,
  makeCommand: (threadId: ThreadId, commandId: CommandId) => NativeMainControl,
  decodeResult: (value: unknown) => Effect.Effect<T, Schema.SchemaError>,
): Effect.Effect<
  { readonly receipt: CommandReceipt<E["command"]>; readonly result: T },
  MainCommandError
>;
function runReservedMainControl(
  deps: MainControlDeps,
  envelope: CommandEnvelope<MainControlCommandTag>,
  botId: BotId,
  runId: RunId | undefined,
  stopping: boolean,
  makeCommand: (threadId: ThreadId, commandId: CommandId) => NativeMainControl,
  decodeResult: (
    value: unknown,
  ) => Effect.Effect<CommandResultFor<MainControlCommandTag>, Schema.SchemaError>,
) {
  return runReservedMainControlImpl(
    deps,
    envelope,
    botId,
    runId,
    stopping,
    makeCommand,
    decodeResult,
  );
}

const stopMainRunWithDeps = Effect.fn("ExodusMainControl.stopMainRun")(function* (
  deps: MainControlDeps,
  envelope: CommandEnvelope<typeof MainStopRunCommand>,
) {
  const payload = yield* decodeStopPayload(envelope.payload).pipe(
    Effect.mapError(() => mainError("invalid_payload", { _tag: "target_invalidated" })),
  );
  return yield* runReservedMainControl(
    deps,
    envelope,
    payload.botId,
    payload.runId,
    true,
    (threadId, commandId) => ({
      type: "run.interrupt",
      threadId,
      commandId,
      runId: payload.runId,
      expectedVersion: payload.expectedVersion,
      ...(payload.reason === undefined ? {} : { reason: payload.reason }),
    }),
    decodeStopRunResult,
  );
});

const runQueueMutation = Effect.fn("ExodusMainControl.runQueueMutation")(function* <
  E extends CommandEnvelope<MainQueueControlCommandTag>,
  P extends { readonly botId: BotId } & (
    | { readonly runId: RunId }
    | { readonly queuedRunId: RunId }
  ),
>(
  deps: MainControlDeps,
  envelope: E,
  decode: (value: unknown) => Effect.Effect<P, Schema.SchemaError>,
  makeCommand: (payload: P, threadId: ThreadId, commandId: CommandId) => NativeMainControl,
): Effect.fn.Return<
  { readonly receipt: CommandReceipt<E["command"]>; readonly result: MainQueueMutationResult },
  MainCommandError
> {
  const payload = yield* decode(envelope.payload).pipe(
    Effect.mapError(() => mainError("invalid_payload", { _tag: "target_invalidated" })),
  );
  return yield* runReservedMainControl<E, MainQueueMutationResult>(
    deps,
    envelope,
    payload.botId,
    "runId" in payload ? payload.runId : payload.queuedRunId,
    false,
    (threadId, commandId) => makeCommand(payload, threadId, commandId),
    decodeQueueMutationResult,
  );
});

export function makeMainControlHandlers(deps: MainControlDeps) {
  return {
    stopMainRun: (envelope: CommandEnvelope<typeof MainStopRunCommand>) =>
      stopMainRunWithDeps(deps, envelope),
    resumeMainQueue: Effect.fn("ExodusMainControl.resumeQueue")(function* (
      envelope: CommandEnvelope<typeof MainResumeQueueCommand>,
    ) {
      const payload = yield* decodeResumeQueuePayload(envelope.payload).pipe(
        Effect.mapError(() => mainError("invalid_payload", { _tag: "target_invalidated" })),
      );
      return yield* runReservedMainControl(
        deps,
        envelope,
        payload.botId,
        undefined,
        false,
        (threadId, commandId) => ({
          type: "queue.resume",
          threadId,
          commandId,
          expectedPauseVersion: payload.expectedPauseVersion,
        }),
        decodeResumeQueueResult,
      );
    }),
    clearMainQueue: Effect.fn("ExodusMainControl.clearQueue")(function* (
      envelope: CommandEnvelope<typeof MainClearQueueCommand>,
    ) {
      const payload = yield* decodeClearQueuePayload(envelope.payload).pipe(
        Effect.mapError(() => mainError("invalid_payload", { _tag: "target_invalidated" })),
      );
      return yield* runReservedMainControl(
        deps,
        envelope,
        payload.botId,
        undefined,
        false,
        (threadId, commandId) => ({
          type: "queue.clear",
          threadId,
          commandId,
          expectedPauseVersion: payload.expectedPauseVersion,
        }),
        decodeClearQueueResult,
      );
    }),
    editMainQueuedItem: (envelope: CommandEnvelope<typeof MainEditQueuedItemCommand>) =>
      runQueueMutation(deps, envelope, decodeEditPayload, (payload, threadId, commandId) => ({
        type: "queued-run.edit",
        commandId,
        threadId,
        runId: payload.runId,
        expectedRevision: payload.expectedRevision,
        text: payload.text,
      })),
    cancelMainQueuedItem: (envelope: CommandEnvelope<typeof MainCancelQueuedItemCommand>) =>
      runQueueMutation(deps, envelope, decodeCancelPayload, (payload, threadId, commandId) => ({
        type: "queued-run.cancel",
        commandId,
        threadId,
        runId: payload.runId,
        expectedRevision: payload.expectedRevision,
      })),
    promoteMainQueuedItemToSteer: (
      envelope: CommandEnvelope<typeof MainPromoteQueuedItemToSteerCommand>,
    ) =>
      runQueueMutation(deps, envelope, decodePromotePayload, (payload, threadId, commandId) => ({
        type: "queued-message.promote-to-steer",
        commandId,
        threadId,
        queuedRunId: payload.queuedRunId,
        targetRunId: payload.targetRunId,
        expectedRevision: payload.expectedRevision,
      })),
  };
}
