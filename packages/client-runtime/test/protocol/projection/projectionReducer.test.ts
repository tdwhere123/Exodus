import {
  sameDomainRecords,
  selectThreadQueueBinding,
  selectThreadQueueRuns,
} from "../../../src/protocol/projection/projection.ts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  Bot,
  BotId,
  BotProjectGrant,
  Conversation,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "@exodus/contracts/protocol/identity";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import type { AutomationReportProjection } from "@exodus/contracts/automation";
import { BotModelReadiness, BotSkillConfig } from "@exodus/contracts/bot";
import {
  ChapterAnchorProjection,
  ForkProjection,
  RecipientDelivery,
  Room,
  RoomMember,
  RoomMessage,
} from "@exodus/contracts/conversation";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";

import {
  applyDomainProjectionStreamItem,
  dispatchDomainProjectionStreamItem,
  currentBindingKey,
  domainProjectionSubscribeRequest,
  emptyDomainProjectionState,
  foldDomainProjectionStream,
  grantKey,
  roomMemberKey,
  skillConfigKey,
} from "../../../src/protocol/projection/projectionReducer.ts";

const timestamp = "2025-03-04T00:00:00.000Z";
const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeGrant = Schema.decodeUnknownSync(BotProjectGrant);
const decodeConversation = Schema.decodeUnknownSync(Conversation);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCurrent = Schema.decodeUnknownSync(CurrentExecutionBinding);
const decodeSkillConfig = Schema.decodeUnknownSync(BotSkillConfig);
const decodeReadiness = Schema.decodeUnknownSync(BotModelReadiness);
const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeWorkAttempt = Schema.decodeUnknownSync(WorkAttemptProjection);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);
const decodeChapterAnchor = Schema.decodeUnknownSync(ChapterAnchorProjection);
const decodeFork = Schema.decodeUnknownSync(ForkProjection);
const decodeRoom = Schema.decodeUnknownSync(Room);
const decodeRoomMember = Schema.decodeUnknownSync(RoomMember);
const decodeRoomMessage = Schema.decodeUnknownSync(RoomMessage);
const decodeRecipientDelivery = Schema.decodeUnknownSync(RecipientDelivery);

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
    invalidationReason: null,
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

describe("thread queue binding authority", () => {
  it("rejects a conversation pointer whose binding belongs to a different conversation", () => {
    const target = binding(1);
    const state = foldDomainProjectionStream([
      snapshot(1, {
        bindings: [target],
        currentBindings: [
          decodeCurrent({
            ...currentBinding(1),
            scope: { kind: "conversation", conversationId: "another-conversation" },
          }),
        ],
      }),
    ]);
    expect(selectThreadQueueBinding(state, target.threadId)).toBeNull();
    expect(selectThreadQueueRuns(state, target.threadId)).toBeNull();
  });

  it("keeps a Worker's private queue separate from shared runs and withholds it during replay", () => {
    const target = decodeBinding({ ...binding(1), kind: "ephemeral_worker" });
    const state = foldDomainProjectionStream([snapshot(1, { bindings: [target] })]);
    expect(selectThreadQueueBinding(state, target.threadId)).toEqual(target);
    expect(selectThreadQueueRuns(state, target.threadId)).toBeNull();
    for (const paused of [
      { ...state, replaying: true },
      { ...state, cursor: null },
      { ...state, resync: { reason: "gap" as const } },
      { ...state, bindings: {} },
      {
        ...state,
        bindings: {
          [target.bindingId]: { ...target, status: "invalidated" as const },
        },
      },
    ]) {
      expect(selectThreadQueueBinding(paused, target.threadId)).toBeNull();
    }
  });

  it("uses only a current Main binding and preserves a synchronized empty queue", () => {
    const target = binding(1);
    const state = foldDomainProjectionStream([
      snapshot(1, { bindings: [target], currentBindings: [currentBinding(1)] }),
    ]);
    expect(selectThreadQueueBinding(state, target.threadId)).toEqual(target);
    expect(selectThreadQueueRuns(state, target.threadId)).toEqual([]);
    expect(selectThreadQueueBinding({ ...state, currentBindings: {} }, target.threadId)).toBeNull();
  });
});

