import {
  DomainProjectionStreamItem,
  type DomainProjectionChange,
  type DomainProjectionKey,
  type DomainProjectionSnapshot,
  type DomainProjectionSubscribeRequest,
  type ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import type {
  Bot,
  BotProjectGrant,
  Conversation,
  CurrentBindingScope,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "@exodus/contracts/protocol/identity";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import type { AutomationReportProjection } from "@exodus/contracts/automation";
import type { BotModelReadiness, BotSkillConfig } from "@exodus/contracts/bot";
import type {
  ChapterAnchorProjection,
  ConversationReadState,
  ForkProjection,
  RecipientDelivery,
  Room,
  RoomMember,
  RoomMessage,
  RoomMessagePublicationStatus,
} from "@exodus/contracts/conversation";
import type {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";
import * as Schema from "effect/Schema";

const isDomainProjectionStreamItem = Schema.is(DomainProjectionStreamItem);

type DomainProjectionUpsert = Extract<DomainProjectionChange, { kind: "upsert" }>["entity"];
type SnapshotPage = Extract<DomainProjectionStreamItem, { kind: "snapshot" }>;
type PendingSnapshot = {
  readonly page: SnapshotPage;
  readonly previous: PendingSnapshot | null;
};

export interface DomainProjectionState {
  readonly cursor: ProjectionCursor | null;
  readonly pendingSnapshot: PendingSnapshot | null;
  readonly resync: null | {
    readonly reason: "cursor_expired" | "stream_changed" | "gap";
  };
  readonly bots: Readonly<Record<string, Bot>>;
  readonly botReadiness: Readonly<Record<string, BotModelReadiness>>;
  readonly grants: Readonly<Record<string, BotProjectGrant>>;
  readonly conversations: Readonly<Record<string, Conversation>>;
  readonly bindings: Readonly<Record<string, ExecutionBindingProjection>>;
  readonly currentBindings: Readonly<Record<string, CurrentExecutionBinding>>;
  readonly skillConfigs: Readonly<Record<string, BotSkillConfig>>;
  readonly workItems: Readonly<Record<string, WorkItemProjection>>;
  readonly workAttempts: Readonly<Record<string, WorkAttemptProjection>>;
  readonly workDeliveries: Readonly<Record<string, WorkDeliveryProjection>>;
  readonly chapterAnchors: Readonly<Record<string, ChapterAnchorProjection>>;
  readonly forks: Readonly<Record<string, ForkProjection>>;
  readonly conversationReadStates: Readonly<Record<string, ConversationReadState>>;
  readonly rooms: Readonly<Record<string, Room>>;
  readonly roomMembers: Readonly<Record<string, RoomMember>>;
  readonly roomMessages: Readonly<Record<string, RoomMessage>>;
  readonly recipientDeliveries: Readonly<Record<string, RecipientDelivery>>;
  readonly projectGrantRequests: Readonly<Record<string, ProjectGrantRequest>>;
  readonly automationReports: Readonly<Record<string, AutomationReportProjection>>;
  /** Highest applied entity version or tombstone, so a later stale event cannot regress state. */
  readonly watermarks: Readonly<Record<string, number>>;
}

export const emptyDomainProjectionState: DomainProjectionState = {
  cursor: null,
  pendingSnapshot: null,
  resync: null,
  bots: {},
  botReadiness: {},
  grants: {},
  conversations: {},
  bindings: {},
  currentBindings: {},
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

export function applyDomainProjectionStreamItem(
  state: DomainProjectionState,
  item: DomainProjectionStreamItem,
): DomainProjectionState {
  if (!isDomainProjectionStreamItem(item)) {
    return requireSnapshot(state, "gap");
  }
  switch (item.kind) {
    case "snapshot":
      return applySnapshotPage(state, item);
    case "snapshot_required":
      return requireSnapshot(state, item.reason);
    case "synchronized":
      return adoptCursor(state, item.cursor);
    case "delta":
      return applyDelta(state, item.delta.cursor, item.delta.event.change);
  }
}

export function currentBindingKey(scope: CurrentBindingScope): string {
  return JSON.stringify(
    scope.kind === "conversation"
      ? [scope.kind, scope.conversationId]
      : [scope.kind, scope.roomId, scope.botId, scope.scopeProjectId],
  );
}

export function grantKey(botId: string, projectId: string): string {
  return JSON.stringify([botId, projectId]);
}

export function skillConfigKey(botId: string, skillId: string): string {
  return JSON.stringify([botId, skillId]);
}

export function roomMemberKey(roomId: string, botId: string): string {
  return JSON.stringify([roomId, botId]);
}

function requireSnapshot(
  state: DomainProjectionState,
  reason: NonNullable<DomainProjectionState["resync"]>["reason"],
): DomainProjectionState {
  return state.resync?.reason === reason && state.pendingSnapshot === null
    ? state
    : { ...state, pendingSnapshot: null, resync: { reason } };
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
  if (previous === null) {
    return replaceWithSnapshot(page.snapshot) ?? requireSnapshot(state, "gap");
  }

  const pages = [page.snapshot];
  for (
    let pending: PendingSnapshot | null = previous;
    pending !== null;
    pending = pending.previous
  ) {
    pages.push(pending.page.snapshot);
  }
  pages.reverse();
  return (
    replaceWithSnapshot({
      cursor,
      bots: pages.flatMap((snapshot) => snapshot.bots),
      grants: pages.flatMap((snapshot) => snapshot.grants),
      conversations: pages.flatMap((snapshot) => snapshot.conversations),
      bindings: pages.flatMap((snapshot) => snapshot.bindings),
      currentBindings: pages.flatMap((snapshot) => snapshot.currentBindings),
      skillConfigs: pages.flatMap((snapshot) => snapshot.skillConfigs ?? []),
      botReadiness: pages.flatMap((snapshot) => snapshot.botReadiness ?? []),
      workItems: pages.flatMap((snapshot) => snapshot.workItems ?? []),
      workAttempts: pages.flatMap((snapshot) => snapshot.workAttempts ?? []),
      workDeliveries: pages.flatMap((snapshot) => snapshot.workDeliveries ?? []),
      chapterAnchors: pages.flatMap((snapshot) => snapshot.chapterAnchors ?? []),
      forks: pages.flatMap((snapshot) => snapshot.forks ?? []),
      conversationReadStates: pages.flatMap((snapshot) => snapshot.conversationReadStates ?? []),
      rooms: pages.flatMap((snapshot) => snapshot.rooms ?? []),
      roomMembers: pages.flatMap((snapshot) => snapshot.roomMembers ?? []),
      roomMessages: pages.flatMap((snapshot) => snapshot.roomMessages ?? []),
      recipientDeliveries: pages.flatMap((snapshot) => snapshot.recipientDeliveries ?? []),
      projectGrantRequests: pages.flatMap((snapshot) => snapshot.projectGrantRequests ?? []),
      automationReports: pages.flatMap((snapshot) => snapshot.automationReports ?? []),
    }) ?? requireSnapshot(state, "gap")
  );
}

function replaceWithSnapshot(snapshot: DomainProjectionSnapshot): DomainProjectionState | null {
  let protocolError = false;
  const bots = indexBy(snapshot.bots, (bot) => bot.botId, versionOf);
  const botReadinessEntries = snapshot.botReadiness ?? [];
  const botReadiness = Object.fromEntries(botReadinessEntries.map((entry) => [entry.botId, entry]));
  const grants = indexBy(
    snapshot.grants,
    (grant) => grantKey(grant.botId, grant.projectId),
    revisionOf,
  );
  const conversations = indexBy(
    snapshot.conversations,
    (conversation) => conversation.conversationId,
    versionOf,
  );
  const bindings = indexBy(snapshot.bindings, (binding) => binding.bindingId, versionOf);
  const currentBindings = indexBy(
    snapshot.currentBindings,
    (binding) => currentBindingKey(binding.scope),
    versionOf,
  );
  const skillConfigs = indexBy(
    snapshot.skillConfigs ?? [],
    (config) => skillConfigKey(config.botId, config.skillId),
    versionOf,
  );
  const workItems = indexBy(snapshot.workItems ?? [], (item) => item.workItemId, versionOf);
  const workAttempts = indexBy(
    snapshot.workAttempts ?? [],
    (attempt) => attempt.attemptId,
    versionOf,
  );
  const workDeliveries = indexBy(
    snapshot.workDeliveries ?? [],
    (delivery) => delivery.deliveryId,
    versionOf,
  );
  const chapterAnchors = indexBy(
    snapshot.chapterAnchors ?? [],
    (anchor) => anchor.anchorId,
    versionOf,
  );
  const forks = indexBy(snapshot.forks ?? [], (fork) => fork.forkConversationId, versionOf);
  const conversationReadStates = indexBy(
    snapshot.conversationReadStates ?? [],
    (readState) => readState.conversationId,
    versionOf,
  );
  const rooms = indexBy(snapshot.rooms ?? [], (room) => room.roomId, revisionOf);
  const roomMembers = indexBy(
    snapshot.roomMembers ?? [],
    (member) => roomMemberKey(member.roomId, member.botId),
    revisionOf,
  );
  const roomMessages = indexBy(
    snapshot.roomMessages ?? [],
    (message) => message.messageId,
    revisionOf,
    (existing, incoming) => {
      const merged = mergeRoomMessage(existing, incoming);
      if (merged.kind === "violation") {
        protocolError = true;
        return existing;
      }
      return merged.kind === "accept" ? merged.value : existing;
    },
  );
  const recipientDeliveries = indexBy(
    snapshot.recipientDeliveries ?? [],
    (delivery) => delivery.deliveryId,
    deliveryVersionOf,
    (existing, incoming) => {
      const merged = resolveRecipientDelivery(existing, incoming, true);
      if (merged.kind === "violation") {
        protocolError = true;
        return existing;
      }
      return merged.kind === "accept" ? merged.value : existing;
    },
  );
  const projectGrantRequests = indexBy(
    snapshot.projectGrantRequests ?? [],
    (request) => request.requestId,
    versionOf,
  );
  const automationReports = indexBy(
    snapshot.automationReports ?? [],
    (report) => report.reportId,
    versionOf,
  );
  if (protocolError) return null;
  return {
    cursor: snapshot.cursor,
    pendingSnapshot: null,
    resync: null,
    bots,
    botReadiness,
    grants,
    conversations,
    bindings,
    currentBindings,
    skillConfigs,
    workItems,
    workAttempts,
    workDeliveries,
    chapterAnchors,
    forks,
    conversationReadStates,
    rooms,
    roomMembers,
    roomMessages,
    recipientDeliveries,
    projectGrantRequests,
    automationReports,
    watermarks: {
      ...watermarkMap("bot", bots, versionOf),
      ...watermarkMap("grant", grants, revisionOf),
      ...watermarkMap("conversation", conversations, versionOf),
      ...watermarkMap("binding", bindings, versionOf),
      ...watermarkMap("current_binding", currentBindings, versionOf),
      ...watermarkMap("skill_config", skillConfigs, versionOf),
      ...watermarkMap("work_item", workItems, versionOf),
      ...watermarkMap("work_attempt", workAttempts, versionOf),
      ...watermarkMap("work_delivery", workDeliveries, versionOf),
      ...watermarkMap("chapter_anchor", chapterAnchors, versionOf),
      ...watermarkMap("fork", forks, versionOf),
      ...watermarkMap("conversation_read_state", conversationReadStates, versionOf),
      ...watermarkMap("room", rooms, revisionOf),
      ...watermarkMap("room_member", roomMembers, revisionOf),
      ...watermarkMap("room_message", roomMessages, revisionOf),
      ...watermarkMap("recipient_delivery", recipientDeliveries, deliveryVersionOf),
      ...watermarkMap("project_grant_request", projectGrantRequests, versionOf),
      ...watermarkMap("automation_report", automationReports, versionOf),
    },
  };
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
  if (next === null) return requireSnapshot(state, "gap");
  return { ...next, cursor };
}

function updateReadinessOnBotChange(
  botReadiness: Readonly<Record<string, BotModelReadiness>>,
  id: string,
  change: DomainProjectionChange,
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

function applyChange(
  state: DomainProjectionState,
  change: DomainProjectionChange,
): DomainProjectionState | null {
  const entity = change.kind === "upsert" ? change.entity : change.key;
  const id = entityKey(entity);
  const key = watermarkKey(entity.entity, id);
  if (change.kind === "upsert" && change.entity.entity === "recipient_delivery") {
    return applyRecipientDeliveryUpsert(state, id, key, change.entity.value);
  }
  const version = change.kind === "upsert" ? upsertVersion(change.entity) : change.version;
  if (change.kind === "upsert" && change.entity.entity === "room_message") {
    const existing = state.roomMessages[id];
    if (existing !== undefined) {
      const merged = mergeRoomMessage(existing, change.entity.value);
      if (merged.kind === "violation") return null;
      if (version <= (state.watermarks[key] ?? 0) || merged.kind === "stale") return state;
      return {
        ...state,
        roomMessages: { ...state.roomMessages, [id]: merged.value },
        watermarks: { ...state.watermarks, [key]: version },
      };
    }
  }
  if (version <= (state.watermarks[key] ?? 0)) return state;

  const upsertValue = change.kind === "upsert" ? change.entity.value : undefined;
  const table = projectionTables[entity.entity];
  const records =
    change.kind === "upsert" ? { ...state[table], [id]: upsertValue } : { ...state[table] };
  if (change.kind === "remove") delete records[id];
  return {
    ...state,
    [table]: records,
    ...(entity.entity === "bot"
      ? { botReadiness: updateReadinessOnBotChange(state.botReadiness, id, change) }
      : {}),
    watermarks: { ...state.watermarks, [key]: version },
  };
}

const projectionTables = {
  bot: "bots",
  bot_readiness: "botReadiness",
  grant: "grants",
  conversation: "conversations",
  binding: "bindings",
  current_binding: "currentBindings",
  skill_config: "skillConfigs",
  work_item: "workItems",
  work_attempt: "workAttempts",
  work_delivery: "workDeliveries",
  chapter_anchor: "chapterAnchors",
  fork: "forks",
  conversation_read_state: "conversationReadStates",
  room: "rooms",
  room_member: "roomMembers",
  room_message: "roomMessages",
  recipient_delivery: "recipientDeliveries",
  project_grant_request: "projectGrantRequests",
  automation_report: "automationReports",
} as const;

function entityKey(entity: DomainProjectionUpsert | DomainProjectionKey): string {
  switch (entity.entity) {
    case "bot":
    case "bot_readiness":
      return ("value" in entity ? entity.value : entity).botId;
    case "grant": {
      const { botId, projectId } = "value" in entity ? entity.value : entity;
      return grantKey(botId, projectId);
    }
    case "conversation":
      return ("value" in entity ? entity.value : entity).conversationId;
    case "binding":
      return ("value" in entity ? entity.value : entity).bindingId;
    case "current_binding":
      return currentBindingKey(("value" in entity ? entity.value : entity).scope);
    case "skill_config": {
      const { botId, skillId } = "value" in entity ? entity.value : entity;
      return skillConfigKey(botId, skillId);
    }
    case "work_item":
      return ("value" in entity ? entity.value : entity).workItemId;
    case "work_attempt":
      return ("value" in entity ? entity.value : entity).attemptId;
    case "work_delivery":
      return ("value" in entity ? entity.value : entity).deliveryId;
    case "chapter_anchor":
      return ("value" in entity ? entity.value : entity).anchorId;
    case "fork":
      return ("value" in entity ? entity.value : entity).forkConversationId;
    case "conversation_read_state":
      return ("value" in entity ? entity.value : entity).conversationId;
    case "room":
      return ("value" in entity ? entity.value : entity).roomId;
    case "room_member": {
      const { roomId, botId } = "value" in entity ? entity.value : entity;
      return roomMemberKey(roomId, botId);
    }
    case "room_message":
      return ("value" in entity ? entity.value : entity).messageId;
    case "recipient_delivery":
      return ("value" in entity ? entity.value : entity).deliveryId;
    case "project_grant_request":
      return ("value" in entity ? entity.value : entity).requestId;
    case "automation_report":
      return ("value" in entity ? entity.value : entity).reportId;
  }
}

function upsertVersion(entity: DomainProjectionUpsert): number {
  switch (entity.entity) {
    case "bot_readiness":
      return entity.version;
    case "grant":
    case "room":
    case "room_member":
    case "room_message":
      return entity.value.revision;
    case "recipient_delivery":
      return deliveryVersionOf(entity.value);
    default:
      return entity.value.version;
  }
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

function watermarkMap<T>(
  entity: string,
  records: Readonly<Record<string, T>>,
  versionOfRecord: (record: T) => number,
): Record<string, number> {
  const watermarks: Record<string, number> = {};
  for (const [id, record] of Object.entries(records)) {
    watermarks[watermarkKey(entity, id)] = versionOfRecord(record);
  }
  return watermarks;
}

function indexBy<T>(
  items: ReadonlyArray<T>,
  keyOf: (item: T) => string,
  versionOfItem: (item: T) => number,
  merge?: (existing: T, incoming: T) => T,
): Readonly<Record<string, T>> {
  const result = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    const existing = result.get(key);
    if (existing === undefined) {
      result.set(key, item);
      continue;
    }
    if (merge !== undefined) {
      result.set(key, merge(existing, item));
      continue;
    }
    if (versionOfItem(item) >= versionOfItem(existing)) result.set(key, item);
  }
  return Object.fromEntries(result);
}
