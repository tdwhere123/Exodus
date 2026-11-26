import { PositiveInt } from "@exodus/contracts";
import {
  Bot,
  BotArchiveBlocker,
  BotArchiveCommand,
  BotArchiveImpact,
  BotArchivePayload,
  BotArchiveResult,
  BotId,
  BotRestoreCommand,
  BotRestorePayload,
  BotRestoreResult,
  type CommandEnvelope,
  type CommandError,
  type DomainProjectionChange,
  type EntityVersion,
  type ExecutionBindingProjection,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { CommandAdmission } from "../admission/CommandAdmission.ts";
import { readBotById } from "../bots/botStore.ts";
import {
  listBotObservationDependenciesInTx,
  pauseBotObservationRulesInTx,
} from "../observation/ruleLifecycle.ts";
import {
  archiveBotRecordInTx,
  invalidateBotBindingsInTx,
  listActiveWorkItemIdsInTx,
  listCoordinatorRoomIdsInTx,
  listOtherActiveBotIdsInTx,
  listPendingRoomDeliveryTargetsInTx,
  promoteSuccessorMainBotInTx,
  restoreBotRecordInTx,
} from "./lifecycleStore.ts";

export class BotLifecycleTargetError extends Schema.TaggedError<
  BotLifecycleTargetError,
  { readonly brand: unique symbol }
>()("target_invalidated", {
  botId: BotId,
  reason: Schema.Literals([
    "bot_not_found",
    "bot_not_active",
    "bot_not_archived",
    "deletion_barrier_active",
    "invalid_main_successor",
    "deletion_job_not_found",
  ]),
}) {
  override get message(): string {
    return `Lifecycle target '${this.botId}' is invalid (${this.reason}).`;
  }
}

export class BotLifecycleVersionConflictError extends Schema.TaggedError<
  BotLifecycleVersionConflictError,
  { readonly brand: unique symbol }
>()("version_conflict", {
  expectedVersion: PositiveInt,
  actualVersion: PositiveInt,
}) {
  override get message(): string {
    return `Expected Bot version ${this.expectedVersion}, actual version is ${this.actualVersion}.`;
  }
}

export class BotArchiveBlockedError extends Schema.TaggedError<
  BotArchiveBlockedError,
  { readonly brand: unique symbol }
>()("bot_archive_blocked", {
  botId: BotId,
  blockers: Schema.Array(BotArchiveBlocker),
  impact: BotArchiveImpact,
}) {
  override get message(): string {
    return `Bot '${this.botId}' cannot be archived while ${this.blockers.length} blocker(s) remain.`;
  }
}

export type BotLifecycleError =
  | BotLifecycleTargetError
  | BotLifecycleVersionConflictError
  | BotArchiveBlockedError;

const decodeArchivePayload = Schema.decodeUnknownEffect(BotArchivePayload);
const decodeRestorePayload = Schema.decodeUnknownEffect(BotRestorePayload);
const decodeArchiveImpact = Schema.decodeUnknownEffect(BotArchiveImpact);
const decodeArchiveResult = Schema.decodeUnknownEffect(BotArchiveResult);
const decodeRestoreResult = Schema.decodeUnknownEffect(BotRestoreResult);
const encodeArchiveResult = Schema.encodeEffect(BotArchiveResult);
const encodeRestoreResult = Schema.encodeEffect(BotRestoreResult);

type LifecycleCommandWrite = Parameters<CommandAdmission["Service"]["admit"]>[1];
type PreconditionError = Extract<
  CommandError,
  {
    readonly _tag:
      | "configuration_unavailable"
      | "target_invalidated"
      | "version_conflict"
      | "permission_denied"
      | "internal_fault";
  }
>;

const unavailableError: PreconditionError = { _tag: "configuration_unavailable" };
const internalFaultError: PreconditionError = { _tag: "internal_fault" };

export const botChange = (value: Bot): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "bot", value },
});

export const bindingChange = (value: ExecutionBindingProjection): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "binding", value },
});

