import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { AutomationGrant, SourceDisclosureGrant } from "@exodus/contracts/automation";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  LEGACY_OBSERVATION_SOURCE_KINDS,
  ObservationCrudCommands,
  ObservationSourceKind,
  ObservationSubscription,
  ObservationCoverageInterval,
  ObservationCursor,
  ObservationDelivery,
  ObservationProjectionSnapshot,
  ObservationProjectionSnapshotPage,
  ObservationProjectionStreamItem,
  ObservationRule,
  ThinObservationWakeHeader,
} from "@exodus/contracts/observation";

const now = "2026-11-26T00:00:00.000Z";
const earlier = "2026-11-25T23:00:00.000Z";

const decodeHeader = Schema.decodeUnknownSync(ThinObservationWakeHeader);
const encodeHeader = Schema.encodeSync(ThinObservationWakeHeader);
const decodeCursor = Schema.decodeUnknownSync(ObservationCursor);
const decodeInterval = Schema.decodeUnknownSync(ObservationCoverageInterval);
const decodeGrant = Schema.decodeUnknownSync(AutomationGrant);
const encodeGrant = Schema.encodeSync(AutomationGrant);
const decodeDisclosure = Schema.decodeUnknownSync(SourceDisclosureGrant);
const decodeRule = Schema.decodeUnknownSync(ObservationRule);
const encodeRule = Schema.encodeSync(ObservationRule);
const decodeDelivery = Schema.decodeUnknownSync(ObservationDelivery);
const encodeDelivery = Schema.encodeSync(ObservationDelivery);
const decodeStreamItem = Schema.decodeUnknownSync(ObservationProjectionStreamItem);
const encodeStreamItem = Schema.encodeSync(ObservationProjectionStreamItem);
const decodeSnapshot = Schema.decodeUnknownSync(ObservationProjectionSnapshot);
const decodeSnapshotPage = Schema.decodeUnknownSync(ObservationProjectionSnapshotPage);

it("requires explicit, bounded coverage for cursors and append-only intervals", () => {
  const isCursor = Schema.is(ObservationCursor);
  const base = {
    subscriptionId: "schedule",
    cursorValue: now,
    coveredFromAt: now,
    coveredThroughAt: now,
    lastSyncAt: now,
    version: 1,
  };
  assert.isTrue(isCursor({ ...base, coverageMode: "full_catchup", gapReason: null }));
  assert.isTrue(isCursor({ ...base, coverageMode: "latest_snapshot", gapReason: null }));
  assert.isTrue(
    isCursor({ ...base, coverageMode: "history_gap", gapReason: "Provider history expired" }),
  );
  assert.isFalse(isCursor({ ...base, coverageMode: "history_gap", gapReason: "   " }));
  assert.isFalse(
    isCursor({ ...base, coverageMode: "latest_snapshot", gapReason: "History expired" }),
  );
  assert.isFalse(
    isCursor({
      ...base,
      coverageMode: "full_catchup",
      gapReason: null,
      coveredFromAt: "2026-11-27T00:00:00.000Z",
    }),
  );

  const cursor = decodeCursor({ ...base, coverageMode: "full_catchup", gapReason: null });
  assert.equal(cursor.coverageMode, "full_catchup");

  const interval = decodeInterval({
    subscriptionId: "schedule",
    cursorVersion: 2,
    intervalOrdinal: 0,
    coverageMode: "history_gap",
    coveredFromAt: earlier,
    coveredThroughAt: now,
    gapReason: "Relay missed events",
    createdAt: now,
  });
  assert.equal(interval.cursorVersion, 2);
  assert.throws(() =>
    decodeInterval({ ...interval, coverageMode: "latest_snapshot", gapReason: "stale" }),
  );
  assert.throws(() => decodeInterval({ ...interval, coveredFromAt: "2026-11-27T00:00:00.000Z" }));
});