const skillConfig = (version: number, enabled = true) =>
  decodeSkillConfig({
    botId: "bot-1",
    skillId: "pi_global:/skills/review/SKILL.md",
    enabled,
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
    readonly skillConfigs?: ReadonlyArray<BotSkillConfig>;
    readonly botReadiness?: ReadonlyArray<BotModelReadiness>;
    readonly workItems?: ReadonlyArray<WorkItemProjection>;
    readonly workAttempts?: ReadonlyArray<WorkAttemptProjection>;
    readonly workDeliveries?: ReadonlyArray<WorkDeliveryProjection>;
    readonly chapterAnchors?: ReadonlyArray<ChapterAnchorProjection>;
    readonly forks?: ReadonlyArray<ForkProjection>;
    readonly rooms?: ReadonlyArray<Room>;
    readonly roomMembers?: ReadonlyArray<RoomMember>;
    readonly roomMessages?: ReadonlyArray<RoomMessage>;
    readonly recipientDeliveries?: ReadonlyArray<RecipientDelivery>;
    readonly projectGrantRequests?: ReadonlyArray<ProjectGrantRequest>;
    readonly automationReports?: ReadonlyArray<AutomationReportProjection>;
  } = {},
) =>
  decodeItem({
    kind: "snapshot",
    page: 0,
    last: true,
    snapshot: {
      cursor: cursor(sequence),
      bots: entities.bots ?? [],
      grants: entities.grants ?? [],
      conversations: entities.conversations ?? [],
      bindings: entities.bindings ?? [],
      currentBindings: entities.currentBindings ?? [],
      ...(entities.skillConfigs === undefined ? {} : { skillConfigs: entities.skillConfigs }),
      ...(entities.botReadiness === undefined ? {} : { botReadiness: entities.botReadiness }),
      ...(entities.workItems === undefined ? {} : { workItems: entities.workItems }),
      ...(entities.workAttempts === undefined ? {} : { workAttempts: entities.workAttempts }),
      ...(entities.workDeliveries === undefined ? {} : { workDeliveries: entities.workDeliveries }),
      ...(entities.chapterAnchors === undefined ? {} : { chapterAnchors: entities.chapterAnchors }),
      ...(entities.forks === undefined ? {} : { forks: entities.forks }),
      ...(entities.rooms === undefined ? {} : { rooms: entities.rooms }),
      ...(entities.roomMembers === undefined ? {} : { roomMembers: entities.roomMembers }),
      ...(entities.roomMessages === undefined ? {} : { roomMessages: entities.roomMessages }),
      ...(entities.recipientDeliveries === undefined
        ? {}
        : { recipientDeliveries: entities.recipientDeliveries }),
      projectGrantRequests: entities.projectGrantRequests ?? [],
      automationReports: entities.automationReports ?? [],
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
  it("replays matter invalidations without materializing private matter data", () => {
    const initial = applyDomainProjectionStreamItem(emptyDomainProjectionState, snapshot(4, {}));
    const event = delta(5, { kind: "invalidate", scope: "matters" });
    const updated = applyDomainProjectionStreamItem(initial, event);
    expect(updated.mattersRevision).toBe(5);
    expect(updated.bots).toBe(initial.bots);
    expect(applyDomainProjectionStreamItem(updated, event)).toBe(updated);
  });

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

it("keeps grant and Room member keys separate when IDs contain colons", () => {
  const grants = [
    decodeGrant({ ...grant(1), botId: "a:b", projectId: "c" }),
    decodeGrant({ ...grant(1), botId: "a", projectId: "b:c" }),
  ];
  const bindings = [
    decodeCurrent({
      ...currentBinding(1),
      scope: {
        kind: "room_member",
        roomId: "a:b",
        botId: "c",
        scopeProjectId: null,
      },
    }),
    decodeCurrent({
      ...currentBinding(1, "binding-2"),
      scope: {
        kind: "room_member",
        roomId: "a",
        botId: "b:c",
        scopeProjectId: null,
      },
    }),
  ];
  const [firstGrant, secondGrant] = [grants[0]!, grants[1]!];
  const [firstBinding, secondBinding] = [bindings[0]!, bindings[1]!];
  const state = foldDomainProjectionStream([
    snapshot(1, { grants, currentBindings: bindings }),
    delta(2, {
      kind: "remove",
      key: {
        entity: "grant",
        botId: firstGrant.botId,
        projectId: firstGrant.projectId,
      },
      version: 3,
    }),
    delta(3, {
      kind: "remove",
      key: {
        entity: "current_binding",
        scope: firstBinding.scope,
      },
      version: 3,
    }),
    delta(4, {
      kind: "upsert",
      entity: {
        entity: "grant",
        value: { ...secondGrant, revision: 2 },
      },
    }),
    delta(5, {
      kind: "upsert",
      entity: {
        entity: "current_binding",
        value: { ...secondBinding, version: 2 },
      },
    }),
  ]);
  expect(state.grants[grantKey(firstGrant.botId, firstGrant.projectId)]).toBeUndefined();
  expect(state.grants[grantKey(secondGrant.botId, secondGrant.projectId)]?.revision).toBe(2);
  expect(state.currentBindings[currentBindingKey(firstBinding.scope)]).toBeUndefined();
  expect(state.currentBindings[currentBindingKey(secondBinding.scope)]?.version).toBe(2);
});

it("requires a snapshot when the initial item only supplies a synchronized cursor", () => {
  const state = foldDomainProjectionStream([
    decodeItem({ kind: "synchronized", cursor: cursor(5) }),
  ]);
  expect(state.resync).toEqual({ reason: "gap" });
  expect(state.cursor).toBeNull();
  expect(domainProjectionSubscribeRequest(state)).toEqual({ after: null });
});

it("adopts the cursor and entities atomically after the final snapshot page", () => {
  const start = foldDomainProjectionStream([snapshot(1, { bots: [bot(1, "old")] })]);
  const first = snapshot(5, { bots: [bot(1, "fresh")] });
  const last = snapshot(5, { currentBindings: [currentBinding(1)] });
  if (first.kind !== "snapshot" || last.kind !== "snapshot") throw new Error("Expected snapshot");

  const partial = applyDomainProjectionStreamItem(start, { ...first, last: false });
  expect(partial.cursor).toEqual(cursor(1));
  expect(Object.keys(partial.bots)).toEqual(["old"]);
  expect(domainProjectionSubscribeRequest(partial)).toEqual({ after: null });

  const complete = applyDomainProjectionStreamItem(partial, { ...last, page: 1 });
  expect(complete.cursor).toEqual(cursor(5));
  expect(Object.keys(complete.bots)).toEqual(["fresh"]);
  expect(Object.values(complete.currentBindings)).toEqual([currentBinding(1)]);
  const missing = applyDomainProjectionStreamItem(start, { ...last, page: 1 });
  expect(missing.resync).toEqual({ reason: "gap" });
  expect(missing.cursor).toEqual(cursor(1));
});

it("folds duplicate Room messages in page order and preserves tombstones after reconnect", () => {
  const message = decodeRoomMessage({
    messageId: "msg-1",
    roomId: "room-1",
    seq: 1,
    author: { kind: "user" },
    sourceId: "src-1",
    revision: 1,
    publicationStatus: "publishing",
    replyToMessageId: null,
    mentions: [],
    bodyText: "partial",
    nativeSource: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const committed = decodeRoomMessage({
    ...message,
    revision: 2,
    publicationStatus: "committed",
    bodyText: "complete",
  });
  const first = snapshot(9, { roomMessages: [message], bots: [bot(1), bot(2, "tie")] });
  const second = snapshot(9, { roomMessages: [committed], bots: [bot(3)] });
  const winner = decodeBot({ ...bot(2, "tie"), name: "last entry wins" });
  const last = snapshot(9, { roomMessages: [message], bots: [bot(2), winner] });
  if (first.kind !== "snapshot" || second.kind !== "snapshot" || last.kind !== "snapshot") {
    throw new Error("Expected snapshot");
  }
  const initial = foldDomainProjectionStream([snapshot(5, { bots: [bot(1, "old")] })]);
  const pending = foldDomainProjectionStream(
    [
      { ...first, last: false },
      { ...second, page: 1, last: false },
    ],
    initial,
  );
  expect(pending.cursor).toBe(initial.cursor);
  expect(pending.bots).toBe(initial.bots);
  expect(pending.roomMessages).toBe(initial.roomMessages);
  expect(domainProjectionSubscribeRequest(pending)).toEqual({ after: null });

  const complete = applyDomainProjectionStreamItem(pending, { ...last, page: 2 });
  expect(complete).toEqual(
    foldDomainProjectionStream([
      snapshot(9, { roomMessages: [committed], bots: [bot(3), winner] }),
    ]),
  );
  expect(domainProjectionSubscribeRequest(complete)).toEqual({ after: cursor(9) });
  const removed = foldDomainProjectionStream(
    [
      delta(10, {
        kind: "remove",
        key: { entity: "room_message", messageId: "msg-1" },
        version: 3,
      }),
      delta(12, { kind: "upsert", entity: { entity: "room_message", value: committed } }),
    ],
    complete,
  );
  expect(removed.roomMessages).toEqual({});
  expect(removed.watermarks["room_message:msg-1"]).toBe(3);
  expect(domainProjectionSubscribeRequest(removed)).toEqual({ after: cursor(12) });
});

it("indexes skill configs and readiness and enforces skill config watermarks", () => {
  const readiness = decodeReadiness({
    botId: "bot-1",
    status: "ready",
    model: { instanceId: "pi", model: "local/model", effort: null },
    reason: null,
  });
  const state = foldDomainProjectionStream([
    snapshot(1, {
      bots: [bot(1)],
      skillConfigs: [skillConfig(2, false)],
      botReadiness: [readiness],
    }),
    delta(2, { kind: "upsert", entity: { entity: "skill_config", value: skillConfig(1, true) } }),
    delta(3, { kind: "upsert", entity: { entity: "skill_config", value: skillConfig(3, true) } }),
  ]);
  const key = skillConfigKey("bot-1", "pi_global:/skills/review/SKILL.md");
  expect(state.skillConfigs[key]?.version).toBe(3);
  expect(state.skillConfigs[key]?.enabled).toBe(true);
  expect(state.botReadiness["bot-1"]).toEqual(readiness);

  // When defaultModel resets to null via bot delta, readiness immediately updates to unconfigured.
  const unconfigured = applyDomainProjectionStreamItem(
    state,
    delta(4, { kind: "upsert", entity: { entity: "bot", value: bot(2) } }),
  );
  expect(unconfigured.botReadiness["bot-1"]).toEqual({
    botId: "bot-1",
    status: "unready",
    model: null,
    reason: "unconfigured",
  });
});

it("indexes work items, attempts, and deliveries across snapshots and versioned deltas", () => {
  const workItem = (version: number, status: "open" | "completed" = "open") =>
    decodeWorkItem({
      workItemId: "work-1",
      title: "Inspect issue",
      goal: "Investigate test failure",
      completionCondition: "Cause verified",
      origin: {
        conversationId: "conversation-1",
        bindingId: "binding-1",
        messageId: null,
        initiator: { kind: "bot", botId: "bot-1" },
        audience: { kind: "bot_private", botId: "bot-1" },
      },
      responsibleBotId: "bot-1",
      projectId: "project-1",
      currentAttemptId: "attempt-1",
      result: status === "completed" ? { sourceId: "src-1", revision: 1 } : null,
      artifacts: [],
      status,
      version,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  const workAttempt = (version: number) =>
    decodeWorkAttempt({
      attemptId: "attempt-1",
      workItemId: "work-1",
      attemptOrdinal: 1,
      bindingId: "binding-worker",
      childThreadId: "thread-worker",
      launchMode: "idle_standalone",
      parentRunId: null,
      delegatedTaskId: null,
      runId: version > 1 ? "run-child-1" : null,
      executionSnapshotId: null,
      phase: version > 1 ? "result_pending" : "accepted",
      terminalOutcome: null,
      result: null,
      failureReason: null,
      isArchivedLateResult: false,
      version,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  const workDelivery = (version: number, uiDeliveredAt: string | null) =>
    decodeWorkDelivery({
      deliveryId: "delivery-1",
      workItemId: "work-1",
      attemptId: "attempt-1",
      targetConversationId: "conversation-1",
      targetBindingId: "binding-1",
      kind: "result_published",
      result: { sourceId: "src-1", revision: 1 },
      publishedAt: timestamp,
      uiDeliveredAt,
      userViewedAt: null,
      observedByRunId: null,
      observedAt: null,
      version,
    });

  const state = foldDomainProjectionStream([
    snapshot(1, {
      workItems: [workItem(2, "completed")],
      workAttempts: [workAttempt(2)],
      workDeliveries: [workDelivery(1, null)],
    }),
    // Stale version must be ignored.
    delta(2, { kind: "upsert", entity: { entity: "work_item", value: workItem(1, "open") } }),
    delta(3, {
      kind: "upsert",
      entity: { entity: "work_delivery", value: workDelivery(2, timestamp) },
    }),
    delta(4, {
      kind: "remove",
      key: { entity: "work_attempt", attemptId: "attempt-1" },
      version: 3,
    }),
  ]);

  expect(state.workItems["work-1"]?.status).toBe("completed");
  expect(state.workItems["work-1"]?.version).toBe(2);
  expect(state.workDeliveries["delivery-1"]?.uiDeliveredAt).toBe(timestamp);
  expect(state.workDeliveries["delivery-1"]?.observedByRunId).toBeNull();
  expect(state.workAttempts["attempt-1"]).toBeUndefined();
});

it("hydrates chapterAnchors from snapshots and respects watermarks across upserts and removals", () => {
  const anchor = (anchorId: string, version: number, title: string, displayOrder = 2) =>
    decodeChapterAnchor({
      anchorId,
      conversationId: "conversation-1",
      bindingId: "binding-1",
      threadId: "thread-1",
      turnItemId: "item-2",
      kind: "user_mark",
      title,
      projectId: null,
      displayOrder,
      anchoredAt: timestamp,
      metadata: {},
      deletedAt: null,
      version,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const state = foldDomainProjectionStream([
    snapshot(1, {
      chapterAnchors: [anchor("anchor-1", 2, "Current title"), anchor("anchor-2", 1, "Later")],
    }),
    // Stale upsert is ignored.
    delta(2, {
      kind: "upsert",
      entity: { entity: "chapter_anchor", value: anchor("anchor-1", 1, "Stale title") },
    }),
    // Newer upsert advances title and version.
    delta(3, {
      kind: "upsert",
      entity: { entity: "chapter_anchor", value: anchor("anchor-1", 3, "Updated title") },
    }),
    // Removal clears target anchor.
    delta(4, {
      kind: "remove",
      key: { entity: "chapter_anchor", anchorId: "anchor-2" },
      version: 2,
    }),
  ]);

  expect(state.chapterAnchors["anchor-1"]?.title).toBe("Updated title");
  expect(state.chapterAnchors["anchor-1"]?.version).toBe(3);
  expect(state.chapterAnchors["anchor-2"]).toBeUndefined();
  expect(state.watermarks["chapter_anchor:anchor-2"]).toBe(2);
});

it("hydrates Room entities, deduplicates reconnect replays, and protects message and delivery monotonicity", () => {
  const room = (revision: number, name = `Room ${revision}`) =>
    decodeRoom({
      roomId: "room-1",
      conversationId: "conv-room-1",
      name,
      coordinatorBotId: "bot-1",
      projectId: null,
      nextSeq: 3,
      revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const member = (
    roomId: string,
    botId: string,
    revision: number,
    status: "active" | "removed" = "active",
  ) =>
    decodeRoomMember({
      roomId,
      botId,
      status,
      revision,
      joinedAt: timestamp,
      removedAt: status === "removed" ? timestamp : null,
      updatedAt: timestamp,
    });

  const roomMessage = (input: {
    readonly messageId: string;
    readonly seq: number;
    readonly revision: number;
    readonly publicationStatus: "publishing" | "committed" | "interrupted" | "deleted";
    readonly bodyText: string;
  }) =>
    decodeRoomMessage({
      messageId: input.messageId,
      roomId: "room-1",
      seq: input.seq,
      author: { kind: "bot", botId: "bot-1" },
      sourceId: `src-${input.messageId}`,
      revision: input.revision,
      publicationStatus: input.publicationStatus,
      replyToMessageId: null,
      mentions: [],
      bodyText: input.bodyText,
      nativeSource: { threadId: "thread-room-1", runId: "run-1", messageId: null },
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const delivery = (input: {
    readonly deliveryId: string;
    readonly status:
      | "accepted"
      | "dispatching"
      | "native_accepted"
      | "rejected"
      | "unknown"
      | "cancelled";
    readonly version?: number;
    readonly retryCount?: number;
  }) =>
    decodeRecipientDelivery({
      deliveryId: input.deliveryId,
      roomId: "room-1",
      messageId: "msg-1",
      messageRevision: 1,
      recipientBotId: "bot-1",
      bindingId: "bind-room-1",
      frozenInput: {
        bindingGeneration: 1,
        modelSelection: { instanceId: "pi", model: "local/model", effort: null },
        sources: [{ sourceId: "src-msg-1", revision: 1 }],
      },
      commandId: `cmd-${input.deliveryId}`,
      status: input.status,
      nativeAcceptance:
        input.status === "native_accepted" || input.status === "cancelled"
          ? { threadId: "thread-room-1", runId: "run-1" }
          : null,
      ...(input.retryCount === undefined ? {} : { retryCount: input.retryCount }),
      ...(input.version === undefined ? {} : { version: input.version }),
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const colonMemberA = member("a:b", "c", 1);
  const colonMemberB = member("a", "b:c", 1);
  const page0 = snapshot(4, {
    rooms: [room(1, "Old name"), room(2, "Current name")],
    recipientDeliveries: [
      delivery({ deliveryId: "del-versioned", status: "accepted", version: 1 }),
    ],
    roomMembers: [colonMemberA, colonMemberB, member("room-1", "bot-1", 1)],
  });
  const page1 = snapshot(4, {
    roomMessages: [
      roomMessage({
        messageId: "msg-2",
        seq: 2,
        revision: 2,
        publicationStatus: "publishing",
        bodyText: "Partial",
      }),
    ],
    recipientDeliveries: [
      delivery({ deliveryId: "del-versioned", status: "dispatching", version: 2 }),
      delivery({ deliveryId: "del-unversioned", status: "accepted" }),
    ],
  });
  if (page0.kind !== "snapshot" || page1.kind !== "snapshot") throw new Error("Expected snapshot");

  const state = foldDomainProjectionStream([
    { ...page0, last: false },
    { ...page1, page: 1, last: true },
    // Older snapshot replay on the same stream must be ignored.
    snapshot(2, { rooms: [room(1, "Stale snapshot")] }),
    // Replayed delta cursor must be ignored.
    delta(4, { kind: "upsert", entity: { entity: "room", value: room(99, "Should not apply") } }),
    // Stale room revision is ignored while newer revision applies.
    delta(5, { kind: "upsert", entity: { entity: "room", value: room(1, "Stale delta") } }),
    delta(6, { kind: "upsert", entity: { entity: "room", value: room(3, "Renamed room") } }),
    // Streaming update preserves immutable seq = 2 and interrupted publication finality.
    delta(7, {
      kind: "upsert",
      entity: {
        entity: "room_message",
        value: roomMessage({
          messageId: "msg-2",
          seq: 2,
          revision: 3,
          publicationStatus: "interrupted",
          bodyText: "Partial stopped",
        }),
      },
    }),
    // Interrupted message never regresses to publishing or committed even at higher revision.
    delta(8, {
      kind: "upsert",
      entity: {
        entity: "room_message",
        value: roomMessage({
          messageId: "msg-2",
          seq: 2,
          revision: 4,
          publicationStatus: "committed",
          bodyText: "Late overwrite",
        }),
      },
    }),
    // Versioned delivery ignores stale version and accepts server-authoritative retry/failure transitions.
    delta(9, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({ deliveryId: "del-versioned", status: "accepted", version: 1 }),
      },
    }),
    delta(10, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({ deliveryId: "del-versioned", status: "rejected", version: 3 }),
      },
    }),
    delta(11, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({
          deliveryId: "del-versioned",
          status: "accepted",
          version: 4,
          retryCount: 1,
        }),
      },
    }),
    // Unversioned delivery accepts monotonic progression and ignores stale replays without revision/timestamp advance.
    delta(12, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: decodeRecipientDelivery({
          deliveryId: "del-unversioned",
          roomId: "room-1",
          messageId: "msg-1",
          messageRevision: 1,
          recipientBotId: "bot-1",
          bindingId: "bind-room-1",
          frozenInput: {
            bindingGeneration: 1,
            modelSelection: { instanceId: "pi", model: "local/model", effort: null },
            sources: [{ sourceId: "src-msg-1", revision: 1 }],
          },
          commandId: "cmd-del-unversioned",
          status: "native_accepted",
          nativeAcceptance: { threadId: "thread-room-1", runId: "run-1" },
          createdAt: timestamp,
          updatedAt: "2025-03-04T00:00:05.000Z",
        }),
      },
    }),
    delta(13, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({ deliveryId: "del-unversioned", status: "dispatching" }),
      },
    }),
    // Removal tombstone blocks resurrection of colon member A without affecting colon member B.
    delta(14, {
      kind: "remove",
      key: { entity: "room_member", roomId: "a:b", botId: "c" },
      version: 2,
    }),
    delta(15, {
      kind: "upsert",
      entity: { entity: "room_member", value: member("a:b", "c", 2) },
    }),
  ]);

  expect(state.rooms["room-1"]?.name).toBe("Renamed room");
  expect(state.rooms["room-1"]?.revision).toBe(3);
  expect(state.roomMembers[roomMemberKey("a:b", "c")]).toBeUndefined();
  expect(state.roomMembers[roomMemberKey("a", "b:c")]?.revision).toBe(1);
  expect(state.roomMessages["msg-2"]?.seq).toBe(2);
  expect(state.roomMessages["msg-2"]?.publicationStatus).toBe("interrupted");
  expect(state.roomMessages["msg-2"]?.bodyText).toBe("Partial stopped");
  expect(state.recipientDeliveries["del-versioned"]?.status).toBe("accepted");
  expect(state.recipientDeliveries["del-versioned"]?.retryCount).toBe(1);
  expect(state.recipientDeliveries["del-unversioned"]?.status).toBe("native_accepted");
});

it("accepts server-authoritative native_accepted to rejected transitions on versioned Room deliveries", () => {
  const delivery = (input: {
    readonly status:
      | "accepted"
      | "dispatching"
      | "native_accepted"
      | "rejected"
      | "unknown"
      | "cancelled";
    readonly version: number;
    readonly retryCount?: number;
  }) =>
    decodeRecipientDelivery({
      deliveryId: "del-auth-1",
      roomId: "room-1",
      messageId: "msg-1",
      messageRevision: 1,
      recipientBotId: "bot-1",
      bindingId: "bind-room-1",
      frozenInput: {
        bindingGeneration: 1,
        modelSelection: { instanceId: "pi", model: "local/model", effort: null },
        sources: [{ sourceId: "src-msg-1", revision: 1 }],
      },
      commandId: "cmd-del-auth-1",
      status: input.status,
      nativeAcceptance:
        input.status === "native_accepted" ? { threadId: "thread-room-1", runId: "run-1" } : null,
      ...(input.retryCount === undefined ? {} : { retryCount: input.retryCount }),
      version: input.version,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const state = foldDomainProjectionStream([
    snapshot(1, {
      recipientDeliveries: [delivery({ status: "native_accepted", version: 2 })],
    }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({ status: "rejected", version: 3 }),
      },
    }),
    delta(3, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({ status: "accepted", version: 4, retryCount: 1 }),
      },
    }),
  ]);

  expect(state.resync).toBeNull();
  expect(state.cursor?.sequence).toBe(3);
  expect(state.recipientDeliveries["del-auth-1"]?.status).toBe("accepted");
  expect(state.recipientDeliveries["del-auth-1"]?.version).toBe(4);
  expect(state.recipientDeliveries["del-auth-1"]?.retryCount).toBe(1);
});

it("transitions into explicit resync without advancing cursor on immutable Room identity or schema violations", () => {
  const baseDelivery = decodeRecipientDelivery({
    deliveryId: "del-immutable",
    roomId: "room-1",
    messageId: "msg-1",
    messageRevision: 1,
    recipientBotId: "bot-1",
    bindingId: "bind-room-1",
    frozenInput: {
      bindingGeneration: 1,
      modelSelection: { instanceId: "pi", model: "local/model", effort: null },
      sources: [{ sourceId: "src-msg-1", revision: 1 }],
    },
    commandId: "cmd-1",
    status: "accepted",
    nativeAcceptance: null,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const mismatchedMessage = foldDomainProjectionStream([
    snapshot(1, { recipientDeliveries: [baseDelivery] }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: { ...baseDelivery, messageId: "msg-tampered", version: 2 },
      },
    }),
  ]);
  expect(mismatchedMessage.resync).toEqual({ reason: "gap" });
  expect(mismatchedMessage.cursor?.sequence).toBe(1);
  expect(mismatchedMessage.recipientDeliveries["del-immutable"]?.messageId).toBe("msg-1");

  const mismatchedRoom = foldDomainProjectionStream([
    snapshot(1, { recipientDeliveries: [baseDelivery] }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: { ...baseDelivery, roomId: "room-other", version: 2 },
      },
    }),
  ]);
  expect(mismatchedRoom.resync).toEqual({ reason: "gap" });
  expect(mismatchedRoom.cursor?.sequence).toBe(1);

  const mismatchedBot = foldDomainProjectionStream([
    snapshot(1, { recipientDeliveries: [baseDelivery] }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: { ...baseDelivery, recipientBotId: "bot-other", version: 2 },
      },
    }),
  ]);
  expect(mismatchedBot.resync).toEqual({ reason: "gap" });
  expect(mismatchedBot.cursor?.sequence).toBe(1);

  const baseMessage = decodeRoomMessage({
    messageId: "msg-1",
    roomId: "room-1",
    seq: 2,
    author: { kind: "bot", botId: "bot-1" },
    sourceId: "src-msg-1",
    revision: 1,
    publicationStatus: "publishing",
    replyToMessageId: null,
    mentions: [],
    bodyText: "hello",
    nativeSource: { threadId: "thread-room-1", runId: "run-1", messageId: null },
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const corruptedSeq = foldDomainProjectionStream([
    snapshot(1, { roomMessages: [baseMessage] }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "room_message",
        value: { ...baseMessage, seq: 99, revision: 2 },
      },
    }),
  ]);
  expect(corruptedSeq.resync).toEqual({ reason: "gap" });
  expect(corruptedSeq.cursor?.sequence).toBe(1);
  expect(corruptedSeq.roomMessages["msg-1"]?.seq).toBe(2);

  const malformedItemState = applyDomainProjectionStreamItem(
    foldDomainProjectionStream([snapshot(1, {})]),
    {
      kind: "delta",
      delta: {
        cursor: cursor(2),
        event: {
          eventId: "evt-invalid" as never,
          requestId: null,
          occurredAt: timestamp as never,
          change: {
            kind: "upsert",
            entity: {
              entity: "binding",
              value: {
                ...binding(1),
                kind: "bot_main",
                conversationId: null,
              } as never,
            },
          },
        },
      },
    },
  );
  expect(malformedItemState.resync).toEqual({ reason: "gap" });
  expect(malformedItemState.cursor?.sequence).toBe(1);
});

it("hydrates detached ephemeral worker bindings and nullable automation work deliveries", () => {
  const detachedWorkerBinding = decodeBinding({
    bindingId: "binding-worker-detached",
    conversationId: null,
    botId: "bot-1",
    kind: "ephemeral_worker",
    generation: 1,
    projectId: null,
    threadId: "thread-worker-detached",
    status: "valid",
    invalidationReason: null,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const detachedWorkItem = decodeWorkItem({
    workItemId: "work-auto-1",
    title: "Automated digest",
    goal: "Summarize observation",
    completionCondition: "Publish source",
    origin: {
      conversationId: null,
      bindingId: null,
      messageId: null,
      initiator: { kind: "automation", deliveryId: "obs-delivery-1" },
      audience: { kind: "user_private" },
    },
    responsibleBotId: "bot-1",
    projectId: null,
    currentAttemptId: "attempt-auto-1",
    result: { sourceId: "src-auto-1", revision: 1 },
    artifacts: [],
    status: "completed",
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const detachedWorkDelivery = decodeWorkDelivery({
    deliveryId: "work-delivery-detached",
    workItemId: "work-auto-1",
    attemptId: "attempt-auto-1",
    targetConversationId: null,
    targetBindingId: null,
    kind: "result_published",
    result: { sourceId: "src-auto-1", revision: 1 },
    publishedAt: timestamp,
    uiDeliveredAt: timestamp,
    userViewedAt: null,
    observedByRunId: null,
    observedAt: null,
    version: 1,
  });

  const state = foldDomainProjectionStream([
    snapshot(1, {
      bindings: [detachedWorkerBinding],
      workItems: [detachedWorkItem],
      workDeliveries: [detachedWorkDelivery],
    }),
  ]);

  expect(state.resync).toBeNull();
  expect(state.bindings["binding-worker-detached"]?.conversationId).toBeNull();
  expect(state.workItems["work-auto-1"]?.origin.conversationId).toBeNull();
  expect(state.workDeliveries["work-delivery-detached"]?.targetConversationId).toBeNull();
  expect(state.workDeliveries["work-delivery-detached"]?.targetBindingId).toBeNull();
});

it("hydrates forks from snapshots and applies versioned upserts monotonically", () => {
  const makeFork = (version: number, model: string | null) =>
    decodeFork({
      forkConversationId: "conv-fork-1",
      botId: "bot-1",
      originConversationId: "conversation-1",
      originBindingId: "binding-1",
      originThreadId: "thread-1",
      originCutRunId: "run-4",
      originTurnItemId: "item-4",
      originDisplayOrder: 3,
      mode: "native_fork",
      projectId: null,
      bindingId: "binding-fork-1",
      threadId: "thread-fork-1",
      modelOverride: model === null ? null : { instanceId: "pi-1", model, effort: null },
      handoffId: null,
      title: "Branch A",
      status: "active",
      failureReason: null,
      version,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const state = foldDomainProjectionStream([
    snapshot(1, { forks: [makeFork(2, "anthropic/sonnet-4")] }),
    delta(2, { kind: "upsert", entity: { entity: "fork", value: makeFork(1, "stale-model") } }),
    delta(3, { kind: "upsert", entity: { entity: "fork", value: makeFork(3, "openai/gpt-5") } }),
  ]);

  expect(state.forks["conv-fork-1"]?.version).toBe(3);
  expect(state.forks["conv-fork-1"]?.modelOverride?.model).toBe("openai/gpt-5");
});

it("applies versioned bot_readiness upserts and removals monotonically across same or newer cursor sequences", () => {
  const ready = decodeReadiness({
    botId: "bot-1",
    status: "ready",
    model: { instanceId: "pi", model: "local/model", effort: "medium" },
    reason: null,
  });
  const unready = decodeReadiness({
    botId: "bot-1",
    status: "unready",
    model: { instanceId: "pi", model: "local/model", effort: "medium" },
    reason: "provider_unavailable",
  });

  const base = foldDomainProjectionStream([snapshot(5, { bots: [bot(1)], botReadiness: [ready] })]);
  // Same SQLite cursor sequence (5) is accepted for derived bot_readiness deltas.
  const updated = applyDomainProjectionStreamItem(
    base,
    delta(5, {
      kind: "upsert",
      entity: { entity: "bot_readiness", value: unready, version: 2 },
    }),
  );
  expect(updated.cursor).toEqual(cursor(5));
  expect(updated.botReadiness["bot-1"]).toEqual(unready);

  // Stale readiness version at newer or equal cursor cannot overwrite version 2.
  const staleVersion = applyDomainProjectionStreamItem(
    updated,
    delta(6, {
      kind: "upsert",
      entity: { entity: "bot_readiness", value: ready, version: 1 },
    }),
  );
  expect(staleVersion.botReadiness["bot-1"]).toEqual(unready);

  // Older SQLite cursor sequence (< state.cursor.sequence) is ignored even for newer readiness version.
  const staleCursor = applyDomainProjectionStreamItem(
    staleVersion,
    delta(4, {
      kind: "upsert",
      entity: { entity: "bot_readiness", value: ready, version: 3 },
    }),
  );
  expect(staleCursor.botReadiness["bot-1"]).toEqual(unready);

  // Removal tombstone clears entry and blocks older upsert re-application.
  const removed = foldDomainProjectionStream(
    [
      delta(6, {
        kind: "remove",
        key: { entity: "bot_readiness", botId: BotId.make("bot-1") },
        version: 4,
      }),
      delta(6, {
        kind: "upsert",
        entity: { entity: "bot_readiness", value: ready, version: 4 },
      }),
    ],
    staleCursor,
  );
  expect(removed.botReadiness["bot-1"]).toBeUndefined();
});

it("applies bot_readiness updates across same-sequence reconnects and subsequent live changes", () => {
  const ready = decodeReadiness({
    botId: "bot-1",
    status: "ready",
    model: { instanceId: "pi", model: "local/model", effort: "medium" },
    reason: null,
  });
  const unready = decodeReadiness({
    botId: "bot-1",
    status: "unready",
    model: { instanceId: "pi", model: "local/model", effort: "medium" },
    reason: "provider_unavailable",
  });

  const beforeDisconnect = foldDomainProjectionStream([
    snapshot(5, { bots: [bot(1)], botReadiness: [unready] }),
    delta(5, { kind: "upsert", entity: { entity: "bot_readiness", value: ready, version: 1 } }),
    delta(5, { kind: "upsert", entity: { entity: "bot_readiness", value: unready, version: 2 } }),
  ]);
  expect(beforeDisconnect.botReadiness["bot-1"]).toEqual(unready);
  expect(beforeDisconnect.watermarks["bot_readiness:bot-1"]).toBe(2);

  // Reconnect at the same SQLite sequence receives server-monotonic version 3 and then live version 4.
  const reconnected = foldDomainProjectionStream(
    [
      delta(5, { kind: "upsert", entity: { entity: "bot_readiness", value: ready, version: 3 } }),
      decodeItem({ kind: "synchronized", cursor: cursor(5) }),
      delta(5, { kind: "upsert", entity: { entity: "bot_readiness", value: unready, version: 4 } }),
    ],
    beforeDisconnect,
  );
  expect(reconnected.cursor).toEqual(cursor(5));
  expect(reconnected.botReadiness["bot-1"]).toEqual(unready);
  expect(reconnected.watermarks["bot_readiness:bot-1"]).toBe(4);
});

it("resets bot_readiness watermarks across snapshot recovery so fresh stream versions apply", () => {
  const ready = decodeReadiness({
    botId: "bot-1",
    status: "ready",
    model: { instanceId: "pi", model: "local/model", effort: "medium" },
    reason: null,
  });
  const unready = decodeReadiness({
    botId: "bot-1",
    status: "unready",
    model: { instanceId: "pi", model: "local/model", effort: "medium" },
    reason: "provider_unavailable",
  });

  const priorStream = foldDomainProjectionStream([
    snapshot(5, { bots: [bot(1)], botReadiness: [ready] }),
    delta(5, { kind: "upsert", entity: { entity: "bot_readiness", value: unready, version: 5 } }),
    decodeItem({ kind: "snapshot_required", reason: "stream_changed" }),
  ]);
  expect(domainProjectionSubscribeRequest(priorStream)).toEqual({ after: null });
  expect(priorStream.watermarks["bot_readiness:bot-1"]).toBe(5);

  const recovered = foldDomainProjectionStream(
    [
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: cursor(1, "stream-2"),
          bots: [bot(1)],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          botReadiness: [ready],
        },
      }),
      delta(
        1,
        { kind: "upsert", entity: { entity: "bot_readiness", value: unready, version: 1 } },
        "stream-2",
      ),
    ],
    priorStream,
  );
  expect(recovered.cursor).toEqual(cursor(1, "stream-2"));
  expect(recovered.botReadiness["bot-1"]).toEqual(unready);
  expect(recovered.watermarks["bot_readiness:bot-1"]).toBe(1);
});

it("applies snapshots, upserts, and removals for projectGrantRequests and automationReports", () => {
  const pendingGrant = {
    requestId: "grant-req-1",
    targetKind: "worker_dispatch" as const,
    botId: "bot-1",
    projectId: "proj-1",
    conversationId: "conv-1",
    workItemId: "work-1",
    status: "pending" as const,
    reason: null,
    decidedAt: null,
    version: 1,
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
  };
  const approvedGrant = {
    ...pendingGrant,
    status: "approved" as const,
    decidedAt: "2026-11-26T00:01:00.000Z",
    version: 2,
    updatedAt: "2026-11-26T00:01:00.000Z",
  };
  const report = {
    kind: "automation_report" as const,
    reportId: "report-1",
    ruleId: "rule-1",
    deliveryId: "delivery-1",
    workItemId: "work-1",
    targetConversationId: "conv-1",
    responsibleBotId: "bot-1",
    author: { kind: "automation" as const, ruleId: "rule-1", label: "CI Watcher" },
    source: { sourceId: "src-1", revision: 1 },
    deliveryStatus: "delivered" as const,
    title: "Build succeeded",
    summary: "All packages clean.",
    evidenceRefs: [],
    withheldReason: null,
    version: 1,
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
  };

  const state = foldDomainProjectionStream([
    snapshot(3, {
      projectGrantRequests: [pendingGrant as never],
      automationReports: [report as never],
    }),
    delta(4, {
      kind: "upsert",
      entity: { entity: "project_grant_request", value: approvedGrant as never },
    }),
    delta(5, {
      kind: "remove",
      key: { entity: "automation_report", reportId: "report-1" as never },
      version: 2,
    }),
  ]);

  expect(state.projectGrantRequests["grant-req-1"]).toEqual(approvedGrant);
  expect(state.watermarks["project_grant_request:grant-req-1"]).toBe(2);
  expect(state.automationReports["report-1"]).toBeUndefined();
  expect(state.watermarks["automation_report:report-1"]).toBe(2);
});

it("keeps bot readers quiet across unrelated records but invalidates on resync", () => {
  const before = emptyDomainProjectionState;
  const after = { ...before, workItems: {}, watermarks: { item: 1 } };
  expect(sameDomainRecords(before, after, ["bots"])).toBe(true);
  expect(sameDomainRecords(before, after)).toBe(false);
  expect(sameDomainRecords(before, { ...before, bots: {} }, ["bots"])).toBe(false);
  expect(sameDomainRecords(before, { ...before, resync: { reason: "gap" } }, ["bots"])).toBe(false);
});

it("rebuilds a Room queue when visibility changes even without a binding event", () => {
  const room = decodeRoom({
    roomId: "room-1",
    conversationId: "conversation-1",
    name: "Room",
    coordinatorBotId: "bot-2",
    projectId: "project-1",
    nextSeq: 1,
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const member = decodeRoomMember({
    roomId: room.roomId,
    botId: "bot-1",
    status: "active",
    revision: 1,
    joinedAt: timestamp,
    removedAt: null,
    updatedAt: timestamp,
  });
  const scoped = decodeBinding({ ...binding(1), kind: "room_member", projectId: room.projectId });
  const pointer = decodeCurrent({
    ...currentBinding(1),
    scope: {
      kind: "room_member",
      roomId: room.roomId,
      botId: member.botId,
      scopeProjectId: room.projectId,
    },
  });
  const initial = foldDomainProjectionStream([
    snapshot(1, {
      bots: [bot(1)],
      rooms: [room],
      roomMembers: [member],
      grants: [grant(1)],
      bindings: [scoped],
      currentBindings: [pointer],
    }),
  ]);
  expect(selectThreadQueueRuns(initial, scoped.threadId)).toEqual([]);
  const queued = applyDomainProjectionStreamItem(
    initial,
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "execution_run",
        value: {
          version: 2,
          run: {
            id: "run-1",
            threadId: scoped.threadId,
            ordinal: 1,
            providerThreadId: null,
            userMessageId: "message-1",
            activeAttemptId: null,
            status: "queued",
            requestedAt: timestamp,
            startedAt: null,
          },
        },
      },
    }),
  );
  expect(selectThreadQueueRuns(queued, scoped.threadId)).toHaveLength(1);
  for (const entity of [
    { entity: "grant", value: grant(2) },
    { entity: "room", value: { ...room, projectId: null, revision: 2 } },
    {
      entity: "room_member",
      value: { ...member, status: "removed", removedAt: timestamp, revision: 2 },
    },
  ]) {
    const revoked = applyDomainProjectionStreamItem(queued, delta(3, { kind: "upsert", entity }));
    expect(revoked.executionRuns).toEqual({});
    expect(selectThreadQueueRuns(revoked, scoped.threadId)).toBeNull();
    expect(domainProjectionSubscribeRequest(revoked)).toEqual({ after: null });
  }
  const hidden = { ...initial, roomMembers: {} };
  expect(selectThreadQueueRuns(hidden, scoped.threadId)).toBeNull();
  const rejoined = applyDomainProjectionStreamItem(
    hidden,
    delta(3, {
      kind: "upsert",
      entity: { entity: "room_member", value: { ...member, revision: 2 } },
    }),
  );
  expect(rejoined.resync).toEqual({ reason: "gap" });
});

describe("table-driven projectionReducer fail-closed guards", () => {
  it("fails closed on unknown stream item kind when dispatched directly", () => {
    expect(() =>
      dispatchDomainProjectionStreamItem(emptyDomainProjectionState, {
        kind: "unknown_future_item",
      } as never),
    ).toThrow(/Unhandled domain projection stream item kind: unknown_future_item/);
  });

  it("fails closed on unknown delta entity type when dispatched directly", () => {
    const bootstrapped = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: { streamId: "stream-1", sequence: 1 },
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
        },
      }),
    );
    expect(() =>
      dispatchDomainProjectionStreamItem(bootstrapped, {
        kind: "delta",
        delta: {
          cursor: { streamId: "stream-1", sequence: 2 },
          event: {
            eventId: "evt-unknown-entity",
            occurredAt: "2026-01-01T00:00:00.000Z",
            change: {
              kind: "remove",
              key: { entity: "unknown_future_entity" },
              version: 1,
            },
          },
        },
      } as never),
    ).toThrow(/Unhandled domain projection entity: unknown_future_entity/);
  });
});
