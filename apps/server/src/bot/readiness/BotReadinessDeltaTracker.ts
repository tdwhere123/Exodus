import {
  EventId,
  ProviderInstanceId,
  BotId,
  type PiModelSelection,
} from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  DomainProjectionChange,
  ProjectionCursor,
  type DomainProjectionDelta,
} from "@exodus/contracts/protocol/projection";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { evaluateBotModelReadiness } from "./botModelReadiness.ts";

interface BotReadinessInput {
  readonly botId: BotId;
  readonly defaultModel: PiModelSelection | null;
}

type SharedBotReadinessEntry =
  | {
      readonly kind: "present";
      readonly bot: BotReadinessInput;
      readonly readiness: BotModelReadiness;
      readonly version: number;
      readonly sqliteSequence: number;
    }
  | {
      readonly kind: "removed";
      readonly version: number;
      readonly sqliteSequence: number;
    };

interface SharedReadinessRegistry {
  readonly streamId: string;
  readonly entries: Map<BotId, SharedBotReadinessEntry>;
  readonly maxVersions: Map<BotId, number>;
}

interface ReadinessTrackerState {
  readonly streamId: string;
  readonly shared: SharedReadinessRegistry;
  readonly bots: Map<BotId, BotReadinessInput>;
  readonly readinessByBot: Map<BotId, BotModelReadiness>;
  readonly deliveredBots: Set<BotId>;
  readonly lastVersionByBot: Map<BotId, number>;
  seededBySnapshot: boolean;
}

const LOG_LOOKBACK_PAGE_SIZE = 256;
const decodeStoredChange = Schema.decodeUnknownOption(
  Schema.fromJsonString(DomainProjectionChange),
);
const sharedRegistriesByOwner = new WeakMap<object, Map<string, SharedReadinessRegistry>>();

function createSharedReadinessRegistry(streamId: string): SharedReadinessRegistry {
  return {
    streamId,
    entries: new Map(),
    maxVersions: new Map(),
  };
}

function getOrCreateSharedRegistry(
  streamId: string,
  registryOwner?: object,
): SharedReadinessRegistry {
  if (registryOwner === undefined) return createSharedReadinessRegistry(streamId);
  let byStream = sharedRegistriesByOwner.get(registryOwner);
  if (byStream === undefined) {
    byStream = new Map();
    sharedRegistriesByOwner.set(registryOwner, byStream);
  }
  let registry = byStream.get(streamId);
  if (registry === undefined) {
    registry = createSharedReadinessRegistry(streamId);
    byStream.set(streamId, registry);
  }
  return registry;
}

function sameModelSelection(
  left: BotModelReadiness["model"],
  right: BotModelReadiness["model"],
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.instanceId === right.instanceId &&
    left.model === right.model &&
    left.effort === right.effort
  );
}

function sameBotReadiness(left: BotModelReadiness, right: BotModelReadiness): boolean {
  return (
    left.botId === right.botId &&
    left.status === right.status &&
    left.reason === right.reason &&
    sameModelSelection(left.model, right.model)
  );
}

function toReadinessInput(row: {
  readonly botId: string;
  readonly instanceId: string | null;
  readonly model: string | null;
  readonly effort: string | null;
}): BotReadinessInput {
  return {
    botId: BotId.make(row.botId),
    defaultModel:
      row.instanceId === null || row.model === null
        ? null
        : {
            instanceId: ProviderInstanceId.make(row.instanceId),
            model: row.model,
            effort: row.effort,
          },
  };
}

function makeCursor(state: ReadinessTrackerState, sequence: number): ProjectionCursor {
  return ProjectionCursor.make({ streamId: state.streamId, sequence });
}

function bumpMaxVersion(shared: SharedReadinessRegistry, botId: BotId): number {
  const next = (shared.maxVersions.get(botId) ?? 0) + 1;
  shared.maxVersions.set(botId, next);
  return next;
}

