import type {
  Bot,
  BotModelReadiness,
  BotProjectGrant,
  BotSkillConfig,
  ChapterAnchorProjection,
  Conversation,
  CurrentBindingScope,
  CurrentExecutionBinding,
  DomainProjectionChange,
  DomainProjectionKey,
  DomainProjectionSnapshot,
  DomainProjectionStreamItem,
  DomainProjectionSubscribeRequest,
  ExecutionBindingProjection,
  ForkProjection,
  ProjectionCursor,
  RecipientDelivery,
  RecipientDeliveryStatus,
  Room,
  RoomMember,
  RoomMessage,
  RoomMessagePublicationStatus,
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/exodus";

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
  readonly rooms: Readonly<Record<string, Room>>;
  readonly roomMembers: Readonly<Record<string, RoomMember>>;
  readonly roomMessages: Readonly<Record<string, RoomMessage>>;
  readonly recipientDeliveries: Readonly<Record<string, RecipientDelivery>>;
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
  rooms: {},
  roomMembers: {},
  roomMessages: {},
  recipientDeliveries: {},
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
  if (previous === null) return replaceWithSnapshot(page.snapshot);

  const pages = [page.snapshot];
  for (
    let pending: PendingSnapshot | null = previous;
    pending !== null;
    pending = pending.previous
  ) {
    pages.push(pending.page.snapshot);
  }
  pages.reverse();
  return replaceWithSnapshot({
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
    rooms: pages.flatMap((snapshot) => snapshot.rooms ?? []),
    roomMembers: pages.flatMap((snapshot) => snapshot.roomMembers ?? []),
    roomMessages: pages.flatMap((snapshot) => snapshot.roomMessages ?? []),
    recipientDeliveries: pages.flatMap((snapshot) => snapshot.recipientDeliveries ?? []),
  });
}

function replaceWithSnapshot(snapshot: DomainProjectionSnapshot): DomainProjectionState {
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
    mergeRoomMessage,
  );
  const recipientDeliveries = indexBy(
    snapshot.recipientDeliveries ?? [],
    (delivery) => delivery.deliveryId,
    deliveryVersionOf,
    mergeRecipientDelivery,
  );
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
    rooms,
    roomMembers,
    roomMessages,
    recipientDeliveries,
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
      ...watermarkMap("room", rooms, revisionOf),
      ...watermarkMap("room_member", roomMembers, revisionOf),
      ...watermarkMap("room_message", roomMessages, revisionOf),
      ...watermarkMap("recipient_delivery", recipientDeliveries, deliveryVersionOf),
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
  if (cursor.sequence <= state.cursor.sequence) return state;
  return { ...applyChange(state, change), cursor };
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

const allowedDeliveryTransitions: Record<
  RecipientDeliveryStatus,
  ReadonlySet<RecipientDeliveryStatus>
> = {
  accepted: new Set(["dispatching", "native_accepted", "rejected", "unknown", "cancelled"]),
  dispatching: new Set(["native_accepted", "rejected", "unknown", "cancelled"]),
  unknown: new Set(["native_accepted", "rejected", "cancelled"]),
  native_accepted: new Set(["cancelled"]),
  rejected: new Set(["accepted", "dispatching", "cancelled"]),
  cancelled: new Set(),
};

function mergeRoomMessage(existing: RoomMessage, incoming: RoomMessage): RoomMessage {
  if (incoming.roomId !== existing.roomId || incoming.revision < existing.revision) {
    return existing;
  }
  if (!allowedRoomMessageTransitions[existing.publicationStatus].has(incoming.publicationStatus)) {
    return existing;
  }
  return incoming.seq === existing.seq ? incoming : { ...incoming, seq: existing.seq };
}