it("enforces bounded thin observation wake headers", () => {
  const input = {
    subscriptionId: "sub",
    ruleId: "rule-1",
    ruleVersion: 2,
    causalRootId: "root-1",
    causalDepth: 0,
    eventIds: ["event"],
    sourceRefs: [{ sourceId: "source", revision: 1 }],
    disclosureIds: ["disc-1"],
    summaryTitle: "Scheduled observation due",
    coverageMode: "full_catchup",
    occurredAt: now,
  } as const;
  const header = decodeHeader(input);
  assert.deepEqual(encodeHeader(header), input);
  const windowedInput = {
    ...input,
    totalMemberCount: 65,
    windowStartAt: "2026-11-26T00:00:00.000Z",
    windowEndAt: now,
  } as const;
  const windowed = decodeHeader(windowedInput);
  assert.deepEqual(encodeHeader(windowed), windowedInput);
  assert.throws(() => decodeHeader({ ...input, totalMemberCount: 0 }));
  assert.deepEqual(decodeHeader({ ...header, payload: { body: "raw payload" } }), header);
  assert.deepEqual(
    decodeHeader({ ...header, sourceRefs: [{ ...header.sourceRefs[0], text: "raw body" }] }),
    header,
  );
  assert.throws(() => decodeHeader({ ...header, summaryTitle: "X".repeat(257) }));
  assert.throws(() =>
    decodeHeader({
      ...header,
      eventIds: Array.from({ length: 65 }, (_, index) => `ev-${index}`),
    }),
  );
});

