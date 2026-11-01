import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ActorRefSchema,
  ERROR_CODES,
  ErrorCode,
  SourceRefSchema,
  WorkOutcomeSchema,
  AgentIdSchema,
} from "./index.js";

test("error codes include the design-required set", () => {
  const required = [
    "VALIDATION",
    "NOT_FOUND",
    "UNAUTHORIZED",
    "FORBIDDEN",
    "REVISION_CONFLICT",
    "IDEMPOTENCY_CONFLICT",
    "APPROVAL_REQUIRED",
    "APPROVAL_EXPIRED",
    "RESOURCE_LIMIT",
    "BUDGET_EXHAUSTED",
    "MODEL_UNAVAILABLE",
    "TOOL_UNAVAILABLE",
    "UNSUPPORTED_CAPABILITY",
    "EFFECT_UNKNOWN",
    "STORAGE_UNAVAILABLE",
    "RUNTIME_INCOMPATIBLE",
  ];
  for (const code of required) {
    assert.equal((ErrorCode as Record<string, string>)[code], code);
    assert.ok(ERROR_CODES.includes(code as (typeof ERROR_CODES)[number]));
  }
});

test("ActorRef / SourceRef / WorkOutcome parse", () => {
  const actor = ActorRefSchema.parse({ kind: "agent", id: "ag-1" });
  assert.equal(actor.kind, "agent");

  const source = SourceRefSchema.parse({
    namespace: "room",
    sourceId: "src-1",
    revision: "1",
    digest: "abc",
    originalAuthor: actor,
    conversationRef: null,
    observedAt: "2026-11-02T00:00:00.000Z",
    eventAt: null,
    fidelity: "original",
  });
  assert.equal(source.namespace, "room");

  const outcome = WorkOutcomeSchema.parse({
    workItemId: "wi-1",
    attemptId: "at-1",
    assignmentEpoch: 0,
    status: "succeeded",
    summary: "ok",
    artifactIds: [],
    verificationIds: [],
    unresolved: [],
  });
  assert.equal(outcome.status, "succeeded");
});

test("AgentId rejects empty", () => {
  assert.throws(() => AgentIdSchema.parse(""));
});
