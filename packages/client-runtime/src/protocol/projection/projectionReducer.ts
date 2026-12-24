import {
  DomainProjectionStreamItem,
  type DomainProjectionChange,
  type DomainProjectionKey,
  type DomainProjectionSnapshot,
  type DomainProjectionSubscribeRequest,
  type ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import type { Conversation, ExecutionBindingProjection } from "@exodus/contracts/protocol/identity";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import type { AutomationReportProjection } from "@exodus/contracts/automation";
import type { BotModelReadiness, BotSkillConfig, ManagedSkillPackage } from "@exodus/contracts/bot";
import type {
  ChapterAnchorProjection,
  ConversationReadState,
  ForkProjection,
  RecipientDelivery,
  RoomMessage,
  RoomMessagePublicationStatus,
} from "@exodus/contracts/conversation";
import type {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import {
  currentBindingKey,
  grantKey,
  roomMemberKey,
  roomQueueVisibilityChanged,
  type RoomBindingState,
  skillConfigKey,
} from "./projectionBindings.ts";

export { currentBindingKey, grantKey, roomMemberKey, skillConfigKey };

const isDomainProjectionStreamItem = Schema.is(DomainProjectionStreamItem);

type DomainProjectionUpsert = Extract<DomainProjectionChange, { kind: "upsert" }>["entity"];
type DomainProjectionEntityType = DomainProjectionUpsert["entity"];
type SnapshotPage = Extract<DomainProjectionStreamItem, { kind: "snapshot" }>;
type PendingSnapshot = {
  readonly page: SnapshotPage;
  readonly previous: PendingSnapshot | null;
};

export interface DomainProjectionState extends RoomBindingState {
  readonly replaying: boolean;
  readonly executionRuns: Readonly<
    Record<string, NonNullable<DomainProjectionSnapshot["executionRuns"]>[number]>
  >;
  readonly mattersRevision: number;
  readonly cursor: ProjectionCursor | null;
  readonly pendingSnapshot: PendingSnapshot | null;
  readonly resync: null | {
    readonly reason: "cursor_expired" | "stream_changed" | "gap";
  };
  readonly botReadiness: Readonly<Record<string, BotModelReadiness>>;
  readonly conversations: Readonly<Record<string, Conversation>>;
  readonly bindings: Readonly<Record<string, ExecutionBindingProjection>>;
  readonly managedSkills: Readonly<Record<string, ManagedSkillPackage>>;
  readonly skillConfigs: Readonly<Record<string, BotSkillConfig>>;
  readonly workItems: Readonly<Record<string, WorkItemProjection>>;
  readonly workAttempts: Readonly<Record<string, WorkAttemptProjection>>;
  readonly workDeliveries: Readonly<Record<string, WorkDeliveryProjection>>;
  readonly chapterAnchors: Readonly<Record<string, ChapterAnchorProjection>>;
  readonly forks: Readonly<Record<string, ForkProjection>>;
  readonly conversationReadStates: Readonly<Record<string, ConversationReadState>>;
  readonly roomMessages: Readonly<Record<string, RoomMessage>>;
  readonly recipientDeliveries: Readonly<Record<string, RecipientDelivery>>;
  readonly projectGrantRequests: Readonly<Record<string, ProjectGrantRequest>>;
  readonly automationReports: Readonly<Record<string, AutomationReportProjection>>;
  /** Highest applied entity version or tombstone, so a later stale event cannot regress state. */
  readonly watermarks: Readonly<Record<string, number>>;
}

export const emptyDomainProjectionState: DomainProjectionState = {
  replaying: false,
  executionRuns: {},
  mattersRevision: 0,
  cursor: null,
  pendingSnapshot: null,
  resync: null,
  bots: {},
  botReadiness: {},
  grants: {},
  conversations: {},
  bindings: {},
  currentBindings: {},
  managedSkills: {},
  skillConfigs: {},
  workItems: {},
  workAttempts: {},
  workDeliveries: {},
  chapterAnchors: {},
  forks: {},
  conversationReadStates: {},
  rooms: {},
  roomMembers: {},
  roomMessages: {},
  recipientDeliveries: {},
  projectGrantRequests: {},
  automationReports: {},
  watermarks: {},
};

export function domainProjectionSubscribeRequest(
  state: DomainProjectionState,
): DomainProjectionSubscribeRequest {
  return { after: state.resync !== null || state.pendingSnapshot !== null ? null : state.cursor };
}

export function foldDomainProjectionStream(
  items: Iterable<DomainProjectionStreamItem>,
  start: DomainProjectionState = emptyDomainProjectionState,
): DomainProjectionState {
  let state = start;
  for (const item of items) state = applyDomainProjectionStreamItem(state, item);
  return state;
}

type DomainProjectionStreamItemHandler<K extends DomainProjectionStreamItem["kind"]> = (
  state: DomainProjectionState,
  item: Extract<DomainProjectionStreamItem, { kind: K }>,
) => DomainProjectionState;

const domainProjectionStreamItemHandlers = {
  snapshot: (state, item) => applySnapshotPage(state, item),
  snapshot_required: (state, item) => requireSnapshot(state, item.reason),
  synchronized: (state, item) =>
    adoptCursor(state.replaying ? { ...state, replaying: false } : state, item.cursor),
  delta: (state, item) => applyDelta(state, item.delta.cursor, item.delta.event.change),
} satisfies {
  readonly [K in DomainProjectionStreamItem["kind"]]: DomainProjectionStreamItemHandler<K>;
};

export function dispatchDomainProjectionStreamItem(
  state: DomainProjectionState,
  item: DomainProjectionStreamItem,
): DomainProjectionState {
  if (!Object.hasOwn(domainProjectionStreamItemHandlers, item.kind)) {
    throw new Error(`Unhandled domain projection stream item kind: ${String(item.kind)}`);
  }
  const handler = domainProjectionStreamItemHandlers[
    item.kind
  ] as DomainProjectionStreamItemHandler<typeof item.kind>;
  return handler(state, item);
}

export function applyDomainProjectionStreamItem(
  state: DomainProjectionState,
  item: DomainProjectionStreamItem,
): DomainProjectionState {
  if (!isDomainProjectionStreamItem(item)) {
    return requireSnapshot(state, "gap");
  }
  return dispatchDomainProjectionStreamItem(state, item);
}

function requireSnapshot(
  state: DomainProjectionState,
  reason: NonNullable<DomainProjectionState["resync"]>["reason"],
): DomainProjectionState {
  return state.resync?.reason === reason && state.pendingSnapshot === null
    ? state
    : { ...state, executionRuns: {}, pendingSnapshot: null, resync: { reason } };
}

function applySnapshotPage(
  state: DomainProjectionState,
  page: SnapshotPage,
): DomainProjectionState {
  const { cursor } = page.snapshot;
  if (
    state.resync === null &&
    state.cursor !== null &&
    state.cursor.streamId === cursor.streamId &&
    cursor.sequence < state.cursor.sequence
  ) {
    return state;
  }
  const previous = page.page === 0 ? null : state.pendingSnapshot;
  if (
    page.page !== 0 &&
    (previous === null ||
      previous.page.page + 1 !== page.page ||
      previous.page.snapshot.cursor.streamId !== cursor.streamId ||
      previous.page.snapshot.cursor.sequence !== cursor.sequence)
  ) {
    return requireSnapshot(state, "gap");
  }
  if (!page.last) return { ...state, pendingSnapshot: { page, previous } };
  const pages = [page.snapshot];
  for (
    let pending: PendingSnapshot | null = previous;
    pending !== null;
    pending = pending.previous
  ) {
    pages.push(pending.page.snapshot);
  }
  return replaceWithSnapshot(cursor, pages.reverse()) ?? requireSnapshot(state, "gap");
}

function adoptCursor(
  state: DomainProjectionState,
  cursor: ProjectionCursor,
): DomainProjectionState {
  if (state.pendingSnapshot !== null) return requireSnapshot(state, "gap");
  if (state.resync !== null) return state;
  if (state.cursor === null) return requireSnapshot(state, "gap");
  if (state.cursor.streamId !== cursor.streamId) return requireSnapshot(state, "stream_changed");
  if (cursor.sequence <= state.cursor.sequence) return state;
  return { ...state, cursor };
}

function applyDelta(
  state: DomainProjectionState,
  cursor: ProjectionCursor,
  change: DomainProjectionChange,
): DomainProjectionState {
  if (state.pendingSnapshot !== null) return requireSnapshot(state, "gap");
  if (state.resync !== null) return state;
  if (state.cursor === null) return requireSnapshot(state, "gap");
  if (state.cursor.streamId !== cursor.streamId) return requireSnapshot(state, "stream_changed");
  if (change.kind === "invalidate") {
    return cursor.sequence > state.cursor.sequence
      ? { ...state, cursor, mattersRevision: cursor.sequence }
      : state;
  }
  const isBotReadinessChange =
    change.kind === "upsert"
      ? change.entity.entity === "bot_readiness"
      : change.key.entity === "bot_readiness";
  // Derived readiness updates share the latest SQLite cursor sequence without advancing it ahead of the store.
  if (
    isBotReadinessChange
      ? cursor.sequence < state.cursor.sequence
      : cursor.sequence <= state.cursor.sequence
  ) {
    return state;
  }
  const next = applyChange(state, change);
  // Journal filtering uses current permissions, so a newly visible queue may
  // have skipped events before this cursor. Rebuild on both loss and regain.
  if (next === null || roomQueueVisibilityChanged(state, next))
    return requireSnapshot(state, "gap");
  return { ...next, cursor };
}

function updateReadinessOnBotChange(
  botReadiness: Readonly<Record<string, BotModelReadiness>>,
  id: string,
  change: Exclude<DomainProjectionChange, { kind: "invalidate" }>,
): Readonly<Record<string, BotModelReadiness>> {
  if (change.kind === "remove") {
    if (!(id in botReadiness)) return botReadiness;
    const next = { ...botReadiness };
    delete next[id];
    return next;
  }
  if (change.entity.entity !== "bot") return botReadiness;
  const bot = change.entity.value;
  if (bot.defaultModel === null) {
    return {
      ...botReadiness,
      [id]: { botId: bot.botId, status: "unready", model: null, reason: "unconfigured" },
    };
  }
  const existing = botReadiness[id];
  if (
    existing !== undefined &&
    existing.model?.instanceId === bot.defaultModel.instanceId &&
    existing.model?.model === bot.defaultModel.model &&
    existing.model?.effort === bot.defaultModel.effort
  ) {
    return botReadiness;
  }
  const next = { ...botReadiness };
  delete next[id];
  return next;
}

const allowedRoomMessageTransitions: Record<
  RoomMessagePublicationStatus,
  ReadonlySet<RoomMessagePublicationStatus>
> = {
  publishing: new Set(["publishing", "committed", "interrupted", "deleted"]),
  committed: new Set(["committed", "deleted"]),
  interrupted: new Set(["interrupted", "deleted"]),
  deleted: new Set(["deleted"]),
};

type EntityMergeOutcome<T> =
  | { readonly kind: "accept"; readonly value: T }
  | { readonly kind: "stale" }
  | { readonly kind: "violation" };

function sameAuthor(left: RoomMessage["author"], right: RoomMessage["author"]): boolean {
  if (left.kind !== right.kind) return false;
  return left.kind === "bot" && right.kind === "bot" ? left.botId === right.botId : true;
}

function mergeRoomMessage(
  existing: RoomMessage,
  incoming: RoomMessage,
): EntityMergeOutcome<RoomMessage> {
  if (
    incoming.messageId !== existing.messageId ||
    incoming.roomId !== existing.roomId ||
    incoming.seq !== existing.seq ||
    incoming.sourceId !== existing.sourceId ||
    !sameAuthor(existing.author, incoming.author)
  ) {
    return { kind: "violation" };
  }
  if (incoming.revision < existing.revision) {
    return { kind: "stale" };
  }
  if (!allowedRoomMessageTransitions[existing.publicationStatus].has(incoming.publicationStatus)) {
    return { kind: "stale" };
  }
  return { kind: "accept", value: incoming };
}

function sameImmutableDeliveryIdentity(
  existing: RecipientDelivery,
  incoming: RecipientDelivery,
): boolean {
  return (
    incoming.deliveryId === existing.deliveryId &&
    incoming.messageId === existing.messageId &&
    (existing.roomId ?? null) === (incoming.roomId ?? null) &&
    (existing.recipientBotId ?? null) === (incoming.recipientBotId ?? null)
  );
}

function compareUnversionedDelivery(
  existing: RecipientDelivery,
  incoming: RecipientDelivery,
): number {
  if (incoming.messageRevision !== existing.messageRevision) {
    return incoming.messageRevision - existing.messageRevision;
  }
  const retryDelta = (incoming.retryCount ?? 0) - (existing.retryCount ?? 0);
  if (retryDelta !== 0) return retryDelta;
  if (incoming.updatedAt !== undefined && existing.updatedAt !== undefined) {
    return incoming.updatedAt.localeCompare(existing.updatedAt);
  }
  return 0;
}

function resolveRecipientDelivery(
  existing: RecipientDelivery,
  incoming: RecipientDelivery,
  allowEqualVersion: boolean,
): EntityMergeOutcome<RecipientDelivery> {
  if (!sameImmutableDeliveryIdentity(existing, incoming)) {
    return { kind: "violation" };
  }
  const existingRetry = existing.retryCount ?? 0;
  const incomingRetry = incoming.retryCount ?? 0;

  if (existing.version !== undefined && incoming.version !== undefined) {
    if (incoming.version < existing.version) return { kind: "stale" };
    if (incoming.version === existing.version) {
      if (!allowEqualVersion) return { kind: "stale" };
      if (incoming.messageRevision < existing.messageRevision || incomingRetry < existingRetry) {
        return { kind: "violation" };
      }
      return { kind: "accept", value: incoming };
    }
    if (incoming.messageRevision < existing.messageRevision || incomingRetry < existingRetry) {
      return { kind: "violation" };
    }
    // Server version is authoritative across all status transitions (e.g. native_accepted -> rejected).
    return { kind: "accept", value: incoming };
  }

  if (existing.version !== undefined || incoming.version !== undefined) {
    if (
      existing.version === undefined &&
      incoming.version !== undefined &&
      incoming.version >= existing.messageRevision &&
      incoming.messageRevision >= existing.messageRevision &&
      incomingRetry >= existingRetry
    ) {
      return { kind: "accept", value: incoming };
    }
    return { kind: "violation" };
  }

  const order = compareUnversionedDelivery(existing, incoming);
  if (order < 0) return { kind: "stale" };
  if (order === 0)
    return allowEqualVersion ? { kind: "accept", value: incoming } : { kind: "stale" };
  return { kind: "accept", value: incoming };
}

function applyRecipientDeliveryUpsert(
  state: DomainProjectionState,
  id: string,
  key: string,
  incoming: RecipientDelivery,
): DomainProjectionState | null {
  const watermark = state.watermarks[key] ?? 0;
  const existing = state.recipientDeliveries[id];
  if (existing !== undefined) {
    const outcome = resolveRecipientDelivery(existing, incoming, false);
    if (outcome.kind === "violation") return null;
    if (outcome.kind === "stale") return state;
  } else if (deliveryVersionOf(incoming) <= watermark) {
    return state;
  }
  if (incoming.version !== undefined && incoming.version <= watermark) {
    return state;
  }
  return {
    ...state,
    recipientDeliveries: { ...state.recipientDeliveries, [id]: incoming },
    watermarks: { ...state.watermarks, [key]: Math.max(watermark, deliveryVersionOf(incoming)) },
  };
}

function applyRoomMessageUpsert(
  state: DomainProjectionState,
  id: string,
  key: string,
  incoming: RoomMessage,
  version: number,
): DomainProjectionState | null {
  const existing = state.roomMessages[id];
  if (existing === undefined) {
    if (version <= (state.watermarks[key] ?? 0)) return state;
    return {
      ...state,
      roomMessages: { ...state.roomMessages, [id]: incoming },
      watermarks: { ...state.watermarks, [key]: version },
    };
  }
  const merged = mergeRoomMessage(existing, incoming);
  if (merged.kind === "violation") return null;
  if (version <= (state.watermarks[key] ?? 0) || merged.kind === "stale") return state;
  return {
    ...state,
    roomMessages: { ...state.roomMessages, [id]: merged.value },
    watermarks: { ...state.watermarks, [key]: version },
  };
}

type EntityTableKey = Exclude<
  keyof DomainProjectionState,
  "replaying" | "mattersRevision" | "cursor" | "pendingSnapshot" | "resync" | "watermarks"
>;

type UpsertFor<E extends DomainProjectionEntityType> = Extract<
  DomainProjectionUpsert,
  { readonly entity: E }
>;
type RemoveKeyFor<E extends DomainProjectionEntityType> = Extract<
  DomainProjectionKey,
  { readonly entity: E }
>;
type ValueFor<E extends DomainProjectionEntityType> = UpsertFor<E>["value"];

type DomainProjectionEntitySpec<E extends DomainProjectionEntityType> = {
  readonly table: EntityTableKey;
  readonly snapshotSelect: (page: DomainProjectionSnapshot) => readonly ValueFor<E>[] | undefined;
  readonly keyOfValue: (value: ValueFor<E>) => string;
  readonly keyOfRemove: (key: RemoveKeyFor<E>) => string;
  readonly versionOfUpsert: (upsert: UpsertFor<E>) => number;
  readonly snapshotVersion: ((value: ValueFor<E>) => number) | null;
  readonly mergeSnapshot?: (
    existing: ValueFor<E>,
    incoming: ValueFor<E>,
  ) => EntityMergeOutcome<ValueFor<E>>;
  readonly applyUpsert?: (
    state: DomainProjectionState,
    id: string,
    key: string,
    upsert: UpsertFor<E>,
  ) => DomainProjectionState | null;
  readonly afterChange?: (
    state: DomainProjectionState,
    id: string,
    change: Exclude<DomainProjectionChange, { kind: "invalidate" }>,
  ) => Partial<DomainProjectionState>;
};

const domainProjectionEntitySpecs = {
  execution_run: {
    table: "executionRuns",
    snapshotSelect: (page) => page.executionRuns,
    keyOfValue: (item) => item.run.id,
    keyOfRemove: (key) => key.runId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  bot: {
    table: "bots",
    snapshotSelect: (page) => page.bots,
    keyOfValue: (bot) => bot.botId,
    keyOfRemove: (key) => key.botId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
    afterChange: (state, id, change) => ({
      botReadiness: updateReadinessOnBotChange(state.botReadiness, id, change),
    }),
  },
  bot_readiness: {
    table: "botReadiness",
    snapshotSelect: (page) => page.botReadiness,
    keyOfValue: (entry) => entry.botId,
    keyOfRemove: (key) => key.botId,
    versionOfUpsert: (upsert) => upsert.version,
    snapshotVersion: null,
  },
  grant: {
    table: "grants",
    snapshotSelect: (page) => page.grants,
    keyOfValue: (grant) => grantKey(grant.botId, grant.projectId),
    keyOfRemove: (key) => grantKey(key.botId, key.projectId),
    versionOfUpsert: (upsert) => revisionOf(upsert.value),
    snapshotVersion: revisionOf,
  },
  conversation: {
    table: "conversations",
    snapshotSelect: (page) => page.conversations,
    keyOfValue: (conversation) => conversation.conversationId,
    keyOfRemove: (key) => key.conversationId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  binding: {
    table: "bindings",
    snapshotSelect: (page) => page.bindings,
    keyOfValue: (binding) => binding.bindingId,
    keyOfRemove: (key) => key.bindingId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  current_binding: {
    table: "currentBindings",
    snapshotSelect: (page) => page.currentBindings,
    keyOfValue: (binding) => currentBindingKey(binding.scope),
    keyOfRemove: (key) => currentBindingKey(key.scope),
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  managed_skill: {
    table: "managedSkills",
    snapshotSelect: (page) => page.managedSkills,
    keyOfValue: (item) => item.skillId,
    keyOfRemove: (key) => key.skillId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  skill_config: {
    table: "skillConfigs",
    snapshotSelect: (page) => page.skillConfigs,
    keyOfValue: (config) => skillConfigKey(config.botId, config.skillId),
    keyOfRemove: (key) => skillConfigKey(key.botId, key.skillId),
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  work_item: {
    table: "workItems",
    snapshotSelect: (page) => page.workItems,
    keyOfValue: (item) => item.workItemId,
    keyOfRemove: (key) => key.workItemId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  work_attempt: {
    table: "workAttempts",
    snapshotSelect: (page) => page.workAttempts,
    keyOfValue: (attempt) => attempt.attemptId,
    keyOfRemove: (key) => key.attemptId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  work_delivery: {
    table: "workDeliveries",
    snapshotSelect: (page) => page.workDeliveries,
    keyOfValue: (delivery) => delivery.deliveryId,
    keyOfRemove: (key) => key.deliveryId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  chapter_anchor: {
    table: "chapterAnchors",
    snapshotSelect: (page) => page.chapterAnchors,
    keyOfValue: (anchor) => anchor.anchorId,
    keyOfRemove: (key) => key.anchorId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  fork: {
    table: "forks",
    snapshotSelect: (page) => page.forks,
    keyOfValue: (fork) => fork.forkConversationId,
    keyOfRemove: (key) => key.forkConversationId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  conversation_read_state: {
    table: "conversationReadStates",
    snapshotSelect: (page) => page.conversationReadStates,
    keyOfValue: (readState) => readState.conversationId,
    keyOfRemove: (key) => key.conversationId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  room: {
    table: "rooms",
    snapshotSelect: (page) => page.rooms,
    keyOfValue: (room) => room.roomId,
    keyOfRemove: (key) => key.roomId,
    versionOfUpsert: (upsert) => revisionOf(upsert.value),
    snapshotVersion: revisionOf,
  },
  room_member: {
    table: "roomMembers",
    snapshotSelect: (page) => page.roomMembers,
    keyOfValue: (member) => roomMemberKey(member.roomId, member.botId),
    keyOfRemove: (key) => roomMemberKey(key.roomId, key.botId),
    versionOfUpsert: (upsert) => revisionOf(upsert.value),
    snapshotVersion: revisionOf,
  },
  room_message: {
    table: "roomMessages",
    snapshotSelect: (page) => page.roomMessages,
    keyOfValue: (message) => message.messageId,
    keyOfRemove: (key) => key.messageId,
    versionOfUpsert: (upsert) => revisionOf(upsert.value),
    snapshotVersion: revisionOf,
    mergeSnapshot: mergeRoomMessage,
    applyUpsert: (state, id, key, upsert) =>
      applyRoomMessageUpsert(state, id, key, upsert.value, revisionOf(upsert.value)),
  },
  recipient_delivery: {
    table: "recipientDeliveries",
    snapshotSelect: (page) => page.recipientDeliveries,
    keyOfValue: (delivery) => delivery.deliveryId,
    keyOfRemove: (key) => key.deliveryId,
    versionOfUpsert: (upsert) => deliveryVersionOf(upsert.value),
    snapshotVersion: deliveryVersionOf,
    mergeSnapshot: (existing, incoming) => resolveRecipientDelivery(existing, incoming, true),
    applyUpsert: (state, id, key, upsert) =>
      applyRecipientDeliveryUpsert(state, id, key, upsert.value),
  },
  project_grant_request: {
    table: "projectGrantRequests",
    snapshotSelect: (page) => page.projectGrantRequests,
    keyOfValue: (request) => request.requestId,
    keyOfRemove: (key) => key.requestId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
  automation_report: {
    table: "automationReports",
    snapshotSelect: (page) => page.automationReports,
    keyOfValue: (report) => report.reportId,
    keyOfRemove: (key) => key.reportId,
    versionOfUpsert: (upsert) => versionOf(upsert.value),
    snapshotVersion: versionOf,
  },
} satisfies { readonly [E in DomainProjectionEntityType]: DomainProjectionEntitySpec<E> };

const DOMAIN_PROJECTION_ENTITY_TYPES = Object.keys(
  domainProjectionEntitySpecs,
) as ReadonlyArray<DomainProjectionEntityType>;

function getEntitySpec<E extends DomainProjectionEntityType>(
  entityType: E,
): DomainProjectionEntitySpec<E> {
  if (!Object.hasOwn(domainProjectionEntitySpecs, entityType)) {
    throw new Error(`Unhandled domain projection entity: ${String(entityType)}`);
  }
  return domainProjectionEntitySpecs[entityType] as DomainProjectionEntitySpec<E>;
}

function replaceWithSnapshot(
  cursor: ProjectionCursor,
  pages: readonly DomainProjectionSnapshot[],
): DomainProjectionState | null {
  const watermarks: Record<string, number> = {};
  let protocolError = false;
  const tables: Record<string, Readonly<Record<string, unknown>>> = {};

  for (const entity of DOMAIN_PROJECTION_ENTITY_TYPES) {
    const spec = getEntitySpec(entity) as DomainProjectionEntitySpec<DomainProjectionEntityType>;
    const result = new Map<string, unknown>();
    for (const page of pages) {
      const items = spec.snapshotSelect(page);
      if (!items) continue;
      for (const item of items) {
        const key = spec.keyOfValue(item as never);
        const existing = result.get(key);
        if (existing !== undefined) {
          if (spec.mergeSnapshot) {
            const merged = spec.mergeSnapshot(existing as never, item as never);
            if (merged.kind === "violation") {
              protocolError = true;
            } else if (merged.kind === "accept") {
              result.set(key, merged.value);
            }
            continue;
          }
          if (
            spec.snapshotVersion &&
            spec.snapshotVersion(item as never) < spec.snapshotVersion(existing as never)
          ) {
            continue;
          }
        }
        result.set(key, item);
      }
    }
    // Watermark the final winner, not a later stale duplicate from another page.
    if (spec.snapshotVersion) {
      for (const [key, record] of result) {
        watermarks[watermarkKey(entity, key)] = spec.snapshotVersion(record as never);
      }
    }
    tables[spec.table] = Object.fromEntries(result);
  }

  if (protocolError) return null;
  return {
    ...(tables as unknown as Pick<DomainProjectionState, EntityTableKey>),
    mattersRevision: cursor.sequence,
    cursor,
    pendingSnapshot: null,
    resync: null,
    replaying: false,
    watermarks,
  };
}

function applyChange(
  state: DomainProjectionState,
  change: Exclude<DomainProjectionChange, { kind: "invalidate" }>,
): DomainProjectionState | null {
  const entityType = change.kind === "upsert" ? change.entity.entity : change.key.entity;
  const spec = getEntitySpec(entityType) as DomainProjectionEntitySpec<typeof entityType>;
  const id =
    change.kind === "upsert"
      ? spec.keyOfValue(change.entity.value as never)
      : spec.keyOfRemove(change.key as never);
  const key = watermarkKey(entityType, id);

  if (change.kind === "upsert" && spec.applyUpsert !== undefined) {
    return spec.applyUpsert(state, id, key, change.entity as never);
  }

  const version =
    change.kind === "upsert" ? spec.versionOfUpsert(change.entity as never) : change.version;
  if (version <= (state.watermarks[key] ?? 0)) return state;

  const records =
    change.kind === "upsert"
      ? { ...state[spec.table], [id]: change.entity.value }
      : { ...state[spec.table] };
  if (change.kind === "remove") delete (records as Record<string, unknown>)[id];
  return {
    ...state,
    [spec.table]: records,
    ...(spec.afterChange ? spec.afterChange(state, id, change) : {}),
    watermarks: { ...state.watermarks, [key]: version },
  };
}

function revisionOf(entity: { readonly revision: number }): number {
  return entity.revision;
}

function deliveryVersionOf(delivery: RecipientDelivery): number {
  return delivery.version ?? delivery.messageRevision;
}

function versionOf(entity: { readonly version: number }): number {
  return entity.version;
}

function watermarkKey(entity: string, id: string): string {
  return `${entity}:${id}`;
}
