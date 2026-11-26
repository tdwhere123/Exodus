import { PositiveInt, ThreadId } from "@exodus/contracts";
import {
  BindingId,
  type Bot,
  type CommandEnvelope,
  type CommandError,
  ConversationId,
  type DomainProjectionChange,
  ForkCreateNativePayload,
  ForkCreateResult,
  ForkCreateSummaryContinuationCommand,
  ForkCreateSummaryContinuationPayload,
  ForkSendMessagePayload,
  ForkSendMessageResult,
  ForkUpdateModelOverridePayload,
  ForkUpdateModelOverrideResult,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { isSqlError } from "effect/sql/SqlError";

import type { CommandAdmission } from "../admission/CommandAdmission.ts";
import { requireExpectedVersion } from "../admission/CommandPreconditions.ts";
import type { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import type { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { readBotById } from "../bots/botStore.ts";
import { persistHandoffIntentInTx } from "../handoff/handoffEvidence.ts";
import { hasActiveProjectGrantInTx } from "../main/mainStore.ts";
import { readSegmentProjectInTx } from "../segments/segmentStore.ts";
import { publishMainUserMessage } from "../sources/mainMessageSources.ts";
import { selectForkSummaryContinuationInTx } from "./forkHandoff.ts";
import {
  buildForkSendDispatch,
  type ForkSendDependencies,
  resolveForkSendContext,
  allocateForkScratch,
} from "./forkSendContext.ts";
import {
  type ForkBindingRow,
  hasPendingNativeForkPlanInTx,
  insertForkConversationAndBindingInTx,
  insertForkRowAndBuildChangesInTx,
  readFailedNativeForkTransferInTx,
  readForkAndBindingInTx,
  readOriginBindingInTx,
  readOriginConversationMetaInTx,
  resolveOriginAnchorCoordinateInTx,
  updateForkModelOverrideInTx,
} from "./forkStore.ts";

export type ForkCommandWrite = Parameters<CommandAdmission["Service"]["admit"]>[1];
type PreconditionFailure = Extract<
  CommandError,
  {
    readonly _tag:
      | "configuration_unavailable"
      | "target_invalidated"
      | "version_conflict"
      | "permission_denied"
      | "PersonaIntegrityError"
      | "PersonaDocumentTooLargeError"
      | "internal_fault";
  }
>;

const decodeCreateNative = Schema.decodeUnknownEffect(ForkCreateNativePayload);
const decodeCreateSummary = Schema.decodeUnknownEffect(ForkCreateSummaryContinuationPayload);
const decodeUpdateModel = Schema.decodeUnknownEffect(ForkUpdateModelOverridePayload);
const decodeSend = Schema.decodeUnknownEffect(ForkSendMessagePayload);
const encodeCreateResult = Schema.encodeEffect(ForkCreateResult);
const encodeUpdateModelResult = Schema.encodeEffect(ForkUpdateModelOverrideResult);
const encodeSendResult = Schema.encodeEffect(ForkSendMessageResult);

const targetInvalidated: PreconditionFailure = { _tag: "target_invalidated" };
const unavailable: PreconditionFailure = { _tag: "configuration_unavailable" };
const internalFault: PreconditionFailure = { _tag: "internal_fault" };

const isPrecondition = (err: unknown): err is PreconditionFailure =>
  typeof err === "object" &&
  err !== null &&
  "_tag" in err &&
  (err._tag === "configuration_unavailable" ||
    err._tag === "target_invalidated" ||
    err._tag === "version_conflict" ||
    err._tag === "permission_denied" ||
    err._tag === "PersonaIntegrityError" ||
    err._tag === "PersonaDocumentTooLargeError" ||
    err._tag === "internal_fault");

const mapWriteErrors = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  effect.pipe(
    Effect.tapError((error) =>
      isPrecondition(error)
        ? Effect.void
        : Effect.logError("Exodus fork command write failed", error),
    ),
    Effect.mapError((error) =>
      isPrecondition(error) || isSqlError(error) ? error : internalFault,
    ),
  );

function toOutcome<A>(
  value: A,
  encode: (input: A) => Effect.Effect<unknown, Schema.SchemaError>,
  changes: ReadonlyArray<DomainProjectionChange> = [],
) {
  return encode(value).pipe(
    Effect.mapError(() => internalFault),
    Effect.map((encoded) => ({
      value: encoded as CommandEnvelope["payload"],
      changes,
      effects: [],
    })),
  );
}

const validateOriginAdmission = Effect.fn("ExodusForkCommands.validateOriginAdmission")(function* (
  sql: SqlClient.SqlClient,
  originConversationId: ConversationId,
  originBindingId: BindingId,
) {
  const originMeta = yield* readOriginConversationMetaInTx(sql, originConversationId);
  if (originMeta === undefined) return yield* Effect.fail(targetInvalidated);
  if (originMeta.kind === "room") {
    return { kind: "room" as const, conversationId: originMeta.conversationId };
  }
  if (originMeta.botId === null) return yield* Effect.fail(targetInvalidated);
  const bot = yield* readBotById(originMeta.botId);
  if (bot === undefined || bot.lifecycle !== "active" || bot.deletionBarrierAt !== null) {
    return yield* Effect.fail(targetInvalidated);
  }
  const originBinding = yield* readOriginBindingInTx(sql, originConversationId, originBindingId);
  return originBinding === undefined || originBinding.status !== "valid"
    ? yield* Effect.fail(targetInvalidated)
    : { kind: "ok" as const, bot, originBinding };
});

export const prepareNativeForkInTx = Effect.fn("ExodusForkCommands.prepareNativeFork")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodeCreateNative(envelope.payload).pipe(
    Effect.mapError(() => targetInvalidated),
  );
  const sql = yield* SqlClient.SqlClient;
  const originCheck = yield* validateOriginAdmission(
    sql,
    payload.originConversationId,
    payload.originBindingId,
  );
  if (originCheck.kind === "room") {
    return {
      kind: "room_fork_not_supported",
      conversationId: originCheck.conversationId,
      message: "Room conversations do not support forked timelines.",
    } as const satisfies ForkCreateResult;
  }
  const { bot, originBinding } = originCheck;
  const targetProjectId =
    payload.targetProjectId === undefined ? originBinding.projectId : payload.targetProjectId;
  if (targetProjectId !== originBinding.projectId) {
    return {
      kind: "cross_project_requires_summary_continuation",
      originConversationId: payload.originConversationId,
      originBindingId: payload.originBindingId,
      originProjectId: originBinding.projectId,
      targetProjectId,
      suggestedCommand: ForkCreateSummaryContinuationCommand,
      message:
        "Cross-project native fork is not supported; use explicit summary continuation instead.",
    } as const satisfies ForkCreateResult;
  }
  if (targetProjectId !== null && !(yield* hasActiveProjectGrantInTx(bot.botId, targetProjectId))) {
    return {
      kind: "project_grant_required",
      botId: bot.botId,
      projectId: targetProjectId,
      message: `Bot ${bot.botId} lacks an active grant for project ${targetProjectId}.`,
    } as const satisfies ForkCreateResult;
  }
  const [cutRun] = yield* sql<{ readonly status: string }>`
        SELECT r.status FROM orchestration_v2_projection_runs AS r
        JOIN orchestration_v2_projection_threads AS t ON t.thread_id = r.thread_id
        WHERE r.run_id = ${payload.originCutRunId} AND r.thread_id = ${originBinding.threadId}
          AND t.deleted_at IS NULL
          AND (${targetProjectId} IS NULL OR t.project_id = ${targetProjectId})
        LIMIT 1
      `;
  if (cutRun === undefined || cutRun.status !== "completed") {
    return yield* Effect.fail(targetInvalidated);
  }
  return {
    kind: "ready",
    payload,
    bot,
    originBinding,
    targetProjectId,
    title: payload.title ?? `Fork of ${bot.name}`,
  } as const;
});

type NativeForkPreparation = Effect.Success<ReturnType<typeof prepareNativeForkInTx>>;

export const writeNativeForkInTx = (
  envelope: CommandEnvelope,
  prepared: NativeForkPreparation,
  forkThreadId: ThreadId,
): ForkCommandWrite =>
  mapWriteErrors(
    Effect.gen(function* () {
      if (prepared.kind !== "ready") return yield* toOutcome(prepared, encodeCreateResult);
      const live = yield* prepareNativeForkInTx(envelope);
      if (live.kind !== "ready") return yield* toOutcome(live, encodeCreateResult);
      const { payload, bot, originBinding, targetProjectId } = live;
      if (
        originBinding.threadId !== prepared.originBinding.threadId ||
        targetProjectId !== prepared.targetProjectId
      ) {
        return yield* Effect.fail(targetInvalidated);
      }
      const sql = yield* SqlClient.SqlClient;
      if (
        !(yield* hasPendingNativeForkPlanInTx(sql, {
          originThreadId: originBinding.threadId,
          originCutRunId: payload.originCutRunId,
          forkThreadId,
        }))
      )
        return yield* Effect.fail(targetInvalidated);
      const now = DateTime.formatIso(yield* DateTime.now);
      const forkConversationId = ConversationId.make(`fork-${uuidV4Unsafe()}`);
      const forkBindingId = BindingId.make(`bot-fork-${uuidV4Unsafe()}`);
      const coordinate = yield* resolveOriginAnchorCoordinateInTx(
        sql,
        payload.originConversationId,
        payload.originBindingId,
        payload.originCutRunId,
      );
      yield* insertForkConversationAndBindingInTx(sql, {
        forkConversationId,
        botId: bot.botId,
        bindingId: forkBindingId,
        projectId: targetProjectId,
        cwd: originBinding.cwd,
        threadId: forkThreadId,
        now,
      });
      const inserted = yield* insertForkRowAndBuildChangesInTx(sql, {
        forkConversationId,
        botId: bot.botId,
        originConversationId: payload.originConversationId,
        originBindingId: payload.originBindingId,
        originThreadId: originBinding.threadId,
        originCutRunId: payload.originCutRunId,
        originTurnItemId: coordinate.turnItemId,
        originDisplayOrder: coordinate.displayOrder,
        mode: "native_fork",
        projectId: targetProjectId,
        bindingId: forkBindingId,
        cwd: originBinding.cwd,
        threadId: forkThreadId,
        modelOverride: payload.modelOverride ?? null,
        handoffId: null,
        title: prepared.title,
        status: "pending_native_fork",
        failureReason: null,
        now,
      });
      return yield* toOutcome(
        {
          kind: "created",
          fork: inserted.fork,
          binding: inserted.binding,
          handoffId: null,
          droppedMixedSummary: false,
          summaryDroppedReason: null,
        },
        encodeCreateResult,
        inserted.changes,
      );
    }),
  );

const commitSummaryContinuationInTx = Effect.fn("ExodusForkCommands.commitSummaryContinuation")(
  function* (input: {
    readonly sql: SqlClient.SqlClient;
    readonly bot: Bot;
    readonly originBinding: ForkBindingRow;
    readonly payload: ForkCreateSummaryContinuationPayload;
    readonly authorization: SourceAuthorization["Service"];
    readonly forkThreadId: ThreadId;
    readonly cwd: string;
  }) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const forkConversationId = ConversationId.make(`fork-${uuidV4Unsafe()}`);
    const forkBindingId = BindingId.make(`bot-fork-${uuidV4Unsafe()}`);
    const { forkThreadId, cwd } = input;
    const coordinate = yield* resolveOriginAnchorCoordinateInTx(
      input.sql,
      input.payload.originConversationId,
      input.payload.originBindingId,
      null,
    );
    yield* insertForkConversationAndBindingInTx(input.sql, {
      forkConversationId,
      botId: input.bot.botId,
      bindingId: forkBindingId,
      projectId: input.payload.targetProjectId,
      cwd,
      threadId: forkThreadId,
      now,
    });
    const selection = yield* selectForkSummaryContinuationInTx({
      sql: input.sql,
      targetCaller: {
        bindingId: forkBindingId,
        conversationId: forkConversationId,
        botId: input.bot.botId,
        kind: "bot_fork",
        generation: PositiveInt.make(1),
        projectId: input.payload.targetProjectId,
        threadId: forkThreadId,
      },
      origin: input.originBinding,
      authorization: input.authorization,
      confirmedCompactionId: input.payload.confirmedCompactionId,
      explicitSources: input.payload.explicitSources,
    });
    const handoffId = yield* persistHandoffIntentInTx({
      conversationId: forkConversationId,
      sourceBindingId: selection.compaction?.bindingId ?? input.originBinding.bindingId,
      targetBindingId: forkBindingId,
      reason: "fork_summary_continuation",
      selection,
      now,
    });
    const inserted = yield* insertForkRowAndBuildChangesInTx(input.sql, {
      forkConversationId,
      botId: input.bot.botId,
      originConversationId: input.payload.originConversationId,
      originBindingId: input.payload.originBindingId,
      originThreadId: input.originBinding.threadId,
      originCutRunId: null,
      originTurnItemId: coordinate.turnItemId,
      originDisplayOrder: coordinate.displayOrder,
      mode: "summary_continuation",
      projectId: input.payload.targetProjectId,
      bindingId: forkBindingId,
      cwd,
      threadId: forkThreadId,
      modelOverride: input.payload.modelOverride ?? null,
      handoffId,
      title: input.payload.title ?? `Continuation of ${input.bot.name}`,
      status: "active",
      failureReason: null,
      now,
    });
    return {
      result: {
        kind: "created" as const,
        fork: inserted.fork,
        binding: inserted.binding,
        handoffId,
        droppedMixedSummary: selection.summaryDroppedReason !== null,
        summaryDroppedReason: selection.summaryDroppedReason,
      },
      changes: inserted.changes,
    };
  },
);

