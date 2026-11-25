import { CommandId, type ChatAttachment, type ProjectId, type RunId } from "@exodus/contracts";
import {
  type BindingId,
  type CommandEnvelope,
  type CommandError,
  type CommandReceipt,
  type CompactionId,
  type ConversationId,
  type EntityVersion,
  ForkBringBackConclusionCommand,
  ForkBringBackConclusionResult,
  ForkCreateNativeCommand,
  ForkCreateResult,
  ForkCreateSummaryContinuationCommand,
  type ForkProjection,
  ForkSendMessageCommand,
  ForkSendMessageResult,
  ForkUpdateModelOverrideCommand,
  ForkUpdateModelOverrideResult,
  type MainHeldQueueDisposition,
  type PiModelSelection,
  type RequestId,
  type SourceRevisionRef,
} from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestratorV2 } from "../../orchestration-v2/commands/Orchestrator.ts";
import { StrictNativeForkRequested } from "../../orchestration-v2/commands/thread/contextTransferState.ts";
import { CommandAdmission } from "../admission/CommandAdmission.ts";
import { readBotById } from "../bots/botStore.ts";
import { writeBringBackConclusionInTx } from "./forkBringBack.ts";
import {
  handleCreateNativeFork,
  handleCreateSummaryContinuation,
  handleForkSendMessage,
  handleUpdateForkModelOverride,
} from "./forkCommands.ts";
import { type ForkBindingRow, readForkAndBindingInTx, updateForkStatusInTx } from "./forkStore.ts";

export class ForkCommandError extends Schema.TaggedError<
  ForkCommandError,
  { readonly brand: unique symbol }
>()("ForkCommandError", {
  reason: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  commandError: Schema.optionalKey(Schema.Unknown),
}) {}

export interface ForkStateView {
  readonly fork: ForkProjection;
  readonly binding: ForkBindingRow;
  readonly effectiveModel: PiModelSelection | null;
}

const decodeCreateResult = Schema.decodeUnknownEffect(ForkCreateResult);
const decodeUpdateModelResult = Schema.decodeUnknownEffect(ForkUpdateModelOverrideResult);
const decodeSendResult = Schema.decodeUnknownEffect(ForkSendMessageResult);
const decodeBringBackResult = Schema.decodeUnknownEffect(ForkBringBackConclusionResult);

const makeRequestId = (explicit?: RequestId) => explicit ?? (`fork-${uuidV4Unsafe()}` as RequestId);

function mapCommandError(error: CommandError): ForkCommandError {
  return new ForkCommandError({
    reason: error._tag,
    commandError: error,
  });
}