it("round-trips automation grants, disclosure grants, rules, deliveries, and scoped stream items", () => {
  const grant = {
    grantId: "grant-1",
    botId: "bot-1",
    projectId: "proj-1",
    ceiling: {
      schemaVersion: 1,
      sourceSelectors: [{ ownerKind: "project", projectId: "proj-1", sourceKind: "webhook" }],
      triggers: ["webhook"],
      allowedActions: [
        {
          schemaVersion: 1,
          executorKind: "bot_worker",
          toolIds: ["read_file"],
          audience: { kind: "restricted_work" },
        },
      ],
      allowedReportConversationIds: ["conv-report-1"],
      allowedToolIds: ["read_file"],
      runtimeCeiling: { maxRuntimeMode: "auto-accept-edits" },
      allowedAudiences: [{ kind: "restricted_work" }],
      minIntervalMs: 1000,
      quotaWindowMs: 60_000,
      maxRunsPerWindow: 5,
      maxCostUnitsPerWindow: null,
      maxConcurrency: 1,
      maxDepth: 2,
      maxFanOut: 3,
      allowWebhook: true,
      allowOfflineCatchup: false,
    },
    revision: 1,
    revokedAt: null,
    commandRequestId: "req-grant-1",
    createdAt: now,
    updatedAt: now,
  } as const;
  assert.deepEqual(encodeGrant(decodeGrant(grant)), grant);

  const disclosure = {
    disclosureId: "disc-1",
    targetBotId: "bot-1",
    ruleId: "rule-1",
    sourceId: "src-1",
    sourceRevision: 1,
    subscriptionId: null,
    expiresAt: null,
    revokedAt: null,
    revision: 1,
    commandRequestId: "req-disc-1",
    createdAt: now,
    updatedAt: now,
  } as const;
  assert.deepEqual(decodeDisclosure(disclosure) as unknown, disclosure);
  assert.throws(() => decodeDisclosure({ ...disclosure, subscriptionId: "sub-1" }));

  const rule = {
    ruleId: "rule-1",
    subscriptionId: "sub-1",
    executorKind: "bot_worker",
    responsibleBotId: "bot-1",
    targetProjectId: "proj-1",
    reportTargetConversationId: "conv-report-1",
    workflowName: null,
    creatorKind: "bot",
    grantId: "grant-1",
    grantRevision: 1,
    action: {
      schemaVersion: 1,
      executorKind: "bot_worker",
      subject: "Run check",
      params: { mode: "quick" },
      toolIds: ["read_file"],
      audience: { kind: "restricted_work" },
    },
    pendingProposal: null,
    resumeAfterSequence: 5,
    coalesceWindowMs: 0,
    offlineCatchupEnabled: false,
    maxWakesPerWindow: 3,
    quotaWindowMs: 60_000,
    status: "active",
    version: 1,
    createdAt: now,
    updatedAt: now,
  } as const;
  assert.deepEqual(encodeRule(decodeRule(rule)), rule);
  assert.throws(() => decodeRule({ ...rule, executorKind: "bot_conversation" }));
  assert.throws(() => decodeRule({ ...rule, grantId: null, grantRevision: null }));
  assert.throws(() => decodeRule({ ...rule, status: "awaiting_approval" }));

  const delivery = {
    deliveryId: "del-1",
    subscriptionId: "sub-1",
    ruleId: "rule-1",
    ruleVersion: 1,
    channel: "worker_execution",
    grantId: "grant-1",
    grantRevision: 1,
    coalesceKey: "ck-1",
    eventIds: ["ev-1"],
    sourceRefs: [{ sourceId: "src-1", revision: 1 }],
    sealedAction: {
      schemaVersion: 1,
      targetKind: "bot_worker",
      causalRootId: "root-1",
      causalParentId: null,
      causalDepth: 0,
      disclosures: [
        {
          disclosureId: "disc-1",
          sourceId: "src-1",
          sourceRevision: 1,
          subscriptionId: null,
          expiresAt: null,
        },
      ],
    },
    timingGeneration: "tgen-1",
    dueMonoMs: 100,
    claimGeneration: "cgen-1",
    claimedMonoMs: 120,
    status: "admitted",
    executionRef: "work-1",
    reason: null,
    createdAt: now,
    updatedAt: now,
  } as const;
  assert.deepEqual(encodeDelivery(decodeDelivery(delivery)), delivery);
  assert.throws(() => decodeDelivery({ ...delivery, status: "delivered" }));
  assert.throws(() => decodeDelivery({ ...delivery, status: "withheld_rule_paused" }));
  assert.throws(() => decodeDelivery({ ...delivery, channel: "bot_wake" }));

  const streamItem = {
    kind: "delta",
    delta: {
      cursor: { streamId: "stream-obs", sequence: 10 },
      eventId: "evt-obs-1",
      requestId: "req-1",
      occurredAt: now,
      change: {
        kind: "upsert",
        entity: { entity: "automation_grant", value: grant },
      },
    },
  } as const;
  assert.deepEqual(encodeStreamItem(decodeStreamItem(streamItem)), streamItem);
  assert.deepEqual(
    decodeStreamItem({
      kind: "snapshot_required",
      reason: "gap",
    }),
    { kind: "snapshot_required", reason: "gap" },
  );

  const fullSnapshot = {
    cursor: { streamId: "stream-obs", sequence: 10 },
    subscriptions: [],
    cursors: [],
    coverageIntervals: [],
    events: [],
    correlations: [],
    rules: [],
    deliveries: [],
    automationGrants: [grant],
    disclosureGrants: [],
  } as const;
  assert.deepEqual(
    encodeStreamItem(decodeStreamItem({ kind: "snapshot", snapshot: fullSnapshot })),
    { kind: "snapshot", snapshot: fullSnapshot },
  );
  assert.equal(decodeSnapshot(fullSnapshot).cursor.sequence, 10);
  assert.throws(() => decodeSnapshot({ subscriptions: [] }));
  assert.throws(() =>
    decodeSnapshot({
      cursor: { streamId: "stream-obs", sequence: 10 },
      subscriptions: [],
    }),
  );

  const pageFrame = {
    kind: "snapshotPage",
    cursor: { streamId: "stream-obs", sequence: 10 },
    pageIndex: 0,
    totalPages: 2,
    isLastPage: false,
    automationGrants: [grant],
  } as const;
  assert.deepEqual(encodeStreamItem(decodeStreamItem(pageFrame)), pageFrame);
  assert.equal(decodeSnapshotPage(pageFrame).isLastPage, false);
  assert.throws(() =>
    decodeSnapshotPage({
      kind: "snapshotPage",
      cursor: { streamId: "stream-obs", sequence: 10 },
      pageIndex: 1,
      totalPages: 2,
      isLastPage: false,
    }),
  );
});