export const checkBotExpectedVersion = Effect.fn("ExodusLifecycle.checkExpectedVersion")(function* (
  expectedVersion: EntityVersion | null | undefined,
  actualVersion: number,
) {
  if (
    expectedVersion !== undefined &&
    expectedVersion !== null &&
    expectedVersion !== actualVersion
  ) {
    return yield* new BotLifecycleVersionConflictError({
      expectedVersion: PositiveInt.make(expectedVersion),
      actualVersion: PositiveInt.make(actualVersion),
    });
  }
});

const requireActiveBotForArchive = Effect.fn("ExodusLifecycle.requireActiveBot")(function* (
  botId: BotId,
) {
  const bot = yield* readBotById(botId);
  if (bot === undefined) {
    return yield* new BotLifecycleTargetError({ botId, reason: "bot_not_found" });
  }
  if (bot.lifecycle === "deleting" || bot.lifecycle === "deleted") {
    return yield* new BotLifecycleTargetError({ botId, reason: "deletion_barrier_active" });
  }
  if (bot.lifecycle !== "active") {
    return yield* new BotLifecycleTargetError({ botId, reason: "bot_not_active" });
  }
  return bot;
});

export const buildArchiveImpact = Effect.fn("ExodusLifecycle.buildArchiveImpact")(function* (
  bot: Bot,
) {
  const otherActiveBotIds = yield* listOtherActiveBotIdsInTx(bot.botId);
  const coordinatorRoomIds = yield* listCoordinatorRoomIdsInTx(bot.botId);
  const activeWorkItemIds = yield* listActiveWorkItemIdsInTx(bot.botId);
  const pendingRoomDeliveries = yield* listPendingRoomDeliveryTargetsInTx(bot.botId);
  const observationDeps = yield* listBotObservationDependenciesInTx(bot.botId);

  const isSoleActiveBot = otherActiveBotIds.length === 0;
  const blockers: Array<BotArchiveBlocker> = [];
  if (bot.isMain && !isSoleActiveBot) {
    blockers.push({
      kind: "main_bot_successor_required",
      candidateBotIds: [...otherActiveBotIds],
    });
  }
  for (const roomId of coordinatorRoomIds) {
    blockers.push({ kind: "room_coordinator_assigned", roomId });
  }
  for (const workItemId of activeWorkItemIds) {
    blockers.push({ kind: "active_work_item", workItemId });
  }
  for (const delivery of pendingRoomDeliveries) {
    blockers.push({
      kind: "pending_room_delivery",
      deliveryId: delivery.deliveryId,
      roomId: delivery.roomId,
    });
  }

  return yield* decodeArchiveImpact({
    botId: bot.botId,
    isMain: bot.isMain,
    isSoleActiveBot,
    returnsToOnboarding: bot.isMain && isSoleActiveBot,
    blockers,
    activeObservationRuleIds: observationDeps.rules.map((rule) => rule.ruleId),
    exclusiveSubscriptionIds: observationDeps.subscriptions.map((sub) => sub.subscriptionId),
    canArchive: blockers.length === 0,
  }).pipe(Effect.orDie);
});

/** Atomically inspects blockers, onboarding return state, and observation dependencies for archiving a Bot. */
export const inspectArchiveImpactInTx = Effect.fn("ExodusLifecycle.inspectArchiveImpact")(
  function* (botId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const bot = yield* requireActiveBotForArchive(botId);
          return yield* buildArchiveImpact(bot);
        }),
      )
      .pipe(NodeSqliteClient.readOnly);
  },
);

