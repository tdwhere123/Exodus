import { EventId, ProviderInstanceId, type ServerProvider } from "@exodus/contracts";
import {
  BotId,
  DomainProjectionChange,
  type BotModelReadiness,
  type DomainProjectionDelta,
  type PiModelSelection,
  ProjectionCursor,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { evaluateBotModelReadiness } from "../bots/botModelReadiness.ts";

export interface BotReadinessInput {
  readonly botId: BotId;
  readonly defaultModel: PiModelSelection | null;
}

interface ReadinessTrackerState {
  readonly streamId: string;
  readonly bots: Map<BotId, BotReadinessInput>;
  readonly readinessByBot: Map<BotId, BotModelReadiness>;
  readonly versions: Map<BotId, number>;
}

const LOG_LOOKBACK_PAGE_SIZE = 256;
const decodeStoredChange = Schema.decodeUnknownOption(Schema.fromJsonString(DomainProjectionChange));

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

export function sameBotReadiness(left: BotModelReadiness, right: BotModelReadiness): boolean {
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

function bumpVersion(state: ReadinessTrackerState, botId: BotId): number {
  const next = (state.versions.get(botId) ?? 0) + 1;
  state.versions.set(botId, next);
  return next;
}

export const readBotReadinessInputsInTx = Effect.fn("ExodusProjection.readBotReadinessInputs")(
  function* (sql: SqlClient.SqlClient) {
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
  },
);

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
  providers: ReadonlyArray<ServerProvider>,
) {
  const inputs = yield* readBotReadinessInputsInTx(sql);
  state.bots.clear();
  state.readinessByBot.clear();
  for (const bot of inputs) {
    state.bots.set(bot.botId, bot);
    state.readinessByBot.set(bot.botId, evaluateBotModelReadiness(bot, providers));
  }
});

const ensureMissingBotReadinessInTx = Effect.fn("ExodusProjection.ensureBotReadiness")(function* (
  state: ReadinessTrackerState,
  sql: SqlClient.SqlClient,
  providers: ReadonlyArray<ServerProvider>,
) {
  const inputs = yield* readBotReadinessInputsInTx(sql);
  for (const bot of inputs) {
    if (state.bots.has(bot.botId)) continue;
    state.bots.set(bot.botId, bot);
    state.readinessByBot.set(bot.botId, evaluateBotModelReadiness(bot, providers));
  }
});

const projectReadinessForEventInTx = Effect.fn("ExodusProjection.projectReadinessDelta")(function* (
  state: ReadinessTrackerState,
  sql: SqlClient.SqlClient,
  sequence: number,
  event: DomainProjectionDelta["event"],
  providers: ReadonlyArray<ServerProvider>,
) {
  const { change } = event;
  if (change.kind === "remove" && change.key.entity === "bot") {
    const { botId } = change.key;
    state.bots.delete(botId);
    state.readinessByBot.delete(botId);
    const version = bumpVersion(state, botId);
    return [
      {
        cursor: makeCursor(state, sequence),
        event: {
          eventId: EventId.make(`${event.eventId}:bot_readiness:${botId}`),
          requestId: event.requestId,
          occurredAt: event.occurredAt,
          change: { kind: "remove", key: { entity: "bot_readiness", botId }, version },
        },
      } satisfies DomainProjectionDelta,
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
    return [] as ReadonlyArray<DomainProjectionDelta>;
  }

  state.readinessByBot.set(bot.botId, nextReadiness);
  const version = bumpVersion(state, bot.botId);
  return [
    {
      cursor: makeCursor(state, sequence),
      event: {
        eventId: EventId.make(`${event.eventId}:bot_readiness:${bot.botId}`),
        requestId: event.requestId,
        occurredAt: event.occurredAt,
        change: {
          kind: "upsert",
          entity: { entity: "bot_readiness", value: nextReadiness, version },
        },
      },
    } satisfies DomainProjectionDelta,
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
      const version = bumpVersion(state, botId);
      deltas.push({
        cursor,
        event: {
          eventId: EventId.make(`bot_readiness:${botId}:${version}`),
          requestId: null,
          occurredAt: nowIso,
          change: {
            kind: "upsert",
            entity: { entity: "bot_readiness", value: nextReadiness, version },
          },
        },
      });
    }
    return deltas as ReadonlyArray<DomainProjectionDelta>;
  },
);

export function createBotReadinessDeltaTracker(streamId: string) {
  const state: ReadinessTrackerState = {
    streamId,
    bots: new Map(),
    readinessByBot: new Map(),
    versions: new Map(),
  };

  return {
    seedFromDatabaseInTx: (sql: SqlClient.SqlClient, providers: ReadonlyArray<ServerProvider>) =>
      seedBotReadinessInTx(state, sql, providers),
    ensureMissingBotsFromDatabaseInTx: (
      sql: SqlClient.SqlClient,
      providers: ReadonlyArray<ServerProvider>,
    ) => ensureMissingBotReadinessInTx(state, sql, providers),
    projectEventInTx: (
      sql: SqlClient.SqlClient,
      sequence: number,
      event: DomainProjectionDelta["event"],
      providers: ReadonlyArray<ServerProvider>,
    ) => projectReadinessForEventInTx(state, sql, sequence, event, providers),
    reconcileProviders: (sequence: number, providers: ReadonlyArray<ServerProvider>) =>
      reconcileProviderReadiness(state, sequence, providers),
  } as const;
}

export type BotReadinessDeltaTracker = ReturnType<typeof createBotReadinessDeltaTracker>;
