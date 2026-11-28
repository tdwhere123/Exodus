import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import * as HostProcess from "@exodus/shared/HostProcess";
import { foreignSubprocessEnvironment } from "@exodus/shared/testing/subprocessEnvironment";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import {
  piUsageFormat,
  resolveInstanceTerminalEnvironment,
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