type PreparedScratch = { readonly threadId: ThreadId; readonly cwd: string };

export const prepareSummaryScratch = Effect.fn("ExodusForkCommands.prepareSummaryScratch")(
  function* (
    envelope: CommandEnvelope,
    managedFolders: ManagedProjectFolders["Service"] | undefined,
  ) {
    const payload = yield* decodeCreateSummary(envelope.payload).pipe(
      Effect.mapError(() => targetInvalidated),
    );
    if (payload.targetProjectId !== null) return undefined;
    const sql = yield* SqlClient.SqlClient;
    const origin = yield* validateOriginAdmission(
      sql,
      payload.originConversationId,
      payload.originBindingId,
    );
    if (origin.kind === "room") return undefined;
    const threadId = ThreadId.make(`thread-${uuidV4Unsafe()}`);
    const cwd = yield* allocateForkScratch(threadId, managedFolders);
    return { threadId, cwd } satisfies PreparedScratch;
  },
);

export const handleCreateSummaryContinuation = (
  envelope: CommandEnvelope,
  authorization: SourceAuthorization["Service"],
  scratch: PreparedScratch | undefined,
): ForkCommandWrite =>
  mapWriteErrors(
    Effect.gen(function* () {
      const payload = yield* decodeCreateSummary(envelope.payload).pipe(
        Effect.mapError(() => targetInvalidated),
      );
      const sql = yield* SqlClient.SqlClient;
      const originCheck = yield* validateOriginAdmission(
        sql,
        payload.originConversationId,
        payload.originBindingId,
      );
      if (originCheck.kind === "room") {
        return yield* toOutcome(
          {
            kind: "room_fork_not_supported",
            conversationId: originCheck.conversationId,
            message: "Room conversations do not support summary continuation forks.",
          },
          encodeCreateResult,
        );
      }
      const { bot, originBinding } = originCheck;
      if (
        payload.targetProjectId !== null &&
        !(yield* hasActiveProjectGrantInTx(bot.botId, payload.targetProjectId))
      ) {
        return yield* toOutcome(
          {
            kind: "project_grant_required",
            botId: bot.botId,
            projectId: payload.targetProjectId,
            message: `Bot ${bot.botId} requires an active project grant for ${payload.targetProjectId}.`,
          },
          encodeCreateResult,
        );
      }
      const forkThreadId = scratch?.threadId ?? ThreadId.make(`thread-${uuidV4Unsafe()}`);
      const project =
        payload.targetProjectId === null
          ? undefined
          : yield* readSegmentProjectInTx(payload.targetProjectId);
      if (payload.targetProjectId !== null && project === undefined)
        return yield* Effect.fail(targetInvalidated);
      const cwd = project?.cwd ?? scratch?.cwd;
      if (cwd === undefined) return yield* Effect.fail(unavailable);
      const committed = yield* commitSummaryContinuationInTx({
        sql,
        bot,
        originBinding,
        payload,
        authorization,
        forkThreadId,
        cwd,
      });
      return yield* toOutcome(committed.result, encodeCreateResult, committed.changes);
    }),
  );

