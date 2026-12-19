import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import {
  ProviderInstanceId,
  type ResolvedProviderInstanceEnvironment,
} from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as TestProviderHost from "@exodus/provider-testing/TestProviderHost";
import type { PiSettings } from "../../src/settings.ts";
import { PiDriver } from "../../src/server/driver.ts";
import { runtimePortsLayer } from "./runtimePorts.testkit.ts";

const layerTest = Layer.mergeAll(
  runtimePortsLayer,
  TestProviderHost.layer({
    cwd: "/machine",
    settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
    runBackgroundWork: false,
  }),
  IdAllocator.layer,
  McpProviderSessions.layer,
  ProviderLatestVersions.layer,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected HTTP")),
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

const decodeRequest = Schema.decodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encoder = new TextEncoder();
const personalSkill = {
  name: "skill:personal",
  source: "skill",
  sourceInfo: { scope: "user", path: "/home/.pi/agent/skills/personal/SKILL.md" },
};

const makePiSpawner = Effect.fnUntraced(function* (
  discovery: { readonly state?: unknown; readonly models?: ReadonlyArray<unknown> } = {},
) {
  const pendingCommand = yield* Deferred.make<void>();
  const launches: Array<ChildProcess.StandardCommand> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      assert.isTrue(ChildProcess.isStandardCommand(command));
      if (!ChildProcess.isStandardCommand(command)) return yield* Effect.die("Unexpected pipeline");
      launches.push(command);
      const version = command.args.includes("--version");
      const stdout = yield* Queue.unbounded<Uint8Array>();
      const cwd = command.options.cwd;
      return ChildProcessSpawner.makeHandle({
        // Outside the valid PID range, so transport cleanup cannot signal a real process.
        pid: ChildProcessSpawner.ProcessId(999_999_999),
        exitCode: version ? Effect.succeed(ChildProcessSpawner.ExitCode(0)) : Effect.never,
        isRunning: Effect.succeed(!version),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: Uint8Array) => {
          const request = decodeRequest(new TextDecoder().decode(chunk).trim());
          if (cwd === "/pending" && request.type === "get_commands") {
            return Deferred.succeed(pendingCommand, undefined).pipe(Effect.asVoid);
          }
          const failed = cwd === "/failed" && request.type === "get_commands";
          const data =
            request.type === "get_commands"
              ? {
                  commands: [
                    personalSkill,
                    ...(cwd?.endsWith("/pi-status-probe")
                      ? []
                      : [
                          {
                            name: `skill:${cwd?.slice(1)}`,
                            source: "skill",
                            sourceInfo: {
                              scope: "project",
                              path: `${cwd}/.agents/skills/SKILL.md`,
                            },
                          },
                          { name: `prompt-${cwd?.slice(1)}`, source: "prompt" },
                        ]),
                  ],
                }
              : request.type === "get_available_models"
                ? { models: discovery.models ?? [{ provider: "test", id: "model" }] }
                : request.type === "get_state"
                  ? (discovery.state ?? {})
                  : {};
          return Queue.offer(
            stdout,
            encoder.encode(
              `${JSON.stringify({ type: "response", id: request.id, success: !failed, data, ...(failed ? { error: "commands unavailable" } : {}) })}\n`,
            ),
          ).pipe(Effect.asVoid);
        }),
        stdout: version ? Stream.succeed(encoder.encode("pi 1.0.2\n")) : Stream.fromQueue(stdout),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { spawner, launches, pendingCommand };
});

const create = (
  config: Partial<PiSettings> = {},
  enabled = true,
  environment: ResolvedProviderInstanceEnvironment = [
    { name: "PI_CODING_AGENT_DIR", value: "/isolated-pi", sensitive: false },
  ],
) =>
  PiDriver.create({
    instanceId: ProviderInstanceId.make("pi-workspace-test"),
    displayName: "My Pi",
    accentColor: "#abcdef",
    environment,
    enabled,
    config: { ...PiDriver.defaultConfig(), binaryPath: "custom-pi", ...config },
  });

it.layer(layerTest)("PiDriver workspace discovery", (it) => {
  it.effect("only checks account quotas on demand and never mutates routing limits", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "pi-driver-quota-" });
      yield* fs.writeFileString(
        path.join(agentDir, "auth.json"),
        JSON.stringify({
          openrouter: { type: "api_key", key: "sk-or-fixture" },
        }),
      );
      const { spawner } = yield* makePiSpawner({
        models: [{ provider: "openrouter", id: "test" }],
      });
      let calls = 0;
      const fetcher: typeof fetch = async () => {
        calls++;
        return Response.json({ data: { limit: 8, limit_remaining: 0, limit_reset: null } });
      };
      const instance = yield* create({}, true, [
        { name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false },
      ]).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      yield* instance.snapshot.refresh.pipe(Effect.provideService(FetchHttpClient.Fetch, fetcher));
      const before = yield* instance.snapshot.getSnapshot;
      assert.strictEqual(calls, 0);
      assert.isDefined(instance.readQuotas);
      const rows = yield* instance.readQuotas!.pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetcher),
      );
      assert.strictEqual(calls, 1);
      assert.strictEqual(rows[0]?.providerId, "openrouter");
      assert.strictEqual(rows[0]?.limits.windows[0]?.usedPercent, 100);
      assert.deepEqual(yield* instance.snapshot.getSnapshot, before);
      assert.isUndefined(before.usageLimits);
    }),
  );

  it.effect.each([
    { label: "no override", agentDir: undefined, sessionDir: undefined },
    { label: "a session override only", agentDir: undefined, sessionDir: "/instance/sessions" },
    { label: "an agent override only", agentDir: "/instance/agent", sessionDir: undefined },
    { label: "both overrides", agentDir: "/instance/agent", sessionDir: "/instance/sessions" },
  ])("isolates Pi storage with $label", ({ agentDir, sessionDir }) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const host = yield* ProviderHost.ProviderHost;
      const { spawner, launches } = yield* makePiSpawner();
      const environment: ResolvedProviderInstanceEnvironment = [
        ...(agentDir === undefined
          ? []
          : [{ name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false }]),
        ...(sessionDir === undefined
          ? []
          : [{ name: "PI_CODING_AGENT_SESSION_DIR", value: sessionDir, sensitive: false }]),
      ];
      const instance = yield* create({}, true, environment).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, {
          PI_CODING_AGENT_DIR: "/fixture/other-app/agent",
          pi_coding_agent_dir: "/fixture/another-app/agent",
          PI_CODING_AGENT_SESSION_DIR: "/fixture/other-app/sessions",
        }),
      );
      yield* instance.snapshotForCwd!("/workspace-storage");
      const launch = launches.find(({ options }) => options.cwd === "/workspace-storage");
      const expectedAgentDir = agentDir ?? path.join(host.paths.baseDir, "pi", "agent");
      assert.isDefined(launch);
      assert.deepEqual(launch!.options.env, {
        PI_CODING_AGENT_DIR: expectedAgentDir,
        PI_CODING_AGENT_SESSION_DIR: sessionDir ?? path.join(expectedAgentDir, "sessions"),
        MISE_OFFLINE: "1",
      });
    }),
  );

  it.effect("keeps each workspace's skills and commands separate from the machine catalog", () =>
    Effect.gen(function* () {
      const { spawner, launches } = yield* makePiSpawner();
      const instance = yield* create({ launchArgs: '--approve --skill "extra skill"' }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      yield* instance.snapshot.refresh;
      assert.isDefined(instance.snapshotForCwd);
      const [first, second] = yield* Effect.all(
        [instance.snapshotForCwd!("/first"), instance.snapshotForCwd!("/second")],
        { concurrency: "unbounded" },
      );
      assert.deepEqual(
        first.skills.map((skill) => skill.name),
        ["personal", "first"],
      );
      assert.deepEqual(
        second.skills.map((skill) => skill.name),
        ["personal", "second"],
      );
      assert.deepEqual(
        first.slashCommands.map((command) => command.name),
        ["compact", "prompt-first"],
      );
      const machine = yield* instance.snapshot.getSnapshot;
      assert.deepEqual(
        machine.skills.map((skill) => skill.name),
        ["personal"],
      );
      assert.deepEqual(
        machine.slashCommands.map((command) => command.name),
        ["compact"],
      );
      assert.equal(first.instanceId, instance.instanceId);
      assert.equal(first.displayName, "My Pi");
      assert.equal(first.accentColor, "#abcdef");
      assert.deepEqual(first.models, machine.models);
      const workspaceLaunch = launches.find((launch) => launch.options.cwd === "/first");
      assert.isDefined(workspaceLaunch);
      assert.equal(workspaceLaunch!.command, "custom-pi");
      assert.includeMembers(
        [...workspaceLaunch!.args],
        ["--approve", "--skill", "extra skill", "--no-session"],
      );
      assert.equal(workspaceLaunch!.options.env?.PI_CODING_AGENT_DIR, "/isolated-pi");
      // Discovery processes are stopped as soon as they answer, so neither may start Pi's
      // network refresh at launch.
      assert.isFalse(launches.some((launch) => launch.options.cwd === "/machine"));
      for (const isLaunch of [
        (cwd: string | undefined) => cwd?.endsWith("/pi-status-probe") === true,
        (cwd: string | undefined) => cwd === "/first",
      ]) {
        const discovery = launches.find(
          (launch) => isLaunch(launch.options.cwd) && launch.args.includes("--mode"),
        );
        assert.deepEqual(
          discovery?.args.filter((arg) => arg === "--offline"),
          ["--offline"],
        );
      }
    }),
  );

  it.effect("does not run a disabled provider's workspace probe", () =>
    Effect.gen(function* () {
      const instance = yield* create({}, false).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("Disabled Pi must not spawn")),
        ),
      );
      assert.isDefined(instance.snapshotForCwd);
      const workspace = yield* instance.snapshotForCwd!("/first");
      assert.isFalse(workspace.enabled);
      assert.deepEqual(workspace.skills, []);
    }),
  );

  it.effect("keeps a missing model distinct from a missing login after account enrichment", () =>
    Effect.gen(function* () {
      const { spawner } = yield* makePiSpawner({
        state: { model: { provider: "inactive", id: "old" } },
        models: [
          { provider: "live", id: "first" },
          { provider: "live", id: "second" },
        ],
      });
      const instance = yield* create({ launchArgs: "--api-key synthetic-key" }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      yield* instance.snapshot.refresh;
      const snapshot = yield* instance.snapshot.getSnapshot;
      assert.deepEqual(snapshot.subProviders, [
        { name: "live" },
        {
          name: "inactive",
          unavailableKind: "no_models",
          unavailableReason: "No available models.",
        },
      ]);
      assert.equal(snapshot.auth.status, "authenticated");
    }).pipe(Effect.scoped),
  );

  it.effect.each([true, false])(
    "limits discovered thinking defaults to the known active model, known=%s",
    (known) =>
      Effect.gen(function* () {
        const { spawner } = yield* makePiSpawner({
          state: {
            thinkingLevel: "high",
            ...(known ? { model: { provider: "test", id: "model" } } : {}),
          },
          models: [
            { provider: "test", id: "model", reasoning: true },
            { provider: "other", id: "model", reasoning: true },
            { provider: "test", id: "other", reasoning: true },
          ],
        });
        const instance = yield* create().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        yield* instance.snapshot.refresh;
        const snapshot = yield* instance.snapshot.getSnapshot;
        assert.deepEqual(
          snapshot.models.map((model) => [
            model.slug,
            (model.capabilities?.optionDescriptors ?? []).flatMap((descriptor) =>
              descriptor.type === "select"
                ? descriptor.options.filter((option) => option.isDefault).map((option) => option.id)
                : [],
            ),
          ]),
          [
            ["default", []],
            ["test/model", known ? ["high"] : []],
            ["other/model", []],
            ["test/other", []],
          ],
        );
      }),
  );

  it.effect(
    "fails command discovery instead of returning an empty successful workspace catalog",
    () =>
      Effect.gen(function* () {
        const { spawner } = yield* makePiSpawner();
        const instance = yield* create().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        yield* instance.snapshot.refresh;
        assert.isDefined(instance.snapshotForCwd);
        const error = yield* Effect.flip(instance.snapshotForCwd!("/failed"));
        assert.equal(error._tag, "ProviderDriverError");
        assert.equal(error.instanceId, instance.instanceId);
        assert.deepEqual(
          (yield* instance.snapshot.getSnapshot).skills.map((skill) => skill.name),
          ["personal"],
        );
      }),
  );
});
