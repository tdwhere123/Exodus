import type { EnvironmentAuthorizationError } from "@exodus/contracts";
import {
  EXODUS_OBSERVATION_QUERY_METHODS,
  type InternalFault,
  type ObservationCorrelation,
  type ObservationCorrelationId,
  type ObservationCursor,
  type ObservationDelivery,
  type ObservationEvent,
  type ObservationProjectionSnapshot,
  type ObservationProjectionUpdate,
  type ObservationRule,
  type ObservationRuleId,
  type ObservationSnapshotRequest,
  type ObservationSubscribeRequest,
  type ObservationSubscription,
  type ObservationSubscriptionId,
} from "@exodus/contracts/exodus";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

export type { ObservationProjectionSnapshot, ObservationProjectionUpdate };

export interface ObservationProjectionState {
  readonly subscriptions: Readonly<Record<string, ObservationSubscription>>;
  readonly cursors: Readonly<Record<string, ObservationCursor>>;
  readonly events: Readonly<Record<string, ObservationEvent>>;
  readonly correlations: Readonly<Record<string, ObservationCorrelation>>;
  readonly rules: Readonly<Record<string, ObservationRule>>;
  readonly deliveries: Readonly<Record<string, ObservationDelivery>>;
  /** Highest applied entity version or tombstone per entity key so stale updates cannot regress state. */
  readonly watermarks: Readonly<Record<string, number>>;
}

export type ObservationQueryRpcFailure = EnvironmentAuthorizationError | InternalFault;

export interface ObservationQueryTransport<E = ObservationQueryRpcFailure> {
  readonly snapshot: (
    request?: ObservationSnapshotRequest,
  ) => Effect.Effect<ObservationProjectionSnapshot, E>;
  readonly subscribe: (
    request?: ObservationSubscribeRequest,
  ) => Stream.Stream<ObservationProjectionUpdate, E>;
}

export function createObservationQueryInvoker<E = ObservationQueryRpcFailure>(transport: {
  readonly request: <Req, Res>(method: string, payload: Req) => Effect.Effect<Res, E>;
  readonly subscribe: <Req, Res>(method: string, payload: Req) => Stream.Stream<Res, E>;
}): ObservationQueryTransport<E> {
  return {
    snapshot: (request = {}) => transport.request(EXODUS_OBSERVATION_QUERY_METHODS.snapshot, request),
    subscribe: (request = {}) =>
      transport.subscribe(EXODUS_OBSERVATION_QUERY_METHODS.subscribe, request),
  };
}

export const emptyObservationProjectionState: ObservationProjectionState = {
  subscriptions: {},
  cursors: {},
  events: {},
  correlations: {},
  rules: {},
  deliveries: {},
  watermarks: {},
};

function watermarkKey(kind: "subscription" | "cursor" | "rule", id: string): string {
  return `${kind}:${id}`;
}

function indexVersioned<T extends { readonly version: number }>(
  items: ReadonlyArray<T>,
  keyOf: (item: T) => string,
): Readonly<Record<string, T>> {
  const result = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    const existing = result.get(key);
    if (existing === undefined || item.version >= existing.version) {
      result.set(key, item);
    }
  }
  return Object.fromEntries(result);
}

function indexUnique<T>(
  items: ReadonlyArray<T>,
  keyOf: (item: T) => string,
  shouldReplace?: (existing: T, incoming: T) => boolean,
): Readonly<Record<string, T>> {
  const result = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    const existing = result.get(key);
    if (existing === undefined || (shouldReplace !== undefined && shouldReplace(existing, item))) {
      result.set(key, item);
    }
  }
  return Object.fromEntries(result);
}