export const handleUpdateForkModelOverride = (envelope: CommandEnvelope): ForkCommandWrite =>
  mapWriteErrors(
    Effect.gen(function* () {
      const payload = yield* decodeUpdateModel(envelope.payload).pipe(
        Effect.mapError(() => targetInvalidated),
      );
      if (
        envelope.expectedVersion !== null &&
        envelope.expectedVersion !== payload.expectedVersion
      ) {
        return yield* Effect.fail(targetInvalidated);
      }
      const sql = yield* SqlClient.SqlClient;
      const loaded = yield* readForkAndBindingInTx(sql, payload.forkConversationId);
      if (
        loaded === undefined ||
        loaded.fork.status === "archived" ||
        loaded.fork.status === "failed" ||
        (loaded.fork.mode === "native_fork" &&
          (yield* readFailedNativeForkTransferInTx(sql, loaded.fork.threadId)) !== undefined)
      ) {
        return yield* Effect.fail(targetInvalidated);
      }
      const bot = yield* readBotById(loaded.fork.botId);
      if (bot === undefined || bot.lifecycle !== "active" || bot.deletionBarrierAt !== null) {
        return yield* Effect.fail(targetInvalidated);
      }
      yield* requireExpectedVersion(payload.expectedVersion, loaded.fork.version).pipe(
        Effect.mapError((err): PreconditionFailure =>
          err._tag === "version_conflict"
            ? {
                _tag: "version_conflict",
                expectedVersion: PositiveInt.make(err.expectedVersion),
                actualVersion: PositiveInt.make(err.actualVersion),
              }
            : targetInvalidated,
        ),
      );
      const now = DateTime.formatIso(yield* DateTime.now);
      const updated = yield* updateForkModelOverrideInTx(sql, {
        forkConversationId: payload.forkConversationId,
        modelOverride: payload.modelOverride,
        expectedVersion: loaded.fork.version,
        now,
      });
      return updated === undefined
        ? yield* Effect.fail(internalFault)
        : yield* toOutcome(
            { kind: "updated", fork: updated.fork },
            encodeUpdateModelResult,
            updated.changes,
          );
    }),
  );

