import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import * as HostProcess from "@exodus/shared/HostProcess";
import { foreignSubprocessEnvironment } from "@exodus/shared/testing/subprocessEnvironment";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { piCompactionCompletion } from "../../../src/server/execution/compaction.ts";
import {
  captureSelectionBaseline,
  createPiSelectionState,
  getModelContextWindow,
} from "../../../src/server/execution/modelSelection.ts";
import {
  piUsageFormat,
  resolveInstanceTerminalEnvironment,
  settledPiMessageUsage,
  settledPiTurnUsage,
} from "../../../src/server/execution/usage.ts";

it("keeps reported transcript tokens and marks missing input or output incomplete", () => {
  const parse = (usage: Record<string, number>) =>
    piUsageFormat.parseLine(
      JSON.stringify({
        type: "usage",
        id: "usage-record",
        timestamp: "2026-11-26T00:00:00Z",
        provider: "fixture",
        model: "model",
        usage,
      }),
      { sessionId: "fixture-session" },
    );
  expect(parse({ output: 12 })[0]).toMatchObject({
    incomplete: true,
    totals: { outputTokens: 12 },
  });
  expect(parse({ input: 9, reasoning: 2 })[0]).toMatchObject({
    incomplete: true,
    totals: { uncachedInputTokens: 9, outputTokens: 2, reasoningTokens: 2 },
  });
  expect(parse({ input: 0 })[0]).toMatchObject({
    incomplete: true,
    totals: { uncachedInputTokens: 0 },
  });
  expect(parse({ input: 0, output: 12 })[0]).not.toHaveProperty("incomplete");
  expect(parse({})).toEqual([]);
});

it.layer(NodeServices.layer)("Pi terminal environment", (it) => {
  it.effect(
    "returns only the instance directory defaults when the caller provides no variables",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const baseDir = path.resolve("isolated-exodus");
        const agentDir = path.join(baseDir, "pi", "agent");
        const environment = yield* resolveInstanceTerminalEnvironment(
          PI_DRIVER_KIND,
          [],
          baseDir,
          path,
        ).pipe(
          Effect.provideService(HostProcess.Environment, {
            ...foreignSubprocessEnvironment,
            EXODUS_AUTH_TOKEN: "host-auth-fixture",
            PORT: "5173",
            VITE_DEV_SERVER_URL: "http://localhost:5173",
            TMUX: "host-tmux-fixture",
            TERM_PROGRAM: "host-terminal-fixture",
            PI_CODING_AGENT_DIR: "/other-agent",
            PI_CODING_AGENT_SESSION_DIR: "/other-sessions",
          }),
        );
        assert.deepEqual(environment, {
          PI_CODING_AGENT_DIR: agentDir,
          PI_CODING_AGENT_SESSION_DIR: path.join(agentDir, "sessions"),
        });
      }),
  );

  it.effect.each([
    {
      label: "instance agent directory",
      platform: "linux",
      instance: [{ name: "PI_CODING_AGENT_DIR", value: "/alternate", sensitive: false }],
      overlay: undefined,
      expectedSessionDir: undefined,
    },
    {
      label: "caller agent directory overriding the instance agent directory",
      platform: "linux",
      instance: [{ name: "PI_CODING_AGENT_DIR", value: "/instance-agent", sensitive: false }],
      overlay: { PI_CODING_AGENT_DIR: "/alternate" },
      expectedSessionDir: undefined,
    },
    {
      label: "case-insensitive caller agent directory on Windows",
      platform: "win32",
      instance: [],
      overlay: { pi_coding_agent_dir: "/alternate" },
      expectedSessionDir: undefined,
    },
    {
      label: "explicit caller session directory",
      platform: "linux",
      instance: [{ name: "PI_CODING_AGENT_DIR", value: "/alternate", sensitive: false }],
      overlay: { PI_CODING_AGENT_SESSION_DIR: "/explicit-sessions" },
      expectedSessionDir: "/explicit-sessions",
    },
  ] as const)(
    "resolves sessions with the $label",
    ({ platform, instance, overlay, expectedSessionDir }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const env = yield* resolveInstanceTerminalEnvironment(
          PI_DRIVER_KIND,
          instance,
          path.resolve("isolated-exodus"),
          path,
          overlay,
        ).pipe(Effect.provideService(HostProcess.Platform, platform));
        assert.deepEqual(env, {
          PI_CODING_AGENT_DIR: "/alternate",
          PI_CODING_AGENT_SESSION_DIR: expectedSessionDir ?? path.join("/alternate", "sessions"),
        });
      }),
  );
});

it("keeps same-turn summary and held reply counters separate from context estimates", () => {
  const summary = settledPiMessageUsage({ usage: { input: 9, cacheRead: 3, output: 7 } });
  const answer = settledPiMessageUsage({
    usage: { input: 8, cacheWrite: 2, output: 5, reasoning: 1 },
  });
  expect(settledPiTurnUsage(undefined, answer)).toBe(answer);
  expect(settledPiTurnUsage(summary, undefined)).toBe(summary);
  expect(settledPiTurnUsage(summary, answer)).toEqual({
    usageScope: "main_agent",
    hasSubagents: false,
    usageStatus: "complete",
    inputTokens: 22,
    outputTokens: 12,
    cachedInputTokens: 3,
    cacheCreationTokens: 2,
    reasoningTokens: 1,
  });
  expect(settledPiTurnUsage(null, answer)).toEqual({ ...answer, usageStatus: "partial" });
  expect(settledPiTurnUsage(summary, null)).toEqual({ ...summary, usageStatus: "partial" });
  expect(settledPiTurnUsage(null, null)).toBeUndefined();
  const partial = settledPiMessageUsage({ usage: { input: 9 } });
  expect(settledPiTurnUsage(partial, partial)).toEqual({
    usageScope: "main_agent",
    hasSubagents: false,
    usageStatus: "partial",
    inputTokens: 18,
  });
});

it.effect("only accepts positive safe model capacities reported by Pi", () =>
  Effect.gen(function* () {
    const state = createPiSelectionState();
    const models = [1.75, 0, 2 ** 53, "128", 128].map((contextWindow, index) => ({
      provider: "local",
      id: String(index),
      contextWindow,
    }));
    yield* captureSelectionBaseline(() => Effect.succeed({ models }), state, { model: models[0] });
    expect(state.contextWindow).toBeNull();
    expect([...state.modelContextWindows]).toEqual([["local/4", 128]]);
    expect(getModelContextWindow(state, "default")).toBeUndefined();
  }),
);

it("keeps zero estimates distinct from unknown counters and billed summary usage", () => {
  const result = { summary: "done", tokensBefore: 2 ** 53, estimatedTokensAfter: 0 };
  const event = piCompactionCompletion({ result }, "manual", DateTime.makeUnsafe(0));
  expect(event.tokensBefore).toBeUndefined();
  expect(event.tokensAfter).toBe(0);
  expect(settledPiMessageUsage(result)).toBeUndefined();
});
