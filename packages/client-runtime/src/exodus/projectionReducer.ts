import type {
  Bot,
  BotProjectGrant,
  Conversation,
  CurrentBindingScope,
  CurrentExecutionBinding,
  DomainProjectionChange,
  DomainProjectionKey,
  DomainProjectionSnapshot,
  DomainProjectionStreamItem,
  DomainProjectionSubscribeRequest,
  ExecutionBindingProjection,
  ProjectionCursor,
} from "@t3tools/contracts/exodus";

type DomainProjectionUpsert = Extract<DomainProjectionChange, { kind: "upsert" }>["entity"];

export interface DomainProjectionState {
  readonly cursor: ProjectionCursor | null;
  readonly resync: null | {
    readonly reason: "cursor_expired" | "stream_changed" | "gap";
  };
  readonly bots: Readonly<Record<string, Bot>>;
  readonly grants: Readonly<Record<string, BotProjectGrant>>;
  readonly conversations: Readonly<Record<string, Conversation>>;
  readonly bindings: Readonly<Record<string, ExecutionBindingProjection>>;
  readonly currentBindings: Readonly<Record<string, CurrentExecutionBinding>>;
  /** Highest applied entity version or tombstone, so a later stale event cannot regress state. */
  readonly watermarks: Readonly<Record<string, number>>;
}

export const emptyDomainProjectionState: DomainProjectionState = {
  cursor: null,
  resync: null,
  bots: {},
  grants: {},
  conversations: {},
  bindings: {},
  currentBindings: {},
  watermarks: {},
};

export function domainProjectionSubscribeRequest(
  state: DomainProjectionState,
): DomainProjectionSubscribeRequest {
  return { after: state.resync !== null || state.cursor === null ? null : state.cursor };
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
      return replaceWithSnapshot(item.snapshot);
    case "snapshot_required":
      return { ...state, resync: { reason: item.reason } };
    case "synchronized":
      return adoptCursor(state, item.cursor);
    case "delta":
      return applyDelta(state, item.delta.cursor, item.delta.event.change);
  }
}

export function currentBindingKey(scope: CurrentBindingScope): string {
  if (scope.kind === "conversation") return `conversation:${scope.conversationId}`;
  const project = scope.scopeProjectId ?? "";
  return `room_member:${scope.roomId}:${scope.botId}:${project}`;
}

export function grantKey(botId: string, projectId: string): string {
  return `${botId}:${projectId}`;
}

