import type { AutomationGrant, SourceDisclosureGrant } from "@exodus/contracts/automation";
import type { BotId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import {
  ObservationProjectionStreamItem,
  type ObservationCorrelation,
  type ObservationCoverageInterval,
  type ObservationCursor,
  type ObservationDelivery,
  type ObservationEvent,
  type ObservationProjectionChange,
  type ObservationProjectionEntity,
  type ObservationProjectionKey,
  type ObservationProjectionSnapshot,
  type ObservationRule,
  type ObservationSubscribeRequest,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import type { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import * as Schema from "effect/Schema";

export type { ObservationProjectionSnapshot, ObservationProjectionStreamItem };

type SnapshotPage = Extract<ObservationProjectionStreamItem, { kind: "snapshotPage" }>;
type PendingSnapshot = {
  readonly page: SnapshotPage;
  readonly previous: PendingSnapshot | null;
};

const isStreamItem = Schema.is(ObservationProjectionStreamItem);

export interface ObservationProjectionState {
  readonly replaying: boolean;
  readonly cursor: ProjectionCursor | null;
  readonly pendingSnapshot: PendingSnapshot | null;
  readonly resync: null | { readonly reason: "cursor_expired" | "stream_changed" | "gap" };
  readonly subscriptions: Readonly<Record<string, ObservationSubscription>>;
  readonly cursors: Readonly<Record<string, ObservationCursor>>;
  readonly coverageIntervals: Readonly<Record<string, ObservationCoverageInterval>>;
  readonly events: Readonly<Record<string, ObservationEvent>>;
  readonly correlations: Readonly<Record<string, ObservationCorrelation>>;
  readonly rules: Readonly<Record<string, ObservationRule>>;
  readonly deliveries: Readonly<Record<string, ObservationDelivery>>;
  readonly automationGrants: Readonly<Record<string, AutomationGrant>>;
  readonly disclosureGrants: Readonly<Record<string, SourceDisclosureGrant>>;
  /** Highest applied entity version/revision or tombstone per entity key. */
  readonly watermarks: Readonly<Record<string, number>>;
  /** Authoritative stream cursor sequence per delivery id for monotonic ordering. */
  readonly deliverySequences: Readonly<Record<string, number>>;
}

export const emptyObservationProjectionState: ObservationProjectionState = {
  replaying: false,
  cursor: null,
  pendingSnapshot: null,
  resync: null,
  subscriptions: {},
  cursors: {},
  coverageIntervals: {},
  events: {},
  correlations: {},
  rules: {},
  deliveries: {},
  automationGrants: {},
  disclosureGrants: {},
  watermarks: {},
  deliverySequences: {},
};

export function coverageIntervalKey(
  subscriptionId: string,
  cursorVersion: number,
  intervalOrdinal: number,
): string {
  return JSON.stringify([subscriptionId, cursorVersion, intervalOrdinal]);
}

export function observationProjectionSubscribeRequest(
  state: ObservationProjectionState,
  filter?: {
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly botId?: BotId;
  },
): ObservationSubscribeRequest {
  return {
    ...(filter?.subscriptionId === undefined ? {} : { subscriptionId: filter.subscriptionId }),
    ...(filter?.botId === undefined ? {} : { botId: filter.botId }),
    after: state.resync !== null || state.pendingSnapshot !== null ? null : state.cursor,
  };
}

function watermarkKey(
  kind: "subscription" | "cursor" | "rule" | "automation_grant" | "disclosure_grant" | "delivery",
  id: string,
): string {
  return `${kind}:${id}`;
}

/** Includes a deletion that arrived before the corresponding creation receipt. */
export function observationSubscriptionVersion(
  state: ObservationProjectionState,
  subscriptionId: ObservationSubscriptionId,
): number {
  return state.watermarks[watermarkKey("subscription", subscriptionId)] ?? 0;
}

function indexByKey<T>(
  items: ReadonlyArray<T>,
  keyOf: (item: T) => string,
  rankOf?: (item: T) => number,
): Readonly<Record<string, T>> {
  const result = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    const existing = result.get(key);
    if (existing === undefined) {
      result.set(key, item);
      continue;
    }
    if (rankOf === undefined || rankOf(item) >= rankOf(existing)) {
      result.set(key, item);
    }
  }
  return Object.fromEntries(result);
}

function deliverySnapshotRank(delivery: ObservationDelivery): number {
  return delivery.claimedMonoMs ?? delivery.dueMonoMs ?? delivery.ruleVersion ?? 0;
}

function replaceWithSnapshot(snapshot: ObservationProjectionSnapshot): ObservationProjectionState {
  const subscriptions = indexByKey(
    snapshot.subscriptions,
    (item) => item.subscriptionId,
    (item) => item.version,
  );
  const cursors = indexByKey(
    snapshot.cursors,
    (item) => item.subscriptionId,
    (item) => item.version,
  );
  const coverageIntervals = indexByKey(snapshot.coverageIntervals, (item) =>
    coverageIntervalKey(item.subscriptionId, item.cursorVersion, item.intervalOrdinal),
  );
  const events = indexByKey(snapshot.events, (item) => item.eventId);
  const correlations = indexByKey(snapshot.correlations, (item) => item.correlationId);
  const rules = indexByKey(
    snapshot.rules,
    (item) => item.ruleId,
    (item) => item.version,
  );
  const deliveries = indexByKey(
    snapshot.deliveries,
    (item) => item.deliveryId,
    deliverySnapshotRank,
  );
  const automationGrants = indexByKey(
    snapshot.automationGrants,
    (item) => item.grantId,
    (item) => item.revision,
  );
  const disclosureGrants = indexByKey(
    snapshot.disclosureGrants,
    (item) => item.disclosureId,
    (item) => item.revision,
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
  for (const [id, grant] of Object.entries(automationGrants)) {
    watermarks[watermarkKey("automation_grant", id)] = grant.revision;
  }
  for (const [id, disclosure] of Object.entries(disclosureGrants)) {
    watermarks[watermarkKey("disclosure_grant", id)] = disclosure.revision;
  }

  const cursorSeq = snapshot.cursor.sequence;
  const deliverySequences: Record<string, number> = {};
  for (const id of Object.keys(deliveries)) {
    deliverySequences[id] = cursorSeq;
  }

  return {
    replaying: false,
    cursor: snapshot.cursor,
    pendingSnapshot: null,
    resync: null,
    subscriptions,
    cursors,
    coverageIntervals,
    events,
    correlations,
    rules,
    deliveries,
    automationGrants,
    disclosureGrants,
    watermarks,
    deliverySequences,
  };
}

function requireSnapshot(
  state: ObservationProjectionState,
  reason: NonNullable<ObservationProjectionState["resync"]>["reason"],
): ObservationProjectionState {
  return state.resync?.reason === reason && state.pendingSnapshot === null && !state.replaying
    ? state
    : { ...state, pendingSnapshot: null, resync: { reason }, replaying: false };
}

function adoptCursor(
  state: ObservationProjectionState,
  cursor: ProjectionCursor,
): ObservationProjectionState {
  if (state.pendingSnapshot !== null) return requireSnapshot(state, "gap");
  if (state.resync !== null) return state;
  if (state.cursor === null) return requireSnapshot(state, "gap");
  if (state.cursor.streamId !== cursor.streamId) return requireSnapshot(state, "stream_changed");
  if (cursor.sequence <= state.cursor.sequence) {
    return state.replaying ? { ...state, replaying: false } : state;
  }
  return { ...state, cursor, replaying: false };
}

function applyFullSnapshot(
  state: ObservationProjectionState,
  snapshot: ObservationProjectionSnapshot,
): ObservationProjectionState {
  const { cursor } = snapshot;
  if (
    state.resync === null &&
    state.cursor !== null &&
    state.cursor.streamId === cursor.streamId &&
    cursor.sequence < state.cursor.sequence
  ) {
    return state;
  }
  return replaceWithSnapshot(snapshot);
}

function applySnapshotPage(
  state: ObservationProjectionState,
  page: SnapshotPage,
): ObservationProjectionState {
  const { cursor } = page;
  if (
    state.resync === null &&
    state.cursor !== null &&
    state.cursor.streamId === cursor.streamId &&
    cursor.sequence < state.cursor.sequence
  ) {
    return state;
  }
  const previous = page.pageIndex === 0 ? null : state.pendingSnapshot;
  if (
    page.pageIndex !== 0 &&
    (previous === null ||
      previous.page.pageIndex + 1 !== page.pageIndex ||
      previous.page.cursor.streamId !== cursor.streamId ||
      previous.page.cursor.sequence !== cursor.sequence ||
      (previous.page.totalPages !== undefined &&
        page.totalPages !== undefined &&
        previous.page.totalPages !== page.totalPages))
  ) {
    return requireSnapshot(state, "gap");
  }
  if (!page.isLastPage) return { ...state, pendingSnapshot: { page, previous } };

  const pages: Array<SnapshotPage> = [page];
  for (
    let pending: PendingSnapshot | null = previous;
    pending !== null;
    pending = pending.previous
  ) {
    pages.push(pending.page);
  }
  pages.reverse();
  return replaceWithSnapshot({
    cursor,
    subscriptions: pages.flatMap((entry) => entry.subscriptions ?? []),
    cursors: pages.flatMap((entry) => entry.cursors ?? []),
    coverageIntervals: pages.flatMap((entry) => entry.coverageIntervals ?? []),
    events: pages.flatMap((entry) => entry.events ?? []),
    correlations: pages.flatMap((entry) => entry.correlations ?? []),
    rules: pages.flatMap((entry) => entry.rules ?? []),
    deliveries: pages.flatMap((entry) => entry.deliveries ?? []),
    automationGrants: pages.flatMap((entry) => entry.automationGrants ?? []),
    disclosureGrants: pages.flatMap((entry) => entry.disclosureGrants ?? []),
  });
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

function upsertRevised<
  T extends { readonly revision: number },
  K extends "automationGrants" | "disclosureGrants",
>(
  state: ObservationProjectionState,
  table: K,
  kind: "automation_grant" | "disclosure_grant",
  id: string,
  item: T,
): ObservationProjectionState {
  const key = watermarkKey(kind, id);
  if (item.revision <= (state.watermarks[key] ?? 0)) {
    return state;
  }
  return {
    ...state,
    [table]: { ...state[table], [id]: item },
    watermarks: { ...state.watermarks, [key]: item.revision },
  };
}

function omitMatching<T>(
  record: Readonly<Record<string, T>>,
  shouldOmit: (value: T, key: string) => boolean,
): { readonly next: Readonly<Record<string, T>>; readonly removedKeys: Array<string> } {
  const removedKeys: Array<string> = [];
  let copy: Record<string, T> | null = null;
  for (const [key, value] of Object.entries(record)) {
    if (!shouldOmit(value, key)) continue;
    removedKeys.push(key);
    copy ??= { ...record };
    delete copy[key];
  }
  return { next: copy ?? record, removedKeys };
}

function cascadeRemoveSubscriptionChildren(
  state: ObservationProjectionState,
  subscriptionId: ObservationSubscriptionId,
  sequence: number | undefined,
): Pick<
  ObservationProjectionState,
  | "cursors"
  | "coverageIntervals"
  | "events"
  | "correlations"
  | "rules"
  | "deliveries"
  | "disclosureGrants"
  | "deliverySequences"
> {
  const cursors =
    subscriptionId in state.cursors
      ? omitMatching(state.cursors, (_cursor, key) => key === subscriptionId).next
      : state.cursors;
  const coverageIntervals = omitMatching(
    state.coverageIntervals,
    (interval) => interval.subscriptionId === subscriptionId,
  ).next;
  const removedEvents = omitMatching(
    state.events,
    (event) => event.subscriptionId === subscriptionId,
  );
  const removedEventIds = new Set(removedEvents.removedKeys);
  const correlations =
    removedEventIds.size === 0
      ? state.correlations
      : omitMatching(state.correlations, (corr) => removedEventIds.has(corr.eventId)).next;
  const rules = omitMatching(state.rules, (rule) => rule.subscriptionId === subscriptionId).next;
  const removedDeliveries = omitMatching(
    state.deliveries,
    (delivery) => delivery.subscriptionId === subscriptionId,
  );
  const disclosureGrants = omitMatching(
    state.disclosureGrants,
    (grant) => grant.subscriptionId === subscriptionId,
  ).next;

  let deliverySequences = state.deliverySequences;
  if (sequence !== undefined && removedDeliveries.removedKeys.length > 0) {
    const nextSequences = { ...state.deliverySequences };
    for (const deliveryId of removedDeliveries.removedKeys) {
      nextSequences[deliveryId] = Math.max(nextSequences[deliveryId] ?? -1, sequence);
    }
    deliverySequences = nextSequences;
  }

  return {
    cursors,
    coverageIntervals,
    events: removedEvents.next,
    correlations,
    rules,
    deliveries: removedDeliveries.next,
    disclosureGrants,
    deliverySequences,
  };
}

function removeByKey(
  state: ObservationProjectionState,
  key: ObservationProjectionKey,
  version: number,
  sequence?: number,
): ObservationProjectionState {
  switch (key.entity) {
    case "subscription": {
      const wKey = watermarkKey("subscription", key.subscriptionId);
      if (version <= (state.watermarks[wKey] ?? 0)) return state;
      const subscriptions = { ...state.subscriptions };
      delete subscriptions[key.subscriptionId];
      return {
        ...state,
        subscriptions,
        ...cascadeRemoveSubscriptionChildren(state, key.subscriptionId, sequence),
        watermarks: { ...state.watermarks, [wKey]: version },
      };
    }
    case "cursor": {
      const wKey = watermarkKey("cursor", key.subscriptionId);
      if (version <= (state.watermarks[wKey] ?? 0)) return state;
      const cursors = { ...state.cursors };
      delete cursors[key.subscriptionId];
      return {
        ...state,
        cursors,
        watermarks: { ...state.watermarks, [wKey]: version },
      };
    }
    case "coverage_interval": {
      const intervalKey = coverageIntervalKey(
        key.subscriptionId,
        key.cursorVersion,
        key.intervalOrdinal,
      );
      if (!(intervalKey in state.coverageIntervals)) return state;
      const coverageIntervals = { ...state.coverageIntervals };
      delete coverageIntervals[intervalKey];
      return { ...state, coverageIntervals };
    }
    case "event": {
      if (!(key.eventId in state.events)) return state;
      const events = { ...state.events };
      delete events[key.eventId];
      return { ...state, events };
    }
    case "correlation": {
      if (!(key.correlationId in state.correlations)) return state;
      const correlations = { ...state.correlations };
      delete correlations[key.correlationId];
      return { ...state, correlations };
    }
    case "rule": {
      const wKey = watermarkKey("rule", key.ruleId);
      if (version <= (state.watermarks[wKey] ?? 0)) return state;
      const rules = { ...state.rules };
      delete rules[key.ruleId];
      return {
        ...state,
        rules,
        watermarks: { ...state.watermarks, [wKey]: version },
      };
    }
    case "delivery": {
      const wKey = watermarkKey("delivery", key.deliveryId);
      const prevSeq = state.deliverySequences[key.deliveryId] ?? -1;
      if (sequence !== undefined ? sequence <= prevSeq : version <= (state.watermarks[wKey] ?? 0)) {
        return state;
      }
      const deliveries = { ...state.deliveries };
      delete deliveries[key.deliveryId];
      return {
        ...state,
        deliveries,
        watermarks: { ...state.watermarks, [wKey]: Math.max(version, state.watermarks[wKey] ?? 0) },
        ...(sequence === undefined
          ? {}
          : { deliverySequences: { ...state.deliverySequences, [key.deliveryId]: sequence } }),
      };
    }
    case "automation_grant": {
      const wKey = watermarkKey("automation_grant", key.grantId);
      if (version <= (state.watermarks[wKey] ?? 0)) return state;
      const automationGrants = { ...state.automationGrants };
      delete automationGrants[key.grantId];
      return {
        ...state,
        automationGrants,
        watermarks: { ...state.watermarks, [wKey]: version },
      };
    }
    case "disclosure_grant": {
      const wKey = watermarkKey("disclosure_grant", key.disclosureId);
      if (version <= (state.watermarks[wKey] ?? 0)) return state;
      const disclosureGrants = { ...state.disclosureGrants };
      delete disclosureGrants[key.disclosureId];
      return {
        ...state,
        disclosureGrants,
        watermarks: { ...state.watermarks, [wKey]: version },
      };
    }
  }
}

function upsertEntity(
  state: ObservationProjectionState,
  entity: ObservationProjectionEntity,
  sequence?: number,
): ObservationProjectionState {
  switch (entity.entity) {
    case "subscription": {
      const { subscriptionId, version, collection } = entity.value;
      const current = state.subscriptions[subscriptionId];
      // Polls advance independently of configuration. A same-version event can only update its evidence.
      if (current?.version === version && collection !== undefined) {
        if (current.collection && current.collection.lastAttemptAt > collection.lastAttemptAt)
          return state;
        return {
          ...state,
          subscriptions: { ...state.subscriptions, [subscriptionId]: { ...current, collection } },
        };
      }
      return upsertVersioned(
        state,
        "subscriptions",
        "subscription",
        entity.value.subscriptionId,
        entity.value,
      );
    }
    case "cursor":
      return upsertVersioned(state, "cursors", "cursor", entity.value.subscriptionId, entity.value);
    case "coverage_interval": {
      const intervalKey = coverageIntervalKey(
        entity.value.subscriptionId,
        entity.value.cursorVersion,
        entity.value.intervalOrdinal,
      );
      return {
        ...state,
        coverageIntervals: { ...state.coverageIntervals, [intervalKey]: entity.value },
      };
    }
    case "event":
      if (entity.value.eventId in state.events) return state;
      return {
        ...state,
        events: { ...state.events, [entity.value.eventId]: entity.value },
      };
    case "correlation":
      return {
        ...state,
        correlations: { ...state.correlations, [entity.value.correlationId]: entity.value },
      };
    case "rule":
      return upsertVersioned(state, "rules", "rule", entity.value.ruleId, entity.value);
    case "delivery": {
      const prevSeq = state.deliverySequences[entity.value.deliveryId] ?? -1;
      if (sequence !== undefined && sequence <= prevSeq) {
        return state;
      }
      const existing = state.deliveries[entity.value.deliveryId];
      if (
        sequence === undefined &&
        existing !== undefined &&
        deliverySnapshotRank(entity.value) < deliverySnapshotRank(existing)
      ) {
        return state;
      }
      return {
        ...state,
        deliveries: { ...state.deliveries, [entity.value.deliveryId]: entity.value },
        ...(sequence === undefined
          ? {}
          : {
              deliverySequences: {
                ...state.deliverySequences,
                [entity.value.deliveryId]: sequence,
              },
            }),
      };
    }
    case "automation_grant":
      return upsertRevised(
        state,
        "automationGrants",
        "automation_grant",
        entity.value.grantId,
        entity.value,
      );
    case "disclosure_grant":
      return upsertRevised(
        state,
        "disclosureGrants",
        "disclosure_grant",
        entity.value.disclosureId,
        entity.value,
      );
  }
}

function applyObservationChange(
  state: ObservationProjectionState,
  change: ObservationProjectionChange,
  sequence?: number,
): ObservationProjectionState {
  return change.kind === "upsert"
    ? upsertEntity(state, change.entity, sequence)
    : removeByKey(state, change.key, change.version, sequence);
}

function applyStreamDelta(
  state: ObservationProjectionState,
  cursor: ProjectionCursor,
  change: ObservationProjectionChange,
): ObservationProjectionState {
  if (state.pendingSnapshot !== null) return requireSnapshot(state, "gap");
  if (state.resync !== null) return state;
  if (state.cursor === null) return requireSnapshot(state, "gap");
  if (state.cursor.streamId !== cursor.streamId) return requireSnapshot(state, "stream_changed");
  // Cascaded child removals emitted from a single event share the parent's sequence;
  // removeByKey guards each entity against duplicate replays via watermarks/sequences.
  if (
    change.kind === "remove"
      ? cursor.sequence < state.cursor.sequence
      : cursor.sequence <= state.cursor.sequence
  ) {
    return state;
  }
  const next = applyObservationChange(state, change, cursor.sequence);
  if (next === state && cursor.sequence === state.cursor.sequence) {
    return state;
  }
  return {
    ...next,
    cursor,
  };
}

export function applyObservationProjectionStreamItem(
  state: ObservationProjectionState,
  item: ObservationProjectionStreamItem,
): ObservationProjectionState {
  if (!isStreamItem(item)) {
    return requireSnapshot(state, "gap");
  }
  switch (item.kind) {
    case "snapshot":
      return applyFullSnapshot(state, item.snapshot);
    case "snapshotPage":
      return applySnapshotPage(state, item);
    case "synchronized":
      return adoptCursor(state, item.cursor);
    case "snapshot_required":
      return requireSnapshot(state, item.reason);
    case "delta":
      return applyStreamDelta(state, item.delta.cursor, item.delta.change);
  }
}

export function foldObservationProjectionStream(
  items: Iterable<ObservationProjectionStreamItem>,
  start: ObservationProjectionState = emptyObservationProjectionState,
): ObservationProjectionState {
  let state = start;
  for (const item of items) {
    state = applyObservationProjectionStreamItem(state, item);
  }
  return state;
}

const observationPresentationFields = (
  Object.keys(emptyObservationProjectionState) as (keyof ObservationProjectionState)[]
).filter((key) => key !== "cursor" && key !== "watermarks" && key !== "deliverySequences");

export function sameObservationRecords(
  previous: ObservationProjectionState,
  next: ObservationProjectionState,
  fields: readonly (keyof ObservationProjectionState)[] = observationPresentationFields,
): boolean {
  return (
    previous === next ||
    (previous.replaying === next.replaying &&
      previous.resync === next.resync &&
      previous.pendingSnapshot === next.pendingSnapshot &&
      fields.every((key) => previous[key] === next[key]))
  );
}