export const resolveArchiveSuccessor = Effect.fn("ExodusLifecycle.resolveArchiveSuccessor")(
  function* (bot: Bot, isSoleActiveBot: boolean, successorMainBotId: BotId | null | undefined) {
    if (!bot.isMain || isSoleActiveBot) {
      if (successorMainBotId !== undefined && successorMainBotId !== null) {
        return yield* new BotLifecycleTargetError({
          botId: successorMainBotId,
          reason: "invalid_main_successor",
        });
      }
      return undefined;
    }
    if (successorMainBotId === undefined || successorMainBotId === null) {
      return undefined;
    }
    if (successorMainBotId === bot.botId) {
      return yield* new BotLifecycleTargetError({
        botId: successorMainBotId,
        reason: "invalid_main_successor",
      });
    }
    const successor = yield* readBotById(successorMainBotId);
    if (
      successor === undefined ||
      successor.lifecycle !== "active" ||
      successor.deletionBarrierAt !== null
    ) {
      return yield* new BotLifecycleTargetError({
        botId: successorMainBotId,
        reason: "invalid_main_successor",
      });
    }
    return successor;
  },
);

/** Atomically archives an active Bot after re-checking blockers, transferring Main if needed, invalidating bindings, and pausing Bot-owned observations. */
export const archiveBotInTx = Effect.fn("ExodusLifecycle.archiveBot")(function* (input: {
  readonly botId: BotId;
  readonly successorMainBotId?: BotId | null;
  readonly expectedVersion?: EntityVersion | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const bot = yield* requireActiveBotForArchive(input.botId);
      yield* checkBotExpectedVersion(input.expectedVersion, bot.version);

      const impact = yield* buildArchiveImpact(bot);
      const successor = yield* resolveArchiveSuccessor(
        bot,
        impact.isSoleActiveBot,
        input.successorMainBotId,
      );
      const effectiveBlockers =
        successor === undefined
          ? impact.blockers
          : impact.blockers.filter((blocker) => blocker.kind !== "main_bot_successor_required");
      if (effectiveBlockers.length > 0) {
        return yield* new BotArchiveBlockedError({
          botId: input.botId,
          blockers: effectiveBlockers,
          impact,
        });
      }

      const now = DateTime.formatIso(yield* DateTime.now);
      // Clear is_main on the archived Bot before promoting the successor to satisfy the partial unique index.
      const archivedBot = yield* archiveBotRecordInTx(input.botId, now);
      if (archivedBot === undefined) {
        return yield* new BotLifecycleTargetError({
          botId: input.botId,
          reason: "bot_not_active",
        });
      }

      const promotedSuccessor =
        successor === undefined
          ? undefined
          : yield* promoteSuccessorMainBotInTx(successor.botId, now);
      if (successor !== undefined && promotedSuccessor === undefined) {
        return yield* new BotLifecycleTargetError({
          botId: successor.botId,
          reason: "invalid_main_successor",
        });
      }

      const invalidatedBindings = yield* invalidateBotBindingsInTx(
        input.botId,
        "bot_archived",
        now,
      );
      yield* pauseBotObservationRulesInTx(input.botId);

      const result = yield* decodeArchiveResult({
        bot: archivedBot,
        promotedMainBotId: promotedSuccessor?.botId ?? null,
        returnedToOnboarding: impact.returnsToOnboarding,
        pausedRuleIds: impact.activeObservationRuleIds,
        pausedExclusiveSubscriptionIds: impact.exclusiveSubscriptionIds,
      }).pipe(Effect.orDie);

      const changes: ReadonlyArray<DomainProjectionChange> = [
        botChange(archivedBot),
        ...(promotedSuccessor === undefined ? [] : [botChange(promotedSuccessor)]),
        ...invalidatedBindings.map(bindingChange),
      ];
      return { result, changes };
    }),
  );
});

