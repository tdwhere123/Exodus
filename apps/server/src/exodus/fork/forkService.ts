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
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestratorV2 } from "../../orchestration-v2/commands/Orchestrator.ts";
import { StrictNativeForkRequested } from "../../orchestration-v2/commands/thread/contextTransferState.ts";
import { RuntimePolicyV2 } from "../../orchestration-v2/projects/RuntimePolicy.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/registry/ProviderRegistry.ts";
import { CommandAdmission } from "../admission/CommandAdmission.ts";
import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { readBotById } from "../bots/botStore.ts";
import { fingerprintRequest, readReceipt } from "../persistence/CommandReceipts.ts";
import { ExecutionSkillCatalog } from "../runtime/skillResolution.ts";
import { writeBringBackConclusionInTx } from "./forkBringBack.ts";
import {
  forkCommandHandlers,
  handleCreateNativeFork,
  handleCreateSummaryContinuation,
  handleForkSendMessage,
  handleUpdateForkModelOverride,
} from "./forkCommands.ts";
import {
  type ForkBindingRow,
  reconcileNativeForkStatusInTx,
  updateForkStatusInTx,
} from "./forkStore.ts";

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
const encodeCreateResult = Schema.encodeEffect(ForkCreateResult);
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

function toCommandError(error: ForkCommandError): CommandError {
  const { commandError } = error;
  if (
    typeof commandError === "object" &&
    commandError !== null &&
    "_tag" in commandError &&
    typeof commandError._tag === "string" &&
    (commandError._tag === "configuration_unavailable" ||
      commandError._tag === "target_invalidated" ||
      commandError._tag === "version_conflict" ||
      commandError._tag === "request_conflict" ||
      commandError._tag === "permission_denied" ||
      commandError._tag === "unknown_outcome" ||
      commandError._tag === "PersonaDocumentTooLargeError" ||
      commandError._tag === "PersonaIntegrityError" ||
      commandError._tag === "internal_fault")
  ) {
    return commandError as CommandError;
  }
  return error.reason === "native_fork_unavailable" || error.reason === "native_fork_failed"
    ? ({ _tag: "target_invalidated" } as const)
    : ({ _tag: "internal_fault" } as const);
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
  const authorization = Option.getOrUndefined(yield* Effect.serviceOption(SourceAuthorization));
  const providerRegistry = Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry));
  const providerInstances = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderInstanceRegistry),
  );
  const runtimePolicy = Option.getOrUndefined(yield* Effect.serviceOption(RuntimePolicyV2));
  const managedFolders = Option.getOrUndefined(yield* Effect.serviceOption(ManagedProjectFolders));
  const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
  const skillCatalog = Option.getOrUndefined(yield* Effect.serviceOption(ExecutionSkillCatalog));

  const provideRuntime = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    let next = effect;
    if (authorization !== undefined) {
      next = next.pipe(Effect.provideService(SourceAuthorization, authorization)) as Effect.Effect<
        A,
        E,
        R
      >;
    }
    if (providerRegistry !== undefined) {
      next = next.pipe(Effect.provideService(ProviderRegistry, providerRegistry)) as Effect.Effect<
        A,
        E,
        R
      >;
    }
    if (providerInstances !== undefined) {
      next = next.pipe(
        Effect.provideService(ProviderInstanceRegistry, providerInstances),
      ) as Effect.Effect<A, E, R>;
    }
    if (runtimePolicy !== undefined) {
      next = next.pipe(Effect.provideService(RuntimePolicyV2, runtimePolicy)) as Effect.Effect<
        A,
        E,
        R
      >;
    }
    if (managedFolders !== undefined) {
      next = next.pipe(
        Effect.provideService(ManagedProjectFolders, managedFolders),
      ) as Effect.Effect<A, E, R>;
    }
    if (fileSystem !== undefined) {
      next = next.pipe(Effect.provideService(FileSystem.FileSystem, fileSystem)) as Effect.Effect<
        A,
        E,
        R
      >;
    }
    if (path !== undefined) {
      next = next.pipe(Effect.provideService(Path.Path, path)) as Effect.Effect<A, E, R>;
    }
    if (skillCatalog !== undefined) {
      next = next.pipe(Effect.provideService(ExecutionSkillCatalog, skillCatalog)) as Effect.Effect<
        A,
        E,
        R
      >;
    }
    return next;
  };

  const reconcileForkStatus = Effect.fn("ExodusForkService.reconcileForkStatus")(
    function* (forkConversationId: ConversationId) {
      const now = DateTime.formatIso(yield* DateTime.now);
      return yield* sql.withTransaction(
        reconcileNativeForkStatusInTx(sql, forkConversationId, now),
      );
    },
    Effect.provideService(SqlClient.SqlClient, sql),
  );

  const getFork: ForkService["Service"]["getFork"] = Effect.fn("ExodusForkService.getFork")(
    function* (forkConversationId) {
      return yield* Effect.gen(function* () {
        const loaded = yield* reconcileForkStatus(forkConversationId);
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

  const checkExistingCreateNativeReceipt = Effect.fn("ExodusForkService.checkCreateNativeReceipt")(
    function* (envelope: CommandEnvelope) {
      const stored = yield* readReceipt(sql, envelope.requestId).pipe(
        Effect.mapError(
          (cause) => new ForkCommandError({ reason: "internal_fault", detail: String(cause) }),
        ),
      );
      if (stored === undefined) return undefined;
      const { requestDigest, payloadHash, ...receipt } = stored;
      const fingerprint = fingerprintRequest(envelope);
      if (requestDigest !== fingerprint.requestDigest || payloadHash !== fingerprint.payloadHash) {
        return yield* new ForkCommandError({
          reason: "request_conflict",
          commandError: { _tag: "request_conflict", requestId: envelope.requestId },
        });
      }
      if (receipt.outcome.kind === "error") {
        return { receipt, result: undefined as ForkCreateResult | undefined };
      }
      const decoded = yield* decodeCreateResult(receipt.outcome.value).pipe(
        Effect.mapError(
          (cause) => new ForkCommandError({ reason: "invalid_outcome", detail: String(cause) }),
        ),
      );
      if (decoded.kind !== "created") {
        return { receipt, result: decoded };
      }
      const live = yield* reconcileForkStatus(decoded.fork.forkConversationId).pipe(
        Effect.mapError(
          (cause) => new ForkCommandError({ reason: "internal_fault", detail: String(cause) }),
        ),
      );
      if (live === undefined) {
        return { receipt, result: decoded };
      }
      if (live.fork.status === "failed") {
        return yield* new ForkCommandError({
          reason: "native_fork_failed",
          commandError: { _tag: "target_invalidated" },
          ...(live.fork.failureReason === null ? {} : { detail: live.fork.failureReason }),
        });
      }
      const nextResult: ForkCreateResult = {
        ...decoded,
        fork: live.fork,
        binding: live.binding,
      };
      const encoded = yield* encodeCreateResult(nextResult).pipe(
        Effect.mapError(
          (cause) => new ForkCommandError({ reason: "internal_fault", detail: String(cause) }),
        ),
      );
      return {
        receipt: {
          ...receipt,
          outcome: { kind: "success" as const, value: encoded as CommandEnvelope["payload"] },
        },
        result: nextResult,
      };
    },
  );

  const admitAndActivateCreateNative = Effect.fn("ExodusForkService.admitCreateNative")(function* (
    envelope: CommandEnvelope,
  ) {
    const existing = yield* checkExistingCreateNativeReceipt(envelope);
    if (existing !== undefined) return existing;

    const receipt = yield* admission
      .admit(envelope, provideRuntime(handleCreateNativeFork(envelope)))
      .pipe(Effect.mapError(mapCommandError));
    if (receipt.outcome.kind === "error") {
      return { receipt, result: undefined as ForkCreateResult | undefined };
    }
    const decoded = yield* decodeReceiptOutcome(receipt, decodeCreateResult);
    if (decoded.result.kind !== "created" || orchestrator === undefined) {
      return decoded;
    }
    const { fork } = decoded.result;
    if (fork.status === "active") return decoded;
    if (fork.status === "failed") {
      return yield* new ForkCommandError({
        reason: "native_fork_failed",
        commandError: { _tag: "target_invalidated" },
        ...(fork.failureReason === null ? {} : { detail: fork.failureReason }),
      });
    }

    const dispatchResult = yield* Effect.result(
      orchestrator
        .dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`fork-native:${fork.forkConversationId}:${envelope.requestId}`),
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
      yield* Effect.logWarning("Exodus native fork activation failed", {
        forkConversationId: fork.forkConversationId,
        originThreadId: fork.originThreadId,
        originCutRunId: fork.originCutRunId,
        reasonText,
        cause: dispatchResult.failure,
      });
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
        commandError: { _tag: "target_invalidated" },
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
    const activeResult: ForkCreateResult = {
      ...decoded.result,
      fork: activated.fork,
    };
    const encodedActive = yield* encodeCreateResult(activeResult).pipe(
      Effect.mapError(
        (cause) => new ForkCommandError({ reason: "internal_fault", detail: String(cause) }),
      ),
    );
    return {
      receipt: {
        ...receipt,
        outcome: { kind: "success" as const, value: encodedActive as CommandEnvelope["payload"] },
      },
      result: activeResult,
    };
  });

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
    const outcome = yield* admitAndActivateCreateNative(envelope);
    if (outcome.result === undefined) {
      return yield* decodeReceiptOutcome(outcome.receipt, decodeCreateResult);
    }
    return { receipt: outcome.receipt, result: outcome.result };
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
      .admit(envelope, provideRuntime(handleCreateSummaryContinuation(envelope)))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeCreateResult);
  });

  const updateModelOverride: ForkService["Service"]["updateModelOverride"] = Effect.fn(
    "ExodusForkService.updateModelOverride",
  )(function* (input) {
    yield* reconcileForkStatus(input.forkConversationId).pipe(Effect.ignore);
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
      .admit(envelope, provideRuntime(handleUpdateForkModelOverride(envelope)))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeUpdateModelResult);
  });

  const sendMessage: ForkService["Service"]["sendMessage"] = Effect.fn(
    "ExodusForkService.sendMessage",
  )(function* (input) {
    yield* reconcileForkStatus(input.forkConversationId).pipe(Effect.ignore);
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
      .admit(envelope, provideRuntime(handleForkSendMessage(envelope)))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeSendResult);
  });

  const bringBackConclusion: ForkService["Service"]["bringBackConclusion"] = Effect.fn(
    "ExodusForkService.bringBackConclusion",
  )(function* (input) {
    yield* reconcileForkStatus(input.forkConversationId).pipe(Effect.ignore);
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
      .admit(envelope, provideRuntime(writeBringBackConclusionInTx(envelope)))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeBringBackResult);
  });

  const dispatch: ForkService["Service"]["dispatch"] = Effect.fn("ExodusForkService.dispatch")(
    function* (envelope) {
      if (envelope.command === ForkCreateNativeCommand) {
        return yield* admitAndActivateCreateNative(envelope).pipe(
          Effect.map(({ receipt }) => receipt),
          Effect.mapError(toCommandError),
        );
      }
      const handler = forkCommandHandlers.get(envelope.command);
      if (handler === undefined) {
        return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
      }
      if (
        typeof envelope.payload === "object" &&
        envelope.payload !== null &&
        "forkConversationId" in envelope.payload &&
        typeof envelope.payload.forkConversationId === "string"
      ) {
        yield* reconcileForkStatus(envelope.payload.forkConversationId as ConversationId).pipe(
          Effect.ignore,
        );
      }
      return yield* admission.admit(envelope, provideRuntime(handler(envelope)));
    },
  );

  return {
    getFork,
    dispatch,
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
    readonly dispatch: (envelope: CommandEnvelope) => Effect.Effect<CommandReceipt, CommandError>;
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