const decodeSourceKind = Schema.decodeUnknownSync(ObservationSourceKind);
const decodeCrudEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
const encodeCrudEnvelope = Schema.encodeSync(CommandEnvelope);

it("accepts legacy and namespaced observation source kinds", () => {
  for (const kind of [
    ...LEGACY_OBSERVATION_SOURCE_KINDS,
    "builtin.schedule",
    "connector.email",
    "unknown.feed",
  ]) {
    assert.equal(decodeSourceKind(kind), kind);
  }
  for (const kind of [
    "email",
    "connector.Email",
    "connector.email.part",
    "connector.-email",
    "connector.email-",
    "connector.email ",
    "connector_email",
    `a.${"b".repeat(127)}`,
  ]) {
    assert.throws(() => decodeSourceKind(kind));
  }
});

it("round trips each observation CRUD envelope and rejects excess fields", () => {
  const subscriptionId = "sub-crud";
  const ruleId = "rule-crud";
  const sub = { subscriptionId };
  const rule = { subscriptionId, ruleId };
  const payloads = {
    "observation.subscription.create": {
      ...sub,
      sourceKind: "unknown.feed",
      targetKey: "feed",
      credentialScopeKey: "identity",
      filterDigest: "all",
      ownerKind: "user_private",
      ownerId: "user",
      projectId: null,
    },
    "observation.subscription.update": { ...sub, credentialScopeKey: "rotated", nextDueAt: null },
    "observation.subscription.pause": sub,
    "observation.subscription.resume": { ...sub, nextDueAt: now },
    "observation.subscription.delete": sub,
    "automation.rule.create": {
      ...rule,
      executorKind: "bot_worker",
      responsibleBotId: "bot",
      targetProjectId: null,
      workflowName: null,
      action: {
        schemaVersion: 1,
        executorKind: "bot_worker",
        subject: "Review observation",
        params: {},
        toolIds: [],
        audience: { kind: "user_private" },
      },
    },
    "automation.rule.update": { ...rule, grantId: null, maxWakesPerWindow: 1 },
    "automation.rule.pause": rule,
    "automation.rule.resume": rule,
    "automation.rule.revoke": rule,
  } satisfies Record<(typeof ObservationCrudCommands)[number], object>;
  for (const command of ObservationCrudCommands) {
    const creates = command.endsWith(".create");
    const encoded = {
      requestId: "req-crud",
      command,
      ...(creates ? {} : { expectedVersion: 1 }),
      payload: payloads[command],
    };
    assert.deepEqual<unknown>(encodeCrudEnvelope(decodeCrudEnvelope(encoded)), encoded);
    assert.throws(() => decodeCrudEnvelope({ ...encoded, actor: "user" }));
    assert.throws(() =>
      decodeCrudEnvelope({ ...encoded, payload: { ...encoded.payload, extra: true } }),
    );
    const { expectedVersion: _expectedVersion, ...withoutVersion } = encoded;
    assert.throws(() =>
      decodeCrudEnvelope(creates ? { ...encoded, expectedVersion: 1 } : withoutVersion),
    );
  }
});

it.each(["schedule", "builtin.schedule"])(
  "retains removed host %s declarations only while inactive and unscheduled",
  (sourceKind) => {
    const valid = Schema.is(ObservationSubscription);
    const host = {
      subscriptionId: "host-schedule",
      sourceKind,
      targetKey: "workflow:review",
      credentialScopeKey: "workflow",
      filterDigest: "review",
      ownerKind: "user_private",
      ownerId: "user",
      projectId: null,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "paused",
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    assert.isTrue(valid(host));
    assert.isFalse(valid({ ...host, status: "active" }));
    assert.isFalse(valid({ ...host, nextDueAt: now }));
    assert.isFalse(valid({ ...host, credentialScopeKey: "user:personal" }));
    assert.isFalse(valid({ ...host, credentialScopeKey: "user:personal", status: "active" }));
    assert.isTrue(
      valid({
        ...host,
        credentialScopeKey: "user:personal",
        status: "active",
        schedule: { type: "interval", everyMs: 60_000 },
        nextDueAt: now,
      }),
    );
  },
);