function syncSharedPresentBot(
  shared: SharedReadinessRegistry,
  bot: BotReadinessInput,
  readiness: BotModelReadiness,
  sqliteSequence: number,
  requirePositiveVersion: boolean,
): number {
  const existing = shared.entries.get(bot.botId);
  if (existing !== undefined && sqliteSequence < existing.sqliteSequence) {
    return requirePositiveVersion
      ? bumpMaxVersion(shared, bot.botId)
      : (shared.maxVersions.get(bot.botId) ?? 0);
  }
  let version: number;
  if (existing === undefined) {
    version = requirePositiveVersion
      ? bumpMaxVersion(shared, bot.botId)
      : (shared.maxVersions.get(bot.botId) ?? 0);
  } else if (existing.kind === "removed" || !sameBotReadiness(existing.readiness, readiness)) {
    version = bumpMaxVersion(shared, bot.botId);
  } else {
    version =
      requirePositiveVersion && existing.version === 0
        ? bumpMaxVersion(shared, bot.botId)
        : existing.version;
  }
  shared.entries.set(bot.botId, {
    kind: "present",
    bot,
    readiness,
    version,
    sqliteSequence: Math.max(existing?.sqliteSequence ?? 0, sqliteSequence),
  });
  return version;
}

function claimMonotonicEmissionVersion(
  state: ReadinessTrackerState,
  botId: BotId,
  candidateVersion: number,
): number {
  const minNext = (state.lastVersionByBot.get(botId) ?? 0) + 1;
  let version = candidateVersion;
  if (version < minNext) {
    version = bumpMaxVersion(state.shared, botId);
    const sharedEntry = state.shared.entries.get(botId);
    if (sharedEntry !== undefined && version > sharedEntry.version) {
      state.shared.entries.set(
        botId,
        sharedEntry.kind === "present" ? { ...sharedEntry, version } : { ...sharedEntry, version },
      );
    }
  }
  state.lastVersionByBot.set(botId, version);
  return version;
}

function makeBotReadinessUpsertDelta(
  cursor: ProjectionCursor,
  eventId: EventId,
  requestId: DomainProjectionDelta["event"]["requestId"],
  occurredAt: DomainProjectionDelta["event"]["occurredAt"],
  value: BotModelReadiness,
  version: number,
): DomainProjectionDelta {
  return {
    cursor,
    event: {
      eventId,
      requestId,
      occurredAt,
      change: {
        kind: "upsert",
        entity: { entity: "bot_readiness", value, version },
      },
    },
  };
}

function makeBotReadinessRemoveDelta(
  cursor: ProjectionCursor,
  eventId: EventId,
  requestId: DomainProjectionDelta["event"]["requestId"],
  occurredAt: DomainProjectionDelta["event"]["occurredAt"],
  botId: BotId,
  version: number,
): DomainProjectionDelta {
  return {
    cursor,
    event: {
      eventId,
      requestId,
      occurredAt,
      change: { kind: "remove", key: { entity: "bot_readiness", botId }, version },
    },
  };
}

const readBotReadinessInputsInTx = Effect.fn("ExodusProjection.readBotReadinessInputs")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows = yield* sql<{
    readonly botId: string;
    readonly instanceId: string | null;
    readonly model: string | null;
    readonly effort: string | null;
  }>`
      SELECT bot_id AS botId,
             default_provider_instance_id AS instanceId,
             default_model AS model,
             default_effort AS effort
      FROM exodus_bots
      ORDER BY bot_id ASC
    `;
  return rows.map(toReadinessInput);
});