/** Restores an archived Bot without deletion barriers back to active without reclaiming Main Bot, Room Coordinator, or paused observation rules. */
export const restoreBotInTx = Effect.fn("ExodusLifecycle.restoreBot")(function* (input: {
  readonly botId: BotId;
  readonly expectedVersion?: EntityVersion | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existing = yield* readBotById(input.botId);
      if (existing === undefined) {
        return yield* new BotLifecycleTargetError({
          botId: input.botId,
          reason: "bot_not_found",
        });
      }
      if (existing.lifecycle === "deleting" || existing.lifecycle === "deleted") {
        return yield* new BotLifecycleTargetError({
          botId: input.botId,
          reason: "deletion_barrier_active",
        });
      }
      if (existing.lifecycle !== "archived") {
        return yield* new BotLifecycleTargetError({
          botId: input.botId,
          reason: "bot_not_archived",
        });
      }
      yield* checkBotExpectedVersion(input.expectedVersion, existing.version);

      const now = DateTime.formatIso(yield* DateTime.now);
      const restored = yield* restoreBotRecordInTx(input.botId, now);
      if (restored === undefined) {
        return yield* new BotLifecycleTargetError({
          botId: input.botId,
          reason: "bot_not_archived",
        });
      }

      const result = yield* decodeRestoreResult({
        bot: restored,
        reclaimedMain: false,
        reclaimedCoordinatorRooms: [],
        reopenedRuleIds: [],
      }).pipe(Effect.orDie);

      return {
        result,
        changes: [botChange(restored)] as ReadonlyArray<DomainProjectionChange>,
      };
    }),
  );
});

export function resolveCommandExpectedVersion(
  envelopeExpectedVersion: CommandEnvelope["expectedVersion"],
  payloadExpectedVersion: EntityVersion | null | undefined,
): Effect.Effect<EntityVersion | null, PreconditionError> {
  if (
    envelopeExpectedVersion !== null &&
    payloadExpectedVersion !== undefined &&
    payloadExpectedVersion !== null &&
    envelopeExpectedVersion !== payloadExpectedVersion
  ) {
    return Effect.fail(unavailableError);
  }
  return Effect.succeed(
    (payloadExpectedVersion ?? envelopeExpectedVersion) as EntityVersion | null,
  );
}

export function mapLifecycleError(
  error: BotLifecycleError | SqlError,
): PreconditionError | SqlError {
  switch (error._tag) {
    case "SqlError":
      return error;
    case "version_conflict":
      return {
        _tag: "version_conflict",
        expectedVersion: error.expectedVersion,
        actualVersion: error.actualVersion,
      };
    case "target_invalidated":
    case "bot_archive_blocked":
      return { _tag: "target_invalidated" };
  }
}

const archiveBotCommand = Effect.fn("ExodusLifecycleCommands.archive")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodeArchivePayload(envelope.payload).pipe(
    Effect.mapError(() => unavailableError),
  );
  const expectedVersion = yield* resolveCommandExpectedVersion(
    envelope.expectedVersion,
    payload.expectedVersion,
  );
  const { result, changes } = yield* archiveBotInTx({
    botId: payload.botId,
    successorMainBotId: payload.successorMainBotId ?? null,
    expectedVersion,
  }).pipe(Effect.mapError(mapLifecycleError));
  const value = yield* encodeArchiveResult(result).pipe(
    Effect.mapError(() => internalFaultError),
    Effect.map((encoded) => encoded as CommandEnvelope["payload"]),
  );
  return { value, changes, effects: [] as const };
});

const restoreBotCommand = Effect.fn("ExodusLifecycleCommands.restore")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodeRestorePayload(envelope.payload).pipe(
    Effect.mapError(() => unavailableError),
  );
  const expectedVersion = yield* resolveCommandExpectedVersion(
    envelope.expectedVersion,
    payload.expectedVersion,
  );
  const { result, changes } = yield* restoreBotInTx({
    botId: payload.botId,
    expectedVersion,
  }).pipe(Effect.mapError(mapLifecycleError));
  const value = yield* encodeRestoreResult(result).pipe(
    Effect.mapError(() => internalFaultError),
    Effect.map((encoded) => encoded as CommandEnvelope["payload"]),
  );
  return { value, changes, effects: [] as const };
});

export const lifecycleCommandHandlers: ReadonlyMap<
  string,
  (envelope: CommandEnvelope) => LifecycleCommandWrite
> = new Map<string, (envelope: CommandEnvelope) => LifecycleCommandWrite>([
  [BotArchiveCommand, archiveBotCommand],
  [BotRestoreCommand, restoreBotCommand],
]);