function shouldAcceptRecipientDelivery(
  existing: RecipientDelivery,
  incoming: RecipientDelivery,
  allowEqualVersion: boolean,
): boolean {
  if (incoming.messageId !== existing.messageId) return false;
  if (
    incoming.roomId !== undefined &&
    existing.roomId !== undefined &&
    incoming.roomId !== existing.roomId
  ) {
    return false;
  }
  if (
    incoming.recipientBotId !== undefined &&
    existing.recipientBotId !== undefined &&
    incoming.recipientBotId !== existing.recipientBotId
  ) {
    return false;
  }
  const existingRetry = existing.retryCount ?? 0;
  const incomingRetry = incoming.retryCount ?? 0;
  if (incomingRetry < existingRetry || incoming.messageRevision < existing.messageRevision) {
    return false;
  }
  const statusValid =
    existing.status === incoming.status ||
    incomingRetry > existingRetry ||
    allowedDeliveryTransitions[existing.status].has(incoming.status);

  if (existing.version !== undefined && incoming.version !== undefined) {
    if (incoming.version < existing.version) return false;
    if (incoming.version === existing.version) return allowEqualVersion && statusValid;
    return statusValid;
  }
  if (existing.version !== undefined) return false;
  if (incoming.version !== undefined) {
    return incoming.version >= existing.messageRevision && statusValid;
  }
  if (incoming.messageRevision > existing.messageRevision || incomingRetry > existingRetry) {
    return true;
  }
  return allowedDeliveryTransitions[existing.status].has(incoming.status);
}

function mergeRecipientDelivery(
  existing: RecipientDelivery,
  incoming: RecipientDelivery,
): RecipientDelivery {
  return shouldAcceptRecipientDelivery(existing, incoming, true) ? incoming : existing;
}

function applyRecipientDeliveryUpsert(
  state: DomainProjectionState,
  id: string,
  key: string,
  incoming: RecipientDelivery,
): DomainProjectionState {
  const watermark = state.watermarks[key] ?? 0;
  const existing = state.recipientDeliveries[id];
  if (incoming.version !== undefined) {
    if (incoming.version <= watermark) return state;
    if (existing !== undefined && !shouldAcceptRecipientDelivery(existing, incoming, false)) {
      return state;
    }
  } else if (existing === undefined) {
    if (incoming.messageRevision <= watermark) return state;
  } else if (!shouldAcceptRecipientDelivery(existing, incoming, false)) {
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
): DomainProjectionState {
  const entity = change.kind === "upsert" ? change.entity : change.key;
  const id = entityKey(entity);
  const key = watermarkKey(entity.entity, id);
  if (change.kind === "upsert" && change.entity.entity === "recipient_delivery") {
    return applyRecipientDeliveryUpsert(state, id, key, change.entity.value);
  }
  const version = change.kind === "upsert" ? upsertVersion(change.entity) : change.version;
  if (version <= (state.watermarks[key] ?? 0)) return state;

  let upsertValue = change.kind === "upsert" ? change.entity.value : undefined;
  if (change.kind === "upsert" && change.entity.entity === "room_message") {
    const existing = state.roomMessages[id];
    if (existing !== undefined) {
      const merged = mergeRoomMessage(existing, change.entity.value);
      if (merged === existing) return state;
      upsertValue = merged;
    }
  }

  const table = projectionTables[entity.entity];
  const records =
    change.kind === "upsert" ? { ...state[table], [id]: upsertValue } : { ...state[table] };
  if (change.kind === "remove") delete records[id];
  const botReadiness =
    entity.entity === "bot"
      ? updateReadinessOnBotChange(state.botReadiness, id, change)
      : state.botReadiness;
  return {
    ...state,
    [table]: records,
    botReadiness,
    watermarks: { ...state.watermarks, [key]: version },
  };
}

const projectionTables = {
  bot: "bots",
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
  room: "rooms",
  room_member: "roomMembers",
  room_message: "roomMessages",
  recipient_delivery: "recipientDeliveries",
} as const;

function entityKey(entity: DomainProjectionUpsert | DomainProjectionKey): string {
  switch (entity.entity) {
    case "bot":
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
  }
}

function upsertVersion(entity: DomainProjectionUpsert): number {
  switch (entity.entity) {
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
