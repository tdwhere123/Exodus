// @effect-diagnostics-next-line nodeBuiltinImport:off -- Derive stable, path-safe native IDs from request IDs.
import * as NodeCrypto from "node:crypto";
import {
  CommandId,
  ThreadId,
  type ProjectId,
  type RunId,
  type BindingId,
  type ConversationId,
  type EntityVersion,
  type PiModelSelection,
  type RequestId,
} from "@exodus/contracts/protocol/identity";
import type { ChatAttachment, OrchestrationMessageContext } from "@exodus/contracts/content";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
  CommandResultFor,
} from "@exodus/contracts/protocol/command";
import {
  ForkBringBackConclusionCommand,
  ForkBringBackConclusionResult,
  ForkClearQueueCommand,
  ForkCreateNativeCommand,
  ForkCreateResult,
  ForkCreateSummaryContinuationCommand,
  ForkResumeQueueCommand,
  ForkSendMessageCommand,
  ForkSendMessageResult,
  ForkStopRunCommand,
  ForkUpdateModelOverrideCommand,
  ForkUpdateModelOverrideResult,
  type CompactionId,
  type ForkProjection,
  type MainHeldQueueDisposition,
} from "@exodus/contracts/conversation";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { OrchestratorV2 } from "../../execution/engine/commands/router/Orchestrator.ts";
import { StrictNativeForkRequested } from "../../execution/engine/commands/thread/contextTransferState.ts";
import { EventSinkV2 } from "../../execution/engine/commit/EventSink.ts";
import * as NativeReceipts from "../../execution/engine/journal/CommandReceiptStore.ts";
import * as TurnItemPositions from "../../execution/engine/journal/TurnItemPositionStore.ts";
import { RuntimePolicyV2 } from "../../execution/engine/projects/RuntimePolicy.ts";
import { ProjectStoreV2 } from "../../workspace/project/store/ProjectStore.ts";
import { ThreadManagementService } from "../../execution/engine/threads/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import {
  type AdmissionWrite,
  CommandAdmission,
  type PreconditionError,
} from "../../execution/binding/CommandAdmission.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import {
  fingerprintRequest,
  isCommandReceiptFor,
  readReceipt,
} from "../../protocol/command/CommandReceipts.ts";
import { ExecutionSkillCatalog } from "../../execution/binding/skillResolution.ts";
import { writeBringBackConclusionInTx } from "./forkBringBack.ts";
import {
  handleCreateSummaryContinuation,
  handleForkSendMessage,
  handleUpdateForkModelOverride,
  prepareNativeForkInTx,
  prepareSummaryScratch,
  writeNativeForkInTx,
} from "./forkCommands.ts";
import {
  decodeForkClearQueueResult,
  decodeForkResumeQueueResult,
  decodeForkStopRunResult,
  dispatchForkControl,
  type ForkControlTag,
} from "./forkControl.ts";
import type { ForkSendDependencies } from "./forkSendContext.ts";
import { type ForkBindingRow, readForkAndBindingInTx } from "./forkStore.ts";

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