function decodeReceiptOutcome<A>(
  receipt: CommandReceipt,
  decode: (value: unknown) => Effect.Effect<A, Schema.SchemaError>,
): Effect.Effect<{ readonly receipt: CommandReceipt; readonly result: A }, ForkCommandError> {
  if (receipt.outcome.kind === "error") {
    return Effect.fail(mapCommandError(receipt.outcome.error));
  }
  return decode(receipt.outcome.value).pipe(
    Effect.map((result) => ({ receipt, result })),
    Effect.mapError(
      (cause) => new ForkCommandError({ reason: "invalid_outcome", detail: String(cause) }),
    ),
  );
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* CommandAdmission;
  const orchestrator = Option.getOrUndefined(yield* Effect.serviceOption(OrchestratorV2));

  const getFork: ForkService["Service"]["getFork"] = Effect.fn("ExodusForkService.getFork")(
    function* (forkConversationId) {
      return yield* Effect.gen(function* () {
        const loaded = yield* readForkAndBindingInTx(sql, forkConversationId);
        if (loaded === undefined) return null;
        const bot = yield* readBotById(loaded.fork.botId);
        return {
          fork: loaded.fork,
          binding: loaded.binding,
          effectiveModel: loaded.fork.modelOverride ?? bot?.defaultModel ?? null,
        } satisfies ForkStateView;
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
    },
  );

  const createNative: ForkService["Service"]["createNative"] = Effect.fn(
    "ExodusForkService.createNative",
  )(function* (input) {
    const requestId = makeRequestId(input.requestId);
    const envelope: CommandEnvelope = {
      requestId,
      expectedVersion: null,
      command: ForkCreateNativeCommand,
      payload: {
        originConversationId: input.originConversationId,
        originBindingId: input.originBindingId,
        originCutRunId: input.originCutRunId,
        ...(input.targetProjectId === undefined ? {} : { targetProjectId: input.targetProjectId }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
      } as CommandEnvelope["payload"],
    };
    const receipt = yield* admission
      .admit(envelope, handleCreateNativeFork(envelope))
      .pipe(Effect.mapError(mapCommandError));
    const decoded = yield* decodeReceiptOutcome(receipt, decodeCreateResult);
    if (decoded.result.kind !== "created" || orchestrator === undefined) {
      return decoded;
    }
    const { fork } = decoded.result;
    if (fork.status === "active") return decoded;
    if (fork.status === "failed") {
      return yield* new ForkCommandError({
        reason: "native_fork_failed",
        ...(fork.failureReason === null ? {} : { detail: fork.failureReason }),
      });
    }

    const dispatchResult = yield* Effect.result(
      orchestrator
        .dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`fork-native:${fork.forkConversationId}:${requestId}`),
          sourceThreadId: fork.originThreadId,
          sourcePoint: { type: "run", runId: fork.originCutRunId! },
          targetThreadId: fork.threadId,
          title: fork.title,
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(Effect.provideService(StrictNativeForkRequested, true)),
    );

    const now = DateTime.formatIso(yield* DateTime.now);
    if (Result.isFailure(dispatchResult)) {
      const reasonText =
        dispatchResult.failure instanceof Error
          ? dispatchResult.failure.message
          : String(dispatchResult.failure);
      yield* sql
        .withTransaction(
          updateForkStatusInTx(sql, {
            forkConversationId: fork.forkConversationId,
            expectedVersion: fork.version,
            status: "failed",
            failureReason: reasonText,
            now,
          }),
        )
        .pipe(Effect.ignore);
      return yield* new ForkCommandError({
        reason: "native_fork_unavailable",
        detail: reasonText,
        commandError: dispatchResult.failure,
      });
    }

    const activated = yield* sql
      .withTransaction(
        updateForkStatusInTx(sql, {
          forkConversationId: fork.forkConversationId,
          expectedVersion: fork.version,
          status: "active",
          failureReason: null,
          now,
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) => new ForkCommandError({ reason: "internal_fault", detail: String(cause) }),
        ),
      );
    if (activated === undefined) {
      return decoded;
    }
    return {
      receipt,
      result: {
        ...decoded.result,
        fork: activated.fork,
      },
    };
  });

  const createSummaryContinuation: ForkService["Service"]["createSummaryContinuation"] = Effect.fn(
    "ExodusForkService.createSummaryContinuation",
  )(function* (input) {
    const envelope: CommandEnvelope = {
      requestId: makeRequestId(input.requestId),
      expectedVersion: null,
      command: ForkCreateSummaryContinuationCommand,
      payload: {
        originConversationId: input.originConversationId,
        originBindingId: input.originBindingId,
        targetProjectId: input.targetProjectId,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
        ...(input.explicitSources === undefined
          ? {}
          : { explicitSources: [...input.explicitSources] }),
        ...(input.confirmedCompactionId === undefined
          ? {}
          : { confirmedCompactionId: input.confirmedCompactionId }),
      } as CommandEnvelope["payload"],
    };
    const receipt = yield* admission
      .admit(envelope, handleCreateSummaryContinuation(envelope))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeCreateResult);
  });

  const updateModelOverride: ForkService["Service"]["updateModelOverride"] = Effect.fn(
    "ExodusForkService.updateModelOverride",
  )(function* (input) {
    const envelope: CommandEnvelope = {
      requestId: makeRequestId(input.requestId),
      expectedVersion: input.expectedVersion,
      command: ForkUpdateModelOverrideCommand,
      payload: {
        forkConversationId: input.forkConversationId,
        modelOverride: input.modelOverride,
        expectedVersion: input.expectedVersion,
      } as CommandEnvelope["payload"],
    };
    const receipt = yield* admission
      .admit(envelope, handleUpdateForkModelOverride(envelope))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeUpdateModelResult);
  });

  const sendMessage: ForkService["Service"]["sendMessage"] = Effect.fn(
    "ExodusForkService.sendMessage",
  )(function* (input) {
    const envelope: CommandEnvelope = {
      requestId: makeRequestId(input.requestId),
      expectedVersion: null,
      command: ForkSendMessageCommand,
      payload: {
        forkConversationId: input.forkConversationId,
        text: input.text,
        ...(input.attachments === undefined ? {} : { attachments: [...input.attachments] }),
        ...(input.explicitSources === undefined
          ? {}
          : { explicitSources: [...input.explicitSources] }),
        ...(input.heldQueueDisposition === undefined
          ? {}
          : { heldQueueDisposition: input.heldQueueDisposition }),
      } as CommandEnvelope["payload"],
    };
    const receipt = yield* admission
      .admit(envelope, handleForkSendMessage(envelope))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeSendResult);
  });

  const bringBackConclusion: ForkService["Service"]["bringBackConclusion"] = Effect.fn(
    "ExodusForkService.bringBackConclusion",
  )(function* (input) {
    const envelope: CommandEnvelope = {
      requestId: makeRequestId(input.requestId),
      expectedVersion: null,
      command: ForkBringBackConclusionCommand,
      payload: {
        forkConversationId: input.forkConversationId,
        citedSource: input.citedSource,
        ...(input.note === undefined ? {} : { note: input.note }),
      } as CommandEnvelope["payload"],
    };
    const receipt = yield* admission
      .admit(envelope, writeBringBackConclusionInTx(envelope))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeBringBackResult);
  });

  return {
    getFork,
    createNative,
    createSummaryContinuation,
    updateModelOverride,
    sendMessage,
    bringBackConclusion,
  };
});