const readPriorBotSnapshotInTx = Effect.fn("ExodusProjection.readPriorBotSnapshot")(function* (
  sql: SqlClient.SqlClient,
  beforeSequence: number,
  botId: BotId,
) {
  let upperBound = beforeSequence;
  while (upperBound > 0) {
    const rows = yield* sql<{
      readonly sequence: number;
      readonly payloadJson: string;
    }>`
      SELECT sequence, payload_json AS payloadJson
      FROM orchestration_events INDEXED BY idx_orchestration_events_exodus_sequence
      WHERE aggregate_kind = 'exodus'
        AND stream_id = 'exodus'
        AND event_type = 'exodus.projection.changed'
        AND sequence < ${upperBound}
      ORDER BY sequence DESC
      LIMIT ${LOG_LOOKBACK_PAGE_SIZE}
    `;
    if (rows.length === 0) return undefined;
    for (const row of rows) {
      const parsed = decodeStoredChange(row.payloadJson);
      if (Option.isNone(parsed)) continue;
      const change = parsed.value;
      if (change.kind === "remove" && change.key.entity === "bot" && change.key.botId === botId) {
        return null;
      }
      if (
        change.kind === "upsert" &&
        change.entity.entity === "bot" &&
        change.entity.value.botId === botId
      ) {
        return {
          botId: change.entity.value.botId,
          defaultModel: change.entity.value.defaultModel,
        };
      }
    }
    const oldestSequence = rows.at(-1)?.sequence;
    if (oldestSequence === undefined || rows.length < LOG_LOOKBACK_PAGE_SIZE) return undefined;
    upperBound = oldestSequence;
  }
  return undefined;
});

const seedBotReadinessInTx = Effect.fn("ExodusProjection.seedBotReadiness")(function* (
  state: ReadinessTrackerState,
  sql: SqlClient.SqlClient,
  sequence: number,
  providers: ReadonlyArray<ServerProvider>,
) {
  const inputs = yield* readBotReadinessInputsInTx(sql);
  state.bots.clear();
  state.readinessByBot.clear();
  state.deliveredBots.clear();
  state.lastVersionByBot.clear();
  state.seededBySnapshot = true;

  const activeIds = new Set<BotId>();
  for (const bot of inputs) {
    activeIds.add(bot.botId);
    const nextReadiness = evaluateBotModelReadiness(bot, providers);
    state.bots.set(bot.botId, bot);
    state.readinessByBot.set(bot.botId, nextReadiness);
    state.deliveredBots.add(bot.botId);
    const version = syncSharedPresentBot(state.shared, bot, nextReadiness, sequence, false);
    if (version > 0) state.lastVersionByBot.set(bot.botId, version);
  }
  for (const [botId, existing] of state.shared.entries) {
    if (
      !activeIds.has(botId) &&
      existing.kind === "present" &&
      sequence >= existing.sqliteSequence
    ) {
      const version = bumpMaxVersion(state.shared, botId);
      state.shared.entries.set(botId, { kind: "removed", version, sqliteSequence: sequence });
    }
  }
});

const reconcileResumeReadinessInTx = Effect.fn("ExodusProjection.reconcileResumeReadiness")(
  function* (
    state: ReadinessTrackerState,
    sql: SqlClient.SqlClient,
    sequence: number,
    providers: ReadonlyArray<ServerProvider>,
  ) {
    if (state.seededBySnapshot) return [] as ReadonlyArray<DomainProjectionDelta>;

    const inputs = yield* readBotReadinessInputsInTx(sql);
    const deltas: Array<DomainProjectionDelta> = [];
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const cursor = makeCursor(state, sequence);
    const activeIds = new Set<BotId>();

    for (const bot of inputs) {
      activeIds.add(bot.botId);
      const nextReadiness = evaluateBotModelReadiness(bot, providers);
      const sharedVersion = syncSharedPresentBot(state.shared, bot, nextReadiness, sequence, false);
      const previousReadiness = state.readinessByBot.get(bot.botId);
      const alreadyDelivered = state.deliveredBots.has(bot.botId);

      state.bots.set(bot.botId, bot);
      state.readinessByBot.set(bot.botId, nextReadiness);

      if (
        alreadyDelivered &&
        previousReadiness !== undefined &&
        sameBotReadiness(previousReadiness, nextReadiness)
      ) {
        continue;
      }
      if (!alreadyDelivered && sharedVersion === 0) continue;

      const ensuredVersion =
        sharedVersion > 0
          ? sharedVersion
          : syncSharedPresentBot(state.shared, bot, nextReadiness, sequence, true);
      const version = claimMonotonicEmissionVersion(state, bot.botId, ensuredVersion);
      state.deliveredBots.add(bot.botId);
      deltas.push(
        makeBotReadinessUpsertDelta(
          cursor,
          EventId.make(`bot_readiness:${bot.botId}:${version}`),
          null,
          nowIso,
          nextReadiness,
          version,
        ),
      );
    }

    for (const [botId, existing] of state.shared.entries) {
      if (
        activeIds.has(botId) ||
        existing.kind !== "present" ||
        sequence < existing.sqliteSequence
      ) {
        continue;
      }
      const removedVersion = bumpMaxVersion(state.shared, botId);
      state.shared.entries.set(botId, {
        kind: "removed",
        version: removedVersion,
        sqliteSequence: sequence,
      });
      if (state.bots.has(botId)) {
        state.bots.delete(botId);
        state.readinessByBot.delete(botId);
        const version = claimMonotonicEmissionVersion(state, botId, removedVersion);
        deltas.push(
          makeBotReadinessRemoveDelta(
            cursor,
            EventId.make(`bot_readiness:${botId}:remove:${version}`),
            null,
            nowIso,
            botId,
            version,
          ),
        );
      }
    }

    return deltas as ReadonlyArray<DomainProjectionDelta>;
  },
);