const writeNativeForkUnavailableInTx = Effect.fn("ExodusForkService.writeNativeForkUnavailable")(
  function* (
    envelope: CommandEnvelope<typeof ForkCreateNativeCommand>,
    prepared: {
      readonly originBinding: { readonly threadId: ThreadId };
      readonly targetProjectId: ProjectId | null;
    },
    reason: string | null | undefined,
  ): Effect.fn.Return<
    AdmissionWrite<typeof ForkCreateNativeCommand>,
    PreconditionError | SqlError,
    SqlClient.SqlClient
  > {
    const live = yield* prepareNativeForkInTx(envelope);
    if (live.kind !== "ready") {
      return {
        value: live,
        changes: [] as const,
        effects: [] as const,
      };
    }
    if (
      live.originBinding.threadId !== prepared.originBinding.threadId ||
      live.targetProjectId !== prepared.targetProjectId
    ) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
    const trimmedReason = reason?.trim();
    const message =
      trimmedReason !== undefined && trimmedReason.length > 0
        ? trimmedReason
        : "Native fork is unavailable for this conversation cut point; use explicit summary continuation instead.";
    const value: ForkCreateResult = {
      kind: "native_fork_unavailable",
      originConversationId: live.payload.originConversationId,
      originBindingId: live.payload.originBindingId,
      originProjectId: live.originBinding.projectId,
      suggestedCommand: ForkCreateSummaryContinuationCommand,
      message,
    };
    return {
      value,
      changes: [] as const,
      effects: [] as const,
    };
  },
);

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
  const threads = Option.getOrUndefined(yield* Effect.serviceOption(ThreadManagementService));
  const controlDeps = { sql, admission, threads };
  const nativeReceipts = yield* NativeReceipts.CommandReceiptStoreV2;
  const nativeCreation = yield* Semaphore.make(1);
  const orchestrator = yield* OrchestratorV2;
  const authorization = yield* SourceAuthorization;
  const eventSink = yield* EventSinkV2;
  const positions = yield* TurnItemPositions.TurnItemPositionStoreV2;
  const deps = {
    providerRegistry: yield* ProviderRegistry,
    providerInstances: yield* ProviderInstanceRegistry,
    runtimePolicy: yield* RuntimePolicyV2,
    projects: yield* ProjectStoreV2,
    managedFolders: Option.getOrUndefined(yield* Effect.serviceOption(ManagedProjectFolders)),
    fileSystem: yield* FileSystem.FileSystem,
    skillCatalog: yield* ExecutionSkillCatalog,
  } satisfies ForkSendDependencies;

  const getFork: ForkService["Service"]["getFork"] = Effect.fn("ExodusForkService.getFork")(
    function* (forkConversationId) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const loaded = yield* readForkAndBindingInTx(sql, forkConversationId);
            if (loaded === undefined) return null;
            const bot = yield* readBotById(loaded.fork.botId);
            return {
              fork: loaded.fork,
              binding: loaded.binding,
              effectiveModel: loaded.fork.modelOverride ?? bot?.defaultModel ?? null,
            } satisfies ForkStateView;
          }),
        )
        .pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
        );
    },
  );

  const checkExistingCreateNativeReceipt = Effect.fn("ExodusForkService.checkCreateNativeReceipt")(
    function* (envelope: CommandEnvelope<typeof ForkCreateNativeCommand>) {
      const stored = yield* readReceipt(sql, envelope.requestId).pipe(
        Effect.mapError(
          (cause) => new ForkCommandError({ reason: "internal_fault", detail: String(cause) }),
        ),
      );
      if (stored === undefined) return undefined;
      const fingerprint = fingerprintRequest(envelope);
      if (
        stored.requestDigest !== fingerprint.requestDigest ||
        stored.payloadHash !== fingerprint.payloadHash ||
        !isCommandReceiptFor(stored.receipt, ForkCreateNativeCommand)
      ) {
        return yield* new ForkCommandError({
          reason: "request_conflict",
          commandError: { _tag: "request_conflict", requestId: envelope.requestId },
        });
      }
      const receipt = stored.receipt;
      if (receipt.outcome.kind === "error") {
        return receipt;
      }
      const decoded = yield* decodeCreateResult(receipt.outcome.value).pipe(
        Effect.mapError(
          (cause) => new ForkCommandError({ reason: "invalid_outcome", detail: String(cause) }),
        ),
      );
      if (decoded.kind !== "created") {
        return receipt;
      }
      const live = yield* sql
        .withTransaction(readForkAndBindingInTx(sql, decoded.fork.forkConversationId))
        .pipe(
          Effect.mapError(
            (cause) => new ForkCommandError({ reason: "internal_fault", detail: String(cause) }),
          ),
        );
      if (live === undefined) {
        return receipt;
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
      return {
        ...receipt,
        outcome: { kind: "success" as const, value: nextResult },
      } satisfies CommandReceipt<typeof ForkCreateNativeCommand>;
    },
  );

  const admitCreateNative = Effect.fn("ExodusForkService.admitCreateNative")(function* (
    envelope: CommandEnvelope<typeof ForkCreateNativeCommand>,
  ) {
    return yield* nativeCreation.withPermit(
      Effect.gen(function* () {
        const existing = yield* checkExistingCreateNativeReceipt(envelope);
        if (existing !== undefined) return existing;

        // The native command owns the durable planning result. Its target ID also pins the
        // request fingerprint across a restart between the native and Exodus commits.
        const { requestId } = envelope;
        const { requestDigest } = fingerprintRequest(envelope);
        const requestKey = NodeCrypto.createHash("sha256").update(requestId).digest("hex");
        const commandId = CommandId.make(`exodus-fork-${requestKey}`);
        const threadId = ThreadId.make(`exodus-fork-${requestKey}-${requestDigest}`);
        const readPlanReceipt = nativeReceipts.getByCommandId(commandId).pipe(
          Effect.mapError(
            (cause) =>
              new ForkCommandError({
                reason: "internal_fault",
                detail: String(cause),
              }),
          ),
          Effect.map(Option.getOrUndefined),
        );
        const requestConflict = () =>
          new ForkCommandError({
            reason: "request_conflict",
            commandError: { _tag: "request_conflict", requestId },
          });
        const targetInvalidated = { _tag: "target_invalidated" } as const;
        const admit = (
          write: Effect.Effect<
            AdmissionWrite<typeof ForkCreateNativeCommand>,
            PreconditionError | SqlError,
            SqlClient.SqlClient
          >,
        ) => admission.admit(envelope, write).pipe(Effect.mapError(mapCommandError));

        const priorPlan = yield* readPlanReceipt;
        if (
          priorPlan !== undefined &&
          (priorPlan.threadId !== threadId || priorPlan.commandType !== "thread.fork")
        ) {
          return yield* requestConflict();
        }

        const prepared = yield* sql.withTransaction(prepareNativeForkInTx(envelope)).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.catchTags({
            SqlError: (cause) =>
              Effect.fail(
                new ForkCommandError({ reason: "internal_fault", detail: String(cause) }),
              ),
            target_invalidated: () => Effect.undefined,
          }),
        );
        if (prepared === undefined) return yield* admit(Effect.fail(targetInvalidated));

        if (prepared.kind === "ready" && priorPlan?.status === "rejected") {
          return yield* admit(writeNativeForkUnavailableInTx(envelope, prepared, priorPlan.error));
        }

        if (prepared.kind === "ready" && priorPlan === undefined) {
          const planned = yield* Effect.result(
            orchestrator
              .dispatch({
                type: "thread.fork",
                commandId,
                sourceThreadId: prepared.originBinding.threadId,
                sourcePoint: { type: "run", runId: prepared.payload.originCutRunId },
                targetThreadId: threadId,
                title: prepared.title,
                createdBy: "user",
                creationSource: "web",
              })
              .pipe(Effect.provideService(StrictNativeForkRequested, true)),
          );
          if (Result.isFailure(planned)) {
            const settledPlan = yield* readPlanReceipt;
            if (
              settledPlan !== undefined &&
              (settledPlan.threadId !== threadId || settledPlan.commandType !== "thread.fork")
            ) {
              return yield* requestConflict();
            }
            if (settledPlan?.status === "rejected") {
              return yield* admit(
                writeNativeForkUnavailableInTx(
                  envelope,
                  prepared,
                  settledPlan.error ?? planned.failure.message,
                ),
              );
            }
            if (settledPlan === undefined) {
              return yield* new ForkCommandError({
                reason: "unknown_outcome",
                detail: planned.failure.message,
                commandError: { _tag: "unknown_outcome", requestId },
              });
            }
          }
        }
        return yield* admit(writeNativeForkInTx(envelope, prepared, threadId));
      }),
    );
  });

  const createNative: ForkService["Service"]["createNative"] = Effect.fn(
    "ExodusForkService.createNative",
  )(function* (input) {
    const requestId = makeRequestId(input.requestId);
    const envelope: CommandEnvelope<typeof ForkCreateNativeCommand> = {
      requestId,
      command: ForkCreateNativeCommand,
      payload: {
        originConversationId: input.originConversationId,
        originBindingId: input.originBindingId,
        originCutRunId: input.originCutRunId,
        ...(input.targetProjectId === undefined ? {} : { targetProjectId: input.targetProjectId }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
      },
    };
    const receipt = yield* admitCreateNative(envelope);
    return yield* decodeReceiptOutcome(receipt, decodeCreateResult);
  });

  const admitSummaryContinuation = Effect.fn("ExodusForkService.admitSummaryContinuation")(
    function* (envelope: CommandEnvelope<typeof ForkCreateSummaryContinuationCommand>) {
      const existing = yield* readReceipt(sql, envelope.requestId).pipe(
        Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
      const internalFault = { _tag: "internal_fault" } as const;
      if (existing !== undefined)
        return yield* admission.admit(envelope, Effect.fail(internalFault));

      return yield* Effect.acquireUseRelease(
        prepareSummaryScratch(envelope, deps.managedFolders).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.result,
        ),
        (prepared) =>
          admission.admit(
            envelope,
            Result.isFailure(prepared)
              ? Effect.fail(prepared.failure)
              : handleCreateSummaryContinuation(envelope, authorization, prepared.success),
          ),
        (prepared) =>
          Effect.gen(function* () {
            if (Result.isFailure(prepared) || prepared.success === undefined) return;
            const { cwd, threadId } = prepared.success;
            const [binding] = yield* sql`
              SELECT 1 FROM exodus_execution_bindings WHERE thread_id = ${threadId} AND cwd = ${cwd}
            `;
            if (binding === undefined) yield* deps.fileSystem.remove(cwd, { recursive: true });
          }).pipe(
            Effect.catchCause((cause) => Effect.logError("Fork scratch cleanup failed", cause)),
          ),
      );
    },
  );

  const createSummaryContinuation: ForkService["Service"]["createSummaryContinuation"] = Effect.fn(
    "ExodusForkService.createSummaryContinuation",
  )(function* (input) {
    const envelope: CommandEnvelope<typeof ForkCreateSummaryContinuationCommand> = {
      requestId: makeRequestId(input.requestId),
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
      },
    };
    const receipt = yield* admitSummaryContinuation(envelope).pipe(
      Effect.mapError(mapCommandError),
    );
    return yield* decodeReceiptOutcome(receipt, decodeCreateResult);
  });

  const updateModelOverride: ForkService["Service"]["updateModelOverride"] = Effect.fn(
    "ExodusForkService.updateModelOverride",
  )(function* (input) {
    const envelope: CommandEnvelope<typeof ForkUpdateModelOverrideCommand> = {
      requestId: makeRequestId(input.requestId),
      command: ForkUpdateModelOverrideCommand,
      payload: {
        forkConversationId: input.forkConversationId,
        modelOverride: input.modelOverride,
        expectedVersion: input.expectedVersion,
      },
    };
    const receipt = yield* admission
      .admit(envelope, handleUpdateForkModelOverride(envelope))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeUpdateModelResult);
  });

  const sendMessage: ForkService["Service"]["sendMessage"] = Effect.fn(
    "ExodusForkService.sendMessage",
  )(function* (input) {
    const envelope: CommandEnvelope<typeof ForkSendMessageCommand> = {
      requestId: makeRequestId(input.requestId),
      command: ForkSendMessageCommand,
      payload: {
        forkConversationId: input.forkConversationId,
        text: input.text,
        ...(input.attachments === undefined ? {} : { attachments: [...input.attachments] }),
        ...(input.composerContext === undefined ? {} : { composerContext: input.composerContext }),
        ...(input.explicitSources === undefined
          ? {}
          : { explicitSources: [...input.explicitSources] }),
        ...(input.heldQueueDisposition === undefined
          ? {}
          : { heldQueueDisposition: input.heldQueueDisposition }),
      },
    };
    const receipt = yield* admission
      .admit(envelope, handleForkSendMessage(envelope, deps))
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeSendResult);
  });

  const bringBackConclusion: ForkService["Service"]["bringBackConclusion"] = Effect.fn(
    "ExodusForkService.bringBackConclusion",
  )(function* (input) {
    const envelope: CommandEnvelope<typeof ForkBringBackConclusionCommand> = {
      requestId: makeRequestId(input.requestId),
      command: ForkBringBackConclusionCommand,
      payload: {
        forkConversationId: input.forkConversationId,
        citedSource: input.citedSource,
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    };
    const receipt = yield* admission
      .admit(envelope, writeBringBackConclusionInTx(envelope, authorization, positions), eventSink)
      .pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeBringBackResult);
  });

  const dispatchImpl = Effect.fn("ExodusForkService.dispatch")(function* (
    envelope: CommandEnvelope<ForkCommandTag>,
  ): Effect.fn.Return<CommandReceipt<ForkCommandTag>, CommandError> {
    switch (envelope.command) {
      case ForkCreateNativeCommand:
        return yield* admitCreateNative(envelope).pipe(Effect.mapError(toCommandError));
      case ForkCreateSummaryContinuationCommand:
        return yield* admitSummaryContinuation(envelope);
      case ForkUpdateModelOverrideCommand:
        return yield* admission.admit(envelope, handleUpdateForkModelOverride(envelope));
      case ForkSendMessageCommand:
        return yield* admission.admit(envelope, handleForkSendMessage(envelope, deps));
      case ForkBringBackConclusionCommand:
        return yield* admission.admit(
          envelope,
          writeBringBackConclusionInTx(envelope, authorization, positions),
          eventSink,
        );
      case ForkStopRunCommand:
      case ForkResumeQueueCommand:
      case ForkClearQueueCommand:
        return yield* dispatchForkControl(controlDeps, envelope);
    }
  });

  function dispatch<K extends ForkCommandTag>(
    envelope: CommandEnvelope<K>,
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatch(envelope: CommandEnvelope<ForkCommandTag>) {
    return dispatchImpl(envelope);
  }

  const stopRun: ForkControlMethod<typeof ForkStopRunCommand> = Effect.fn(
    "ExodusForkService.stopRun",
  )(function* ({ requestId, ...payload }) {
    const receipt = yield* dispatch<typeof ForkStopRunCommand>({
      requestId: makeRequestId(requestId),
      command: ForkStopRunCommand,
      payload,
    }).pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeForkStopRunResult);
  });

  const resumeQueue: ForkControlMethod<typeof ForkResumeQueueCommand> = Effect.fn(
    "ExodusForkService.resumeQueue",
  )(function* ({ requestId, ...payload }) {
    const receipt = yield* dispatch<typeof ForkResumeQueueCommand>({
      requestId: makeRequestId(requestId),
      command: ForkResumeQueueCommand,
      payload,
    }).pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeForkResumeQueueResult);
  });

  const clearQueue: ForkControlMethod<typeof ForkClearQueueCommand> = Effect.fn(
    "ExodusForkService.clearQueue",
  )(function* ({ requestId, ...payload }) {
    const receipt = yield* dispatch<typeof ForkClearQueueCommand>({
      requestId: makeRequestId(requestId),
      command: ForkClearQueueCommand,
      payload,
    }).pipe(Effect.mapError(mapCommandError));
    return yield* decodeReceiptOutcome(receipt, decodeForkClearQueueResult);
  });

  return {
    getFork,
    dispatch,
    createNative,
    createSummaryContinuation,
    updateModelOverride,
    sendMessage,
    bringBackConclusion,
    stopRun,
    resumeQueue,
    clearQueue,
  };
});

