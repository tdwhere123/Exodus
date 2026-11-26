import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@exodus/contracts";
import {
  BindingId,
  BotId,
  ConversationId,
  type ExecutionCallerContext,
} from "@exodus/contracts/exodus";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { SourceAuthorization } from "../../src/exodus/authorization/SourceAuthorization.ts";
import { resolvePolicyTier } from "../../src/exodus/tool-policy/toolExposurePolicy.ts";
import * as McpInvocationContext from "../../src/mcp/McpInvocationContext.ts";
import * as McpToolExposure from "../../src/mcp/McpToolExposure.ts";

const makeNativeScope = (id: string): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("env-test"),
  requestNamespace: id,
  thread: {
    threadId: ThreadId.make(`thread-${id}`),
    providerSessionId: `session-${id}`,
    providerInstanceId: ProviderInstanceId.make("local-pi"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const makeExecutionScope = (input: {
  readonly id: string;
  readonly caller: ExecutionCallerContext;
  readonly allowedToolIds: ReadonlyArray<string>;
}): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("env-test"),
  requestNamespace: input.id,
  thread: {
    threadId: input.caller.threadId,
    providerSessionId: `session-${input.id}`,
    providerInstanceId: ProviderInstanceId.make("local-pi"),
    execution: {
      runId: RunId.make(`run-${input.id}`),
      bindingId: input.caller.bindingId,
      bindingGeneration: input.caller.generation,
    },
  },
  executionKind: input.caller.kind,
  executionToolIds: new Set(input.allowedToolIds),
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const projectA = ProjectId.make("project:granted");
const baseCaller: ExecutionCallerContext = {
  bindingId: BindingId.make("binding:main"),
  conversationId: ConversationId.make("conversation:main"),
  botId: BotId.make("bot:main"),
  kind: "bot_main",
  generation: 1,
  projectId: projectA,
  threadId: ThreadId.make("thread:main"),
};

it.effect("isolates loaded search results per session and honors search predicate", () =>
  Effect.gen(function* () {
    let announcements = 0;
    const exposure = McpToolExposure.make(
      () => [
        { name: "pull_request_list", description: "List pull requests in a project." },
        { name: "exodus_create_bots", description: "Create bots." },
        { name: McpToolExposure.TOOL_SEARCH, description: "Search deferred tools." },
      ],
      () =>
        Effect.sync(() => {
          announcements += 1;
        }),
    );

    const restricted = yield* exposure.search(
      "session-a",
      "pull_request",
      (name) => name !== "pull_request_list",
    );
    expect(restricted).toEqual([]);
    expect(announcements).toBe(0);
    expect(exposure.isLoaded("session-a", "pull_request_list")).toBe(false);

    const found = yield* exposure.search("session-a", "pull_request");
    expect(found.map((item) => item.name)).toEqual(["pull_request_list"]);
    expect(announcements).toBe(1);
    expect(exposure.isLoaded("session-a", "pull_request_list")).toBe(true);
    expect(exposure.isLoaded("session-b", "pull_request_list")).toBe(false);
    expect(exposure.isListed("session-a", "delegate_task")).toBe(true);
  }),
);

it.effect("resolves live SourceAuthorization grant and fails closed without live caller", () =>
  Effect.gen(function* () {
    let caller: ExecutionCallerContext | undefined = baseCaller;
    let grantDecision: "allow" | "deny" = "allow";

    const layer = Layer.mock(SourceAuthorization)({
      readLiveCallerByThread: () => Effect.succeed(caller),
      authorizeProjectAccess: () =>
        Effect.succeed(
          grantDecision === "allow"
            ? { decision: "allow" as const, subject: "exodus" as const }
            : { decision: "deny" as const, reason: "project_grant_missing" as const },
        ),
    });

    const nativeSession = yield* McpToolExposure.resolveInvocationPolicySession(
      makeNativeScope("native"),
      { deferredToolSearchEnabled: true },
    ).pipe(Effect.provide(layer));
    expect(nativeSession.kind).toBe("native_thread");
    expect(resolvePolicyTier(nativeSession, "pull_request_list")).toBe("deferred");

    const grantedScope = makeExecutionScope({
      id: "granted",
      caller: baseCaller,
      allowedToolIds: ["mcp__exodus__pull_request_list", "mcp__exodus__exodus_create_bots"],
    });
    const grantedSession = yield* McpToolExposure.resolveInvocationPolicySession(grantedScope, {
      deferredToolSearchEnabled: true,
    }).pipe(Effect.provide(layer));
    expect(grantedSession.hasActiveProjectGrant).toBe(true);
    expect(grantedSession.isMainBot).toBe(true);
    expect(resolvePolicyTier(grantedSession, "pull_request_list")).toBe("deferred");

    grantDecision = "deny";
    const revokedScope = makeExecutionScope({
      id: "revoked",
      caller: baseCaller,
      allowedToolIds: ["mcp__exodus__pull_request_list"],
    });
    const revokedSession = yield* McpToolExposure.resolveInvocationPolicySession(revokedScope, {
      deferredToolSearchEnabled: true,
    }).pipe(Effect.provide(layer));
    expect(revokedSession.hasActiveProjectGrant).toBe(false);
    expect(resolvePolicyTier(revokedSession, "pull_request_list")).toBe("forbidden");

    caller = undefined;
    const missingCallerScope = makeExecutionScope({
      id: "missing-caller",
      caller: baseCaller,
      allowedToolIds: ["mcp__exodus__update_self_agreement"],
    });
    const closedSession = yield* McpToolExposure.resolveInvocationPolicySession(
      missingCallerScope,
      { deferredToolSearchEnabled: true },
    ).pipe(Effect.provide(layer));
    expect(closedSession.failClosed).toBe(true);
    expect(resolvePolicyTier(closedSession, "update_self_agreement")).toBe("forbidden");

    const noAuthScope = makeExecutionScope({
      id: "no-auth",
      caller: baseCaller,
      allowedToolIds: ["mcp__exodus__update_self_agreement"],
    });
    const noAuthSession = yield* McpToolExposure.resolveInvocationPolicySession(noAuthScope, {
      deferredToolSearchEnabled: true,
    });
    expect(noAuthSession.failClosed).toBe(true);
    expect(resolvePolicyTier(noAuthSession, "update_self_agreement")).toBe("forbidden");
  }),
);

it.effect("retries a failed authorization lookup within the same request", () =>
  Effect.gen(function* () {
    let attempts = 0;
    const scope = makeExecutionScope({ id: "retry", caller: baseCaller, allowedToolIds: [] });
    const check = McpToolExposure.resolveInvocationPolicySession(scope, { deferredToolSearchEnabled: true });
    const auth = Layer.mock(SourceAuthorization)({
      readLiveCallerByThread: () => ++attempts === 1
        ? Effect.fail({ _tag: "internal_fault" } as const)
        : Effect.succeed(baseCaller),
      authorizeProjectAccess: () => Effect.succeed({ decision: "allow", subject: "exodus" }),
    });
    expect((yield* check.pipe(Effect.provide(auth))).failClosed).toBe(true);
    expect((yield* check.pipe(Effect.provide(auth))).hasActiveProjectGrant).toBe(true);
    expect(attempts).toBe(2);
  }),
);