const projectReadinessForEventInTx = Effect.fn("ExodusProjection.projectReadinessDelta")(function* (
  state: ReadinessTrackerState,
  sql: SqlClient.SqlClient,
  sequence: number,
  event: DomainProjectionDelta["event"],
  providers: ReadonlyArray<ServerProvider>,
  isReplay: boolean,
) {
  const { change } = event;
  if (change.kind === "remove" && change.key.entity === "bot") {
    const { botId } = change.key;
    state.bots.delete(botId);
    state.readinessByBot.delete(botId);
    state.deliveredBots.add(botId);

    const existing = state.shared.entries.get(botId);
    let candidateVersion: number;
    if (isReplay) {
      candidateVersion = bumpMaxVersion(state.shared, botId);
      if (existing?.kind === "removed" && existing.sqliteSequence <= sequence) {
        state.shared.entries.set(botId, {
          ...existing,
          version: Math.max(existing.version, candidateVersion),
        });
      }
    } else if (existing?.kind === "removed" && existing.sqliteSequence >= sequence) {
      candidateVersion = existing.version;
    } else {
      candidateVersion = bumpMaxVersion(state.shared, botId);
      state.shared.entries.set(botId, {
        kind: "removed",
        version: candidateVersion,
        sqliteSequence: Math.max(existing?.sqliteSequence ?? 0, sequence),
      });
    }
    const version = claimMonotonicEmissionVersion(state, botId, candidateVersion);
    return [
      makeBotReadinessRemoveDelta(
        makeCursor(state, sequence),
        EventId.make(`${event.eventId}:bot_readiness:${botId}`),
        event.requestId,
        event.occurredAt,
        botId,
        version,
      ),
    ];
  }

  if (change.kind !== "upsert" || change.entity.entity !== "bot") {
    return [] as ReadonlyArray<DomainProjectionDelta>;
  }

  const bot = change.entity.value;
  let previousReadiness = state.readinessByBot.get(bot.botId);
  if (previousReadiness === undefined) {
    const priorBot = yield* readPriorBotSnapshotInTx(sql, sequence, bot.botId);
    if (priorBot !== undefined && priorBot !== null) {
      previousReadiness = evaluateBotModelReadiness(priorBot, providers);
    }
  }

  const nextInput: BotReadinessInput = { botId: bot.botId, defaultModel: bot.defaultModel };
  const nextReadiness = evaluateBotModelReadiness(nextInput, providers);
  state.bots.set(bot.botId, nextInput);

  if (previousReadiness !== undefined && sameBotReadiness(previousReadiness, nextReadiness)) {
    state.readinessByBot.set(bot.botId, nextReadiness);
    if (!isReplay) {
      syncSharedPresentBot(state.shared, nextInput, nextReadiness, sequence, false);
    }
    return [] as ReadonlyArray<DomainProjectionDelta>;
  }

  state.readinessByBot.set(bot.botId, nextReadiness);
  state.deliveredBots.add(bot.botId);

  let candidateVersion: number;
  if (isReplay) {
    candidateVersion = bumpMaxVersion(state.shared, bot.botId);
    const existing = state.shared.entries.get(bot.botId);
    if (existing?.kind === "present" && existing.sqliteSequence <= sequence) {
      state.shared.entries.set(bot.botId, {
        ...existing,
        version: Math.max(existing.version, candidateVersion),
      });
    }
  } else {
    candidateVersion = syncSharedPresentBot(state.shared, nextInput, nextReadiness, sequence, true);
  }

  const version = claimMonotonicEmissionVersion(state, bot.botId, candidateVersion);
  return [
    makeBotReadinessUpsertDelta(
      makeCursor(state, sequence),
      EventId.make(`${event.eventId}:bot_readiness:${bot.botId}`),
      event.requestId,
      event.occurredAt,
      nextReadiness,
      version,
    ),
  ];
});