function replaceWithSnapshot(snapshot: ObservationProjectionSnapshot): ObservationProjectionState {
  const subscriptions = indexVersioned(snapshot.subscriptions ?? [], (item) => item.subscriptionId);
  const cursors = indexVersioned(snapshot.cursors ?? [], (item) => item.subscriptionId);
  const events = indexUnique(snapshot.events ?? [], (item) => item.eventId);
  const correlations = indexUnique(snapshot.correlations ?? [], (item) => item.correlationId);
  const rules = indexVersioned(snapshot.rules ?? [], (item) => item.ruleId);
  const deliveries = indexUnique(
    snapshot.deliveries ?? [],
    (item) => item.deliveryId,
    (existing, incoming) => incoming.updatedAt >= existing.updatedAt,
  );

  const watermarks: Record<string, number> = {};
  for (const [id, sub] of Object.entries(subscriptions)) {
    watermarks[watermarkKey("subscription", id)] = sub.version;
  }
  for (const [id, cursor] of Object.entries(cursors)) {
    watermarks[watermarkKey("cursor", id)] = cursor.version;
  }
  for (const [id, rule] of Object.entries(rules)) {
    watermarks[watermarkKey("rule", id)] = rule.version;
  }

  return {
    subscriptions,
    cursors,
    events,
    correlations,
    rules,
    deliveries,
    watermarks,
  };
}

function upsertVersioned<
  T extends { readonly version: number },
  K extends "subscriptions" | "cursors" | "rules",
>(
  state: ObservationProjectionState,
  table: K,
  kind: "subscription" | "cursor" | "rule",
  id: string,
  item: T,
): ObservationProjectionState {
  const key = watermarkKey(kind, id);
  if (item.version <= (state.watermarks[key] ?? 0)) {
    return state;
  }
  return {
    ...state,
    [table]: { ...state[table], [id]: item },
    watermarks: { ...state.watermarks, [key]: item.version },
  };
}

function removeVersioned<K extends "subscriptions" | "rules">(
  state: ObservationProjectionState,
  table: K,
  kind: "subscription" | "rule",
  id: string,
  version: number,
): ObservationProjectionState {
  const key = watermarkKey(kind, id);
  if (version <= (state.watermarks[key] ?? 0)) {
    return state;
  }
  const nextTable = Object.fromEntries(
    Object.entries(state[table]).filter(([entryId]) => entryId !== id),
  );
  return {
    ...state,
    [table]: nextTable,
    watermarks: { ...state.watermarks, [key]: version },
  };
}

export function applyObservationProjectionUpdate(
  state: ObservationProjectionState,
  update: ObservationProjectionUpdate,
): ObservationProjectionState {
  switch (update.kind) {
    case "snapshot":
      return replaceWithSnapshot(update.snapshot);
    case "upsert_subscription":
      return upsertVersioned(
        state,
        "subscriptions",
        "subscription",
        update.subscription.subscriptionId,
        update.subscription,
      );
    case "remove_subscription":
      return removeVersioned(
        state,
        "subscriptions",
        "subscription",
        update.subscriptionId,
        update.version,
      );
    case "upsert_cursor":
      return upsertVersioned(
        state,
        "cursors",
        "cursor",
        update.cursor.subscriptionId,
        update.cursor,
      );
    case "upsert_event":
      if (update.event.eventId in state.events) return state;
      return {
        ...state,
        events: { ...state.events, [update.event.eventId]: update.event },
      };
    case "upsert_correlation":
      return {
        ...state,
        correlations: {
          ...state.correlations,
          [update.correlation.correlationId]: update.correlation,
        },
      };
    case "remove_correlation": {
      if (!(update.correlationId in state.correlations)) return state;
      const correlations = { ...state.correlations };
      delete correlations[update.correlationId];
      return { ...state, correlations };
    }
    case "upsert_rule":
      return upsertVersioned(state, "rules", "rule", update.rule.ruleId, update.rule);
    case "remove_rule":
      return removeVersioned(state, "rules", "rule", update.ruleId, update.version);
    case "upsert_delivery": {
      const existing = state.deliveries[update.delivery.deliveryId];
      if (existing !== undefined && update.delivery.updatedAt < existing.updatedAt) {
        return state;
      }
      return {
        ...state,
        deliveries: { ...state.deliveries, [update.delivery.deliveryId]: update.delivery },
      };
    }
  }
}

export function foldObservationProjectionUpdates(
  updates: Iterable<ObservationProjectionUpdate>,
  start: ObservationProjectionState = emptyObservationProjectionState,
): ObservationProjectionState {
  let state = start;
  for (const update of updates) {
    state = applyObservationProjectionUpdate(state, update);
  }
  return state;
}
