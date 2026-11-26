import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  AuthorizationDecision,
  AuthorizationDenyReason,
  AuthorizationSubject,
  BotProjectGrantActor,
  BotProjectGrantPayload,
  ExecutionCallerContext,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
  ThreadOrProjectTarget,
} from "../../src/exodus/authorization.ts";

const timestamp = "2026-03-04T00:00:00.000Z";
const decodeGrant = Schema.decodeUnknownSync(BotProjectGrantPayload);
const decodeCaller = Schema.decodeUnknownSync(ExecutionCallerContext);
const decodeDecision = Schema.decodeUnknownSync(AuthorizationDecision);
const decodeTarget = Schema.decodeUnknownSync(ThreadOrProjectTarget);

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

describe("Exodus authorization contracts", () => {
  it("round-trips user grant and revoke payloads and rejects blank identity fields", () => {
    expect(GrantBotProjectCommand).toBe("bot.project.grant");
    expect(RevokeBotProjectCommand).toBe("bot.project.revoke");
    const payload = {
      botId: "bot-1",
      projectId: "project-1",
      reason: "User granted project access",
      actor: { kind: "user" },
    } as const;
    expectRoundTrip(BotProjectGrantPayload, payload);
    expectRoundTrip(BotProjectGrantActor, payload.actor);
    expectRoundTrip(BotProjectGrantPayload, { ...payload, actor: { kind: "model" } });
    expect(() => decodeGrant({ ...payload, botId: "  " })).toThrow();
    expect(() => decodeGrant({ ...payload, projectId: "" })).toThrow();
    expect(() => decodeGrant({ ...payload, reason: " \t " })).toThrow();
    expect(() => decodeGrant({ ...payload, actor: { kind: "peer" } })).toThrow();
  });

  it("requires a persisted binding identity and never accepts a prompt or mention as the caller", () => {
    const caller = {
      bindingId: "binding-1",
      conversationId: "conversation-1",
      botId: "bot-1",
      kind: "bot_main",
      generation: 1,
      projectId: "project-1",
      threadId: "thread-1",
    } as const;
    expectRoundTrip(ExecutionCallerContext, caller);
    expectRoundTrip(ExecutionCallerContext, { ...caller, projectId: null, kind: "room_member" });
    expect(() => decodeCaller({ ...caller, bindingId: " " })).toThrow();
    expect(() => decodeCaller({ ...caller, generation: 0 })).toThrow();
    expect(() =>
      decodeCaller({ prompt: "talk as @bot-1", projectId: "project-1", threadId: "thread-1" }),
    ).toThrow();
  });

  it("round-trips allow and deny decisions and thread or project tool targets", () => {
    expectRoundTrip(AuthorizationSubject, "native");
    expectRoundTrip(AuthorizationDecision, { decision: "allow", subject: "native" });
    expectRoundTrip(AuthorizationDecision, { decision: "allow", subject: "exodus" });
    for (const reason of [
      "bot_not_active",
      "binding_invalidated",
      "project_grant_missing",
      "project_grant_revoked",
      "source_scope_denied",
      "cross_conversation_denied",
      "worker_scope_denied",
      "fork_scope_denied",
      "room_membership_denied",
    ] as const satisfies ReadonlyArray<(typeof AuthorizationDenyReason)["Encoded"]>) {
      expectRoundTrip(AuthorizationDecision, { decision: "deny", reason });
    }
    expect(() => decodeDecision({ decision: "allow" })).toThrow();
    expect(() => decodeDecision({ decision: "deny", reason: timestamp })).toThrow();
    expectRoundTrip(ThreadOrProjectTarget, { projectId: "project-1" });
    expectRoundTrip(ThreadOrProjectTarget, { threadId: "thread-1", projectId: "project-1" });
    expect(decodeTarget({ threadId: "thread-1" })).toEqual({ threadId: "thread-1" });
  });
});
