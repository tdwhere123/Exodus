import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  McpCapabilityUnavailableError,
  PreviewAutomationUnavailableError,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../../src/protocol/command/McpInvocationContext.ts";

it.effect("reports other missing capabilities with the neutral error", () => {
  const invocation: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "provider-session-1",
    thread: {
      threadId: ThreadId.make("thread-1"),
      providerSessionId: "provider-session-1",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["preview"]),
    issuedAt: 1,
  };

  return Effect.gen(function* () {
    const error = yield* McpInvocationContext.requireMcpCapability("pull-requests").pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.flip,
    );

    expect(error).toBeInstanceOf(McpCapabilityUnavailableError);
    expect(error).toMatchObject({
      capability: "pull-requests",
      threadId: invocation.thread?.threadId,
    });

    const scope = yield* McpInvocationContext.requireMcpCapability("preview").pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
    );
    expect(scope).toBe(invocation);
  });
});

it.effect("refuses thread-owned capabilities to a caller signed in from outside a thread", () => {
  const invocation: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "client:session-1",
    thread: undefined,
    client: { sessionId: "session-1", label: "Claude Code", access: "auto" },
    capabilities: new Set(["preview", "orchestration"]),
    issuedAt: 1,
  };

  return Effect.gen(function* () {
    const error = yield* McpInvocationContext.requireThreadMcpCapability("preview").pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.flip,
    );
    expect(error).toBeInstanceOf(PreviewAutomationUnavailableError);
    expect(error).toMatchObject({ capability: "preview", environmentId: "environment-1" });
    expect(error.threadId).toBeUndefined();
  });
});

it("caps a client caller's writes at the approved access, narrowed by this request", () => {
  const client = (
    access: McpInvocationContext.McpClientCaller["access"],
    narrowedTo?: McpInvocationContext.ClientModes,
  ): McpInvocationContext.McpClientCaller => ({
    sessionId: "session-1",
    label: "Claude Code",
    access,
    narrowedTo,
  });

  expect(McpInvocationContext.clientModeCeiling(client("full-access"))).toEqual({
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  expect(
    McpInvocationContext.clientModeCeiling(
      client("full-access", { runtimeMode: "approval-required", interactionMode: "plan" }),
    ),
  ).toEqual({ runtimeMode: "approval-required", interactionMode: "plan" });
  expect(McpInvocationContext.clientModeCeiling(client("auto-accept-edits")).runtimeMode).toBe(
    "auto-accept-edits",
  );
});

it.each([undefined, "", "  "])(
  "uses an in-app link when outside clients have no hosted origin (%j)",
  (hostedAppUrl) => {
    const client: McpInvocationContext.McpClientCaller = {
      sessionId: "s1",
      label: "Outside client",
      access: "auto",
      hostedAppUrl,
    };
    const environmentId = EnvironmentId.make("env-1");
    const threadId = ThreadId.make("thread-1");
    expect(McpInvocationContext.threadLinkFor({ environmentId, client }, threadId, "Summary")).toBe(
      "[Summary](t3-thread://v2/env-1/thread-1)",
    );
  },
);

it("returns the explicitly configured hosted link for an outside client", () => {
  const client: McpInvocationContext.McpClientCaller = {
    sessionId: "s1",
    label: "Outside client",
    access: "auto",
    hostedAppUrl: "https://exodus.example.test",
  };
  const environmentId = EnvironmentId.make("env-1");
  const threadId = ThreadId.make("thread:1");
  expect(McpInvocationContext.threadLinkFor({ environmentId, client }, threadId, "Summary")).toBe(
    "https://exodus.example.test/threads/env-1/thread%3A1",
  );
});
