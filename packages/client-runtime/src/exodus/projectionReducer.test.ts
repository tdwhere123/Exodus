import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  Bot,
  BotProjectGrant,
  Conversation,
  CurrentExecutionBinding,
  DomainProjectionStreamItem,
  ExecutionBindingProjection,
  ProjectionCursor,
} from "@t3tools/contracts/exodus";

import {
  applyDomainProjectionStreamItem,
  currentBindingKey,
  domainProjectionSubscribeRequest,
  emptyDomainProjectionState,
  foldDomainProjectionStream,
  grantKey,
} from "./index.ts";

const timestamp = "2025-03-04T00:00:00.000Z";
const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeGrant = Schema.decodeUnknownSync(BotProjectGrant);
const decodeConversation = Schema.decodeUnknownSync(Conversation);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCurrent = Schema.decodeUnknownSync(CurrentExecutionBinding);

const cursor = (sequence: number, streamId = "stream-1") => decodeCursor({ streamId, sequence });

const bot = (version: number, botId = "bot-1") =>
  decodeBot({
    botId,
    name: `Bot ${version}`,
    avatar: null,
    identityColor: "blue",
    defaultModel: null,
    lifecycle: "active",
    isMain: true,
    deletionBarrierAt: null,
    version,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

const grant = (revision: number) =>
  decodeGrant({
    botId: "bot-1",
    projectId: "project-1",
    status: revision === 1 ? "active" : "revoked",
    revision,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

const conversation = (version: number) =>
  decodeConversation({
    conversationId: "conversation-1",
    version,
    createdAt: timestamp,
    updatedAt: timestamp,
    kind: "main",
    botId: "bot-1",
  });

const binding = (version: number) =>
  decodeBinding({
    bindingId: "binding-1",
    conversationId: "conversation-1",
    botId: "bot-1",
    kind: "bot_main",
    generation: 1,
    projectId: null,
    threadId: "thread-1",
    status: "valid",
    version,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

const currentBinding = (version: number, bindingId = "binding-1") =>
  decodeCurrent({
    scope: { kind: "conversation", conversationId: "conversation-1" },
    bindingId,
    version,
    updatedAt: timestamp,
  });

const snapshot = (
  sequence: number,
  entities: {
    readonly bots?: ReadonlyArray<Bot>;
    readonly grants?: ReadonlyArray<BotProjectGrant>;
    readonly conversations?: ReadonlyArray<Conversation>;
    readonly bindings?: ReadonlyArray<ExecutionBindingProjection>;
    readonly currentBindings?: ReadonlyArray<CurrentExecutionBinding>;
  } = {},
) =>
  decodeItem({
    kind: "snapshot",
    snapshot: {
      cursor: cursor(sequence),
      bots: entities.bots ?? [],
      grants: entities.grants ?? [],
      conversations: entities.conversations ?? [],
      bindings: entities.bindings ?? [],
      currentBindings: entities.currentBindings ?? [],
    },
  });

const delta = (sequence: number, change: unknown, streamId = "stream-1") =>
  decodeItem({
    kind: "delta",
    delta: {
      cursor: cursor(sequence, streamId),
      event: {
        eventId: `event-${sequence}`,
        requestId: "request-1",
        occurredAt: timestamp,
        change,
      },
    },
  });

describe("domain projection reducer", () => {
  it("indexes an initial snapshot and asks the next subscribe for that cursor", () => {
    const state = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      snapshot(4, {
        bots: [bot(2)],
        grants: [grant(1)],
        conversations: [conversation(1)],
        bindings: [binding(1)],
        currentBindings: [currentBinding(1)],
      }),
    );
    expect(state.cursor).toEqual(cursor(4));
    expect(state.resync).toBeNull();
    expect(state.bots["bot-1"]?.name).toBe("Bot 2");
    expect(state.grants[grantKey("bot-1", "project-1")]?.revision).toBe(1);
    expect(state.conversations["conversation-1"]?.kind).toBe("main");
    expect(state.bindings["binding-1"]?.threadId).toBe("thread-1");
    expect(state.currentBindings[currentBindingKey(currentBinding(1).scope)]?.bindingId).toBe(
      "binding-1",
    );
    expect(domainProjectionSubscribeRequest(state)).toEqual({ after: cursor(4) });
  });

  it("applies incremental upserts and removals in cursor order", () => {
    const state = foldDomainProjectionStream([
      snapshot(1, { bots: [bot(1)], grants: [grant(1)] }),
      delta(2, { kind: "upsert", entity: { entity: "bot", value: bot(2) } }),
      delta(3, { kind: "upsert", entity: { entity: "grant", value: grant(2) } }),
      delta(4, {
        kind: "upsert",
        entity: { entity: "conversation", value: conversation(1) },
      }),
      delta(5, { kind: "upsert", entity: { entity: "binding", value: binding(1) } }),
      delta(6, {
        kind: "upsert",
        entity: { entity: "current_binding", value: currentBinding(1) },
      }),
      delta(7, { kind: "remove", key: { entity: "bot", botId: "bot-1" }, version: 3 }),
    ]);
    expect(state.cursor).toEqual(cursor(7));
    expect(state.bots).toEqual({});
    expect(state.grants[grantKey("bot-1", "project-1")]?.status).toBe("revoked");
    expect(state.conversations["conversation-1"]).toBeDefined();
    expect(state.currentBindings[currentBindingKey(currentBinding(1).scope)]?.bindingId).toBe(
      "binding-1",
    );
  });

  it("ignores duplicate and older entity versions including stale tombstones", () => {
    const state = foldDomainProjectionStream([
      snapshot(1, { bots: [bot(3)], grants: [grant(3)] }),
      delta(2, { kind: "upsert", entity: { entity: "bot", value: bot(3) } }),
      delta(3, { kind: "upsert", entity: { entity: "bot", value: bot(2) } }),
      delta(4, { kind: "upsert", entity: { entity: "grant", value: grant(1) } }),
      delta(5, { kind: "remove", key: { entity: "bot", botId: "bot-1" }, version: 2 }),
      delta(6, { kind: "remove", key: { entity: "bot", botId: "bot-1" }, version: 4 }),
      delta(7, { kind: "upsert", entity: { entity: "bot", value: bot(3) } }),
      delta(8, { kind: "upsert", entity: { entity: "bot", value: bot(5) } }),
    ]);
    expect(state.cursor).toEqual(cursor(8));
    expect(state.bots["bot-1"]?.version).toBe(5);
    expect(state.grants[grantKey("bot-1", "project-1")]?.revision).toBe(3);
  });

  it("advances the log cursor for a stale entity event so reconnect does not replay it", () => {
    const state = foldDomainProjectionStream([
      snapshot(10, { bots: [bot(4)] }),
      delta(9, { kind: "upsert", entity: { entity: "bot", value: bot(9) } }),
      delta(11, { kind: "upsert", entity: { entity: "bot", value: bot(1) } }),
    ]);
    expect(state.cursor).toEqual(cursor(11));
    expect(state.bots["bot-1"]?.version).toBe(4);
  });

  it("requests a snapshot when a delta arrives before one, the stream id changes, or the server says so", () => {
    expect(
      applyDomainProjectionStreamItem(
        emptyDomainProjectionState,
        delta(1, {
          kind: "upsert",
          entity: { entity: "bot", value: bot(1) },
        }),
      ).resync,
    ).toEqual({ reason: "gap" });

    const ready = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      snapshot(1, { bots: [bot(1)] }),
    );
    const changed = applyDomainProjectionStreamItem(
      ready,
      delta(2, { kind: "upsert", entity: { entity: "bot", value: bot(2) } }, "other-stream"),
    );
    expect(changed.resync).toEqual({ reason: "stream_changed" });
    expect(changed.bots["bot-1"]?.version).toBe(1);
    expect(domainProjectionSubscribeRequest(changed)).toEqual({ after: null });

    const expired = applyDomainProjectionStreamItem(
      ready,
      decodeItem({ kind: "snapshot_required", reason: "cursor_expired" }),
    );
    expect(expired.resync).toEqual({ reason: "cursor_expired" });
    expect(expired.bots["bot-1"]?.version).toBe(1);

    const replaced = applyDomainProjectionStreamItem(
      expired,
      snapshot(40, { bots: [bot(8, "bot-2")] }),
    );
    expect(replaced.resync).toBeNull();
    expect(replaced.cursor).toEqual(cursor(40));
    expect(replaced.bots["bot-1"]).toBeUndefined();
    expect(replaced.bots["bot-2"]?.version).toBe(8);
  });

  it("holds deltas while a snapshot is required and then replaces state from the snapshot", () => {
    const waiting = foldDomainProjectionStream([
      snapshot(1, { bots: [bot(1)], conversations: [conversation(1)] }),
      decodeItem({ kind: "snapshot_required", reason: "gap" }),
      delta(2, { kind: "upsert", entity: { entity: "bot", value: bot(9) } }),
    ]);
    expect(waiting.resync).toEqual({ reason: "gap" });
    expect(waiting.bots["bot-1"]?.version).toBe(1);
    const replaced = applyDomainProjectionStreamItem(
      waiting,
      snapshot(8, { bots: [bot(2, "bot-9")] }),
    );
    expect(replaced.conversations).toEqual({});
    expect(replaced.bots["bot-9"]?.version).toBe(2);
  });
});
