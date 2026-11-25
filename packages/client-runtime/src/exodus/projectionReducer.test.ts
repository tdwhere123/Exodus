import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  Bot,
  BotModelReadiness,
  BotProjectGrant,
  BotSkillConfig,
  ChapterAnchorProjection,
  Conversation,
  CurrentExecutionBinding,
  DomainProjectionStreamItem,
  ExecutionBindingProjection,
  ProjectionCursor,
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/exodus";

import {
  applyDomainProjectionStreamItem,
  currentBindingKey,
  domainProjectionSubscribeRequest,
  emptyDomainProjectionState,
  foldDomainProjectionStream,
  grantKey,
  skillConfigKey,
} from "./index.ts";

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
        initiator: { kind: "user" },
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