const reconcileProviderReadiness = Effect.fn("ExodusProjection.reconcileProviderReadiness")(
  function* (
    state: ReadinessTrackerState,
    sequence: number,
    providers: ReadonlyArray<ServerProvider>,
  ) {
    const deltas: Array<DomainProjectionDelta> = [];
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const cursor = makeCursor(state, sequence);

    for (const [botId, bot] of state.bots) {
      const nextReadiness = evaluateBotModelReadiness(bot, providers);
      const previousReadiness = state.readinessByBot.get(botId);
      if (previousReadiness !== undefined && sameBotReadiness(previousReadiness, nextReadiness)) {
        continue;
      }
      state.readinessByBot.set(botId, nextReadiness);
      state.deliveredBots.add(botId);
      const candidateVersion = syncSharedPresentBot(
        state.shared,
        bot,
        nextReadiness,
        sequence,
        true,
      );
      const version = claimMonotonicEmissionVersion(state, botId, candidateVersion);
      deltas.push(
        makeBotReadinessUpsertDelta(
          cursor,
          EventId.make(`bot_readiness:${botId}:${version}`),
          null,
          nowIso,
          nextReadiness,
          version,
        ),
      );
    }
    return deltas as ReadonlyArray<DomainProjectionDelta>;
  },
);

export function createBotReadinessDeltaTracker(streamId: string, registryOwner?: object) {
  const state: ReadinessTrackerState = {
    streamId,
    shared: getOrCreateSharedRegistry(streamId, registryOwner),
    bots: new Map(),
    readinessByBot: new Map(),
    deliveredBots: new Set(),
    lastVersionByBot: new Map(),
    seededBySnapshot: false,
  };

  return {
    seedFromDatabaseInTx: (
      sql: SqlClient.SqlClient,
      sequence: number,
      providers: ReadonlyArray<ServerProvider>,
    ) => seedBotReadinessInTx(state, sql, sequence, providers),
    reconcileOnResumeInTx: (
      sql: SqlClient.SqlClient,
      sequence: number,
      providers: ReadonlyArray<ServerProvider>,
    ) => reconcileResumeReadinessInTx(state, sql, sequence, providers),
    projectEventInTx: (
      sql: SqlClient.SqlClient,
      sequence: number,
      event: DomainProjectionDelta["event"],
      providers: ReadonlyArray<ServerProvider>,
      isReplay: boolean,
    ) => projectReadinessForEventInTx(state, sql, sequence, event, providers, isReplay),
    reconcileProviders: (sequence: number, providers: ReadonlyArray<ServerProvider>) =>
      reconcileProviderReadiness(state, sequence, providers),
  } as const;
}

export type BotReadinessDeltaTracker = ReturnType<typeof createBotReadinessDeltaTracker>;
