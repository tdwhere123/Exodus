import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  DomainProjectionChange,
  DomainProjectionSnapshot,
  DomainProjectionStreamItem,
} from "@exodus/contracts/protocol/projection";

const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const encodeStreamItem = Schema.encodeSync(DomainProjectionStreamItem);
const decodeChange = Schema.decodeUnknownSync(DomainProjectionChange);
const encodeChange = Schema.encodeSync(DomainProjectionChange);
const decodeSnapshot = Schema.decodeUnknownSync(DomainProjectionSnapshot);

const timestamp = "2026-11-26T00:00:00.000Z";

it("round-trips a bounded Main pointer replacement through the existing queue-safe wire schema", () => {
  const binding = {
    bindingId: "binding-main",
    conversationId: "conversation-main",
    botId: "bot-main",
    kind: "bot_main",
    generation: 1,
    projectId: null,
    threadId: "thread-main",
    status: "valid",
    invalidationReason: null,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  } as const;
  const entry = {
    version: 5,
    run: {
      id: "run-main",
      threadId: binding.threadId,
      ordinal: 1,
      providerThreadId: null,
      userMessageId: "message-main",
      activeAttemptId: null,
      status: "queued",
      requestedAt: timestamp,
      startedAt: null,
      outputSchema: true,
    },
  } as const;
  const wire = {
    kind: "main_queue_delta",
    binding,
    executionRuns: [entry],
    delta: {
      cursor: { streamId: "exodus", sequence: 5 },
      event: {
        eventId: "event-main-swap",
        requestId: null,
        occurredAt: timestamp,
        change: {
          kind: "upsert",
          entity: {
            entity: "current_binding",
            value: {
              scope: { kind: "conversation", conversationId: binding.conversationId },
              bindingId: binding.bindingId,
              version: 1,
              updatedAt: timestamp,
            },
          },
        },
      },
    },
  } as const;
  assert.deepEqual(encodeStreamItem(decodeStreamItem(wire)), wire);
  assert.throws(() => decodeStreamItem({ ...wire, executionRuns: undefined }));
  assert.throws(() =>
    decodeStreamItem({ ...wire, executionRuns: Array.from({ length: 129 }, () => entry) }),
  );
});

it("round-trips keyed versioned bot_readiness upserts and removals in domain projection deltas", () => {
  const readyChange = {
    kind: "upsert",
    entity: {
      entity: "bot_readiness",
      version: 2,
      value: {
        botId: "bot-1",
        status: "ready",
        model: { instanceId: "pi", model: "claude-sonnet-4-5", effort: "medium" },
        reason: null,
      },
    },
  } as const;
  assert.deepEqual(encodeChange(decodeChange(readyChange)), readyChange);

  const removeChange = {
    kind: "remove",
    key: { entity: "bot_readiness", botId: "bot-1" },
    version: 3,
  } as const;
  assert.deepEqual(encodeChange(decodeChange(removeChange)), removeChange);

  const streamItem = {
    kind: "delta",
    delta: {
      cursor: { streamId: "exodus", sequence: 7 },
      event: {
        eventId: "evt-readiness-2",
        requestId: null,
        occurredAt: timestamp,
        change: readyChange,
      },
    },
  } as const;
  assert.deepEqual(encodeStreamItem(decodeStreamItem(streamItem)), streamItem);

  assert.throws(() =>
    decodeChange({
      kind: "upsert",
      entity: {
        entity: "bot_readiness",
        version: 0,
        value: readyChange.entity.value,
      },
    }),
  );

  const snapshot = decodeSnapshot({
    cursor: { streamId: "exodus", sequence: 7 },
    bots: [],
    grants: [],
    conversations: [],
    bindings: [],
    currentBindings: [],
    botReadiness: [readyChange.entity.value],
  });
  assert.equal(snapshot.botReadiness?.length, 1);
});

it("round-trips projectGrantRequests and automationReports in domain projection deltas and snapshots", () => {
  const grantRequest = {
    requestId: "grant-req-1",
    targetKind: "worker_dispatch",
    botId: "bot-1",
    projectId: "proj-1",
    conversationId: "conv-1",
    workItemId: "work-1",
    status: "pending",
    reason: null,
    decidedAt: null,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  } as const;
  const grantUpsert = {
    kind: "upsert",
    entity: { entity: "project_grant_request", value: grantRequest },
  } as const;
  assert.deepEqual(encodeChange(decodeChange(grantUpsert)), grantUpsert);

  const report = {
    kind: "automation_report",
    reportId: "report-1",
    ruleId: "rule-1",
    deliveryId: "delivery-1",
    workItemId: "work-1",
    targetConversationId: "conv-1",
    responsibleBotId: "bot-1",
    author: { kind: "automation", ruleId: "rule-1", label: "Nightly Audit" },
    source: { sourceId: "src-1", revision: 1 },
    deliveryStatus: "delivered",
    title: "Nightly audit passed",
    summary: "No failures observed.",
    evidenceRefs: [],
    withheldReason: null,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  } as const;
  const reportUpsert = {
    kind: "upsert",
    entity: { entity: "automation_report", value: report },
  } as const;
  assert.deepEqual(encodeChange(decodeChange(reportUpsert)), reportUpsert);

  const removeGrant = {
    kind: "remove",
    key: { entity: "project_grant_request", requestId: "grant-req-1" },
    version: 2,
  } as const;
  assert.deepEqual(encodeChange(decodeChange(removeGrant)), removeGrant);

  const snapshot = decodeSnapshot({
    cursor: { streamId: "exodus", sequence: 8 },
    bots: [],
    grants: [],
    conversations: [],
    bindings: [],
    currentBindings: [],
    projectGrantRequests: [grantRequest],
    automationReports: [report],
  });
  assert.equal(snapshot.projectGrantRequests?.length, 1);
  assert.equal(snapshot.automationReports?.length, 1);
});