function replaceWithSnapshot(snapshot: DomainProjectionSnapshot): DomainProjectionState {
  const bots = indexBy(snapshot.bots, (bot) => bot.botId, versionOf);
  const grants = indexBy(
    snapshot.grants,
    (grant) => grantKey(grant.botId, grant.projectId),
    (grant) => grant.revision,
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
  return {
    cursor: snapshot.cursor,
    resync: null,
    bots,
    grants,
    conversations,
    bindings,
    currentBindings,
    watermarks: {
      ...watermarkMap("bot", bots, versionOf),
      ...watermarkMap("grant", grants, (grant) => grant.revision),
      ...watermarkMap("conversation", conversations, versionOf),
      ...watermarkMap("binding", bindings, versionOf),
      ...watermarkMap("current_binding", currentBindings, versionOf),
    },
  };
}

function adoptCursor(
  state: DomainProjectionState,
  cursor: ProjectionCursor,
): DomainProjectionState {
  if (state.resync !== null) return state;
  if (state.cursor !== null && state.cursor.streamId !== cursor.streamId) {
    return { ...state, resync: { reason: "stream_changed" } };
  }
  if (state.cursor !== null && cursor.sequence <= state.cursor.sequence) return state;
  return { ...state, cursor };
}

function applyDelta(
  state: DomainProjectionState,
  cursor: ProjectionCursor,
  change: DomainProjectionChange,
): DomainProjectionState {
  if (state.resync !== null) return state;
  if (state.cursor === null) return { ...state, resync: { reason: "gap" } };
  if (state.cursor.streamId !== cursor.streamId) {
    return { ...state, resync: { reason: "stream_changed" } };
  }
  if (cursor.sequence <= state.cursor.sequence) return state;
  return { ...applyChange(state, change), cursor };
}

function applyChange(
  state: DomainProjectionState,
  change: DomainProjectionChange,
): DomainProjectionState {
  if (change.kind === "upsert") return applyUpsert(state, change.entity);
  return applyRemove(state, change.key, change.version);
}

function applyUpsert(
  state: DomainProjectionState,
  entity: DomainProjectionUpsert,
): DomainProjectionState {
  const key = upsertWatermarkKey(entity);
  const version = upsertVersion(entity);
  const seen = state.watermarks[key] ?? 0;
  if (version <= seen) return state;
  const watermarks = { ...state.watermarks, [key]: version };
  switch (entity.entity) {
    case "bot":
      return { ...state, watermarks, bots: { ...state.bots, [entity.value.botId]: entity.value } };
    case "grant":
      return {
        ...state,
        watermarks,
        grants: {
          ...state.grants,
          [grantKey(entity.value.botId, entity.value.projectId)]: entity.value,
        },
      };
    case "conversation":
      return {
        ...state,
        watermarks,
        conversations: { ...state.conversations, [entity.value.conversationId]: entity.value },
      };
    case "binding":
      return {
        ...state,
        watermarks,
        bindings: { ...state.bindings, [entity.value.bindingId]: entity.value },
      };
    case "current_binding":
      return {
        ...state,
        watermarks,
        currentBindings: {
          ...state.currentBindings,
          [currentBindingKey(entity.value.scope)]: entity.value,
        },
      };
  }
}

function applyRemove(
  state: DomainProjectionState,
  key: DomainProjectionKey,
  version: number,
): DomainProjectionState {
  const watermarkKey = removeWatermarkKey(key);
  const seen = state.watermarks[watermarkKey] ?? 0;
  if (version <= seen) return state;
  const watermarks = { ...state.watermarks, [watermarkKey]: version };
  switch (key.entity) {
    case "bot":
      return { ...state, watermarks, bots: omit(state.bots, key.botId) };
    case "grant":
      return {
        ...state,
        watermarks,
        grants: omit(state.grants, grantKey(key.botId, key.projectId)),
      };
    case "conversation":
      return { ...state, watermarks, conversations: omit(state.conversations, key.conversationId) };
    case "binding":
      return { ...state, watermarks, bindings: omit(state.bindings, key.bindingId) };
    case "current_binding":
      return {
        ...state,
        watermarks,
        currentBindings: omit(state.currentBindings, currentBindingKey(key.scope)),
      };
  }
}

function upsertWatermarkKey(entity: DomainProjectionUpsert): string {
  switch (entity.entity) {
    case "bot":
      return watermarkKey("bot", entity.value.botId);
    case "grant":
      return watermarkKey("grant", grantKey(entity.value.botId, entity.value.projectId));
    case "conversation":
      return watermarkKey("conversation", entity.value.conversationId);
    case "binding":
      return watermarkKey("binding", entity.value.bindingId);
    case "current_binding":
      return watermarkKey("current_binding", currentBindingKey(entity.value.scope));
  }
}

function removeWatermarkKey(key: DomainProjectionKey): string {
  switch (key.entity) {
    case "bot":
      return watermarkKey("bot", key.botId);
    case "grant":
      return watermarkKey("grant", grantKey(key.botId, key.projectId));
    case "conversation":
      return watermarkKey("conversation", key.conversationId);
    case "binding":
      return watermarkKey("binding", key.bindingId);
    case "current_binding":
      return watermarkKey("current_binding", currentBindingKey(key.scope));
  }
}

function upsertVersion(entity: DomainProjectionUpsert): number {
  return entity.entity === "grant" ? entity.value.revision : entity.value.version;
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
): Readonly<Record<string, T>> {
  const result: Record<string, T> = {};
  for (const item of items) {
    const key = keyOf(item);
    const existing = result[key];
    if (existing === undefined || versionOfItem(item) >= versionOfItem(existing))
      result[key] = item;
  }
  return result;
}

function omit<T>(records: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (records[key] === undefined) return records;
  const { [key]: _removed, ...rest } = records;
  return rest;
}