export const handleForkSendMessage = (
  envelope: CommandEnvelope,
  deps: ForkSendDependencies,
): ForkCommandWrite =>
  mapWriteErrors(
    Effect.gen(function* () {
      const payload = yield* decodeSend(envelope.payload).pipe(
        Effect.mapError(() => targetInvalidated),
      );
      if (payload.text.trim().length === 0 && (payload.attachments?.length ?? 0) === 0) {
        return yield* Effect.fail(targetInvalidated);
      }
      const sql = yield* SqlClient.SqlClient;
      const loaded = yield* readForkAndBindingInTx(sql, payload.forkConversationId);
      if (
        loaded === undefined ||
        (loaded.fork.status !== "active" && loaded.fork.status !== "pending_native_fork") ||
        (loaded.fork.mode === "native_fork" &&
          (yield* readFailedNativeForkTransferInTx(sql, loaded.fork.threadId)) !== undefined)
      ) {
        return yield* Effect.fail(targetInvalidated);
      }
      const bot = yield* readBotById(loaded.fork.botId);
      if (bot === undefined || bot.lifecycle !== "active" || bot.deletionBarrierAt !== null) {
        return yield* Effect.fail(targetInvalidated);
      }
      if (
        loaded.fork.projectId !== null &&
        !(yield* hasActiveProjectGrantInTx(bot.botId, loaded.fork.projectId))
      ) {
        return yield* toOutcome(
          {
            kind: "project_grant_required",
            botId: bot.botId,
            projectId: loaded.fork.projectId,
            message: `Bot ${bot.botId} lacks an active grant for project ${loaded.fork.projectId}.`,
          },
          encodeSendResult,
        );
      }
      if (loaded.binding.status !== "valid") {
        return yield* Effect.fail(targetInvalidated);
      }
      if (
        loaded.fork.status === "pending_native_fork" &&
        !(yield* hasPendingNativeForkPlanInTx(sql, {
          originThreadId: loaded.fork.originThreadId,
          originCutRunId: loaded.fork.originCutRunId,
          forkThreadId: loaded.fork.threadId,
        }))
      )
        return yield* Effect.fail(targetInvalidated);
      const context = yield* resolveForkSendContext(
        deps,
        sql,
        bot,
        loaded.binding,
        loaded.fork.projectId,
        loaded.fork.modelOverride,
        loaded.fork.title,
        loaded.fork.originThreadId,
      );
      const dispatch = buildForkSendDispatch({
        fork: loaded.fork,
        binding: loaded.binding,
        text: payload.text,
        attachments: payload.attachments ?? [],
        explicitSources: payload.explicitSources ?? [],
        heldQueueDisposition: payload.heldQueueDisposition,
        context,
      });
      if (payload.text.trim().length > 0) {
        yield* publishMainUserMessage({
          botId: bot.botId,
          threadId: loaded.binding.threadId,
          messageId: dispatch.result.messageId,
          text: payload.text,
          createdAt: dispatch.effect.snapshot.createdAt,
        });
      }
      const encoded = yield* encodeSendResult(dispatch.result).pipe(
        Effect.mapError(() => internalFault),
      );
      return {
        value: encoded as CommandEnvelope["payload"],
        changes: [],
        effects: [dispatch.effect],
      };
    }),
  );