export class ForkService extends Context.Service<
  ForkService,
  {
    readonly getFork: (
      forkConversationId: ConversationId,
    ) => Effect.Effect<ForkStateView | null, CommandError>;
    readonly createNative: (input: {
      readonly requestId?: RequestId;
      readonly originConversationId: ConversationId;
      readonly originBindingId: BindingId;
      readonly originCutRunId: RunId;
      readonly targetProjectId?: ProjectId | null;
      readonly title?: string;
      readonly modelOverride?: PiModelSelection | null;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: ForkCreateResult },
      ForkCommandError
    >;
    readonly createSummaryContinuation: (input: {
      readonly requestId?: RequestId;
      readonly originConversationId: ConversationId;
      readonly originBindingId: BindingId;
      readonly targetProjectId: ProjectId | null;
      readonly title?: string;
      readonly modelOverride?: PiModelSelection | null;
      readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
      readonly confirmedCompactionId?: CompactionId | null;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: ForkCreateResult },
      ForkCommandError
    >;
    readonly updateModelOverride: (input: {
      readonly requestId?: RequestId;
      readonly forkConversationId: ConversationId;
      readonly modelOverride: PiModelSelection | null;
      readonly expectedVersion: EntityVersion;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: ForkUpdateModelOverrideResult },
      ForkCommandError
    >;
    readonly sendMessage: (input: {
      readonly requestId?: RequestId;
      readonly forkConversationId: ConversationId;
      readonly text: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
      readonly heldQueueDisposition?: MainHeldQueueDisposition;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: ForkSendMessageResult },
      ForkCommandError
    >;
    readonly bringBackConclusion: (input: {
      readonly requestId?: RequestId;
      readonly forkConversationId: ConversationId;
      readonly citedSource: SourceRevisionRef;
      readonly note?: string;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: ForkBringBackConclusionResult },
      ForkCommandError
    >;
  }
>()("@exodus/server/exodus/fork/forkService") {}

export const layer = Layer.effect(ForkService, make);