export type ForkCommandTag =
  | typeof ForkCreateNativeCommand
  | typeof ForkCreateSummaryContinuationCommand
  | typeof ForkUpdateModelOverrideCommand
  | typeof ForkSendMessageCommand
  | typeof ForkBringBackConclusionCommand
  | ForkControlTag;

type ForkControlMethod<K extends ForkControlTag> = (
  input: CommandEnvelope<K>["payload"] & { readonly requestId?: RequestId },
) => Effect.Effect<
  { readonly receipt: CommandReceipt; readonly result: CommandResultFor<K> },
  ForkCommandError
>;

export class ForkService extends Context.Service<
  ForkService,
  {
    readonly getFork: (
      forkConversationId: ConversationId,
    ) => Effect.Effect<ForkStateView | null, CommandError>;
    readonly dispatch: <K extends ForkCommandTag>(
      envelope: CommandEnvelope<K>,
    ) => Effect.Effect<CommandReceipt<K>, CommandError>;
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
      readonly composerContext?: OrchestrationMessageContext;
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
    readonly stopRun: ForkControlMethod<typeof ForkStopRunCommand>;
    readonly resumeQueue: ForkControlMethod<typeof ForkResumeQueueCommand>;
    readonly clearQueue: ForkControlMethod<typeof ForkClearQueueCommand>;
  }
>()("@exodus/server/conversation/fork/forkService") {}

export const layer = Layer.effect(ForkService, make).pipe(
  Layer.provide(Layer.merge(NativeReceipts.layer, TurnItemPositions.layer)),
);
