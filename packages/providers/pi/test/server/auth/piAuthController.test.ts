import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderSetupError, type ProviderAuthState } from "@exodus/contracts/execution";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ProviderAuthController } from "@exodus/provider-core/server/auth";
import { modelAuthPortDefaultLayer } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  readPiAuthFile,
  readPiAuthMetadata,
  savePiApiKey,
  upsertPiCustomEndpoint,
  writePiAuthFile,
} from "../../../src/server/auth/authStorage.ts";
import { PiOAuthFlowError, type PiOAuthLoginRunner } from "../../../src/server/auth/oauthFlow.ts";
import { makePiAuthController } from "../../../src/server/auth/piAuthController.ts";
import { loadPinnedPiPackage } from "../../../src/server/execution/pinnedPiPackage.ts";

const instanceId = ProviderInstanceId.make("pi-test");
const isProviderSetupError = Schema.is(ProviderSetupError);

const baseTestLayer = Layer.mergeAll(
  modelAuthPortDefaultLayer,
  NodeServices.layer,
  Layer.succeed(HostProcess.Platform, "linux"),
);

const makeIsolatedHarness = Effect.fn("piAuth.test.makeIsolatedHarness")(function* (
  options: {
    readonly oauthRunner?: PiOAuthLoginRunner;
    readonly onRefresh?: () => Effect.Effect<void>;
    readonly customInstanceId?: ProviderInstanceId;
    readonly sharedAgentDir?: string;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-test-" });
  const agentDir = options.sharedAgentDir ?? path.join(tempRoot, "agent");
  const probeCwd = path.join(tempRoot, "probe");
  const refreshes = yield* Ref.make(0);

  const controller = yield* makePiAuthController({
    instanceId: options.customInstanceId ?? instanceId,
    agentDir,
    probeCwd,
    snapshot: {
      refresh: Ref.update(refreshes, (n) => n + 1).pipe(
        Effect.andThen(options.onRefresh ? options.onRefresh() : Effect.void),
      ),
    },
    ...(options.oauthRunner ? { oauthRunner: options.oauthRunner } : {}),
  });

  return {
    fs,
    path,
    tempRoot,
    agentDir,
    controller,
    getRefreshCount: Ref.get(refreshes),
  };
});

it.effect(
  "distinguishes missing auth files from corrupt files and recovers the live catalog after read failures",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const secret = "credential-from-corrupt-fixture";
      let failure: "PermissionDenied" | "Unknown" | undefined;
      const failingFs: FileSystem.FileSystem = {
        ...fs,
        readFileString: (file, encoding) =>
          failure !== undefined && file.endsWith("auth.json")
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: failure,
                  module: "FileSystem",
                  method: "readFileString",
                  description: secret,
                }),
              )
            : fs.readFileString(file, encoding),
      };
      const { controller, agentDir } = yield* makeIsolatedHarness().pipe(
        Effect.provideService(FileSystem.FileSystem, failingFs),
      );
      const states = yield* Queue.unbounded<ProviderAuthState>();
      yield* controller.subscribe("owner").pipe(
        Stream.runForEach((state) => Queue.offer(states, state)),
        Effect.forkScoped,
      );
      const initial = yield* Queue.take(states);
      assert.equal(initial.catalogStatus, "ready");
      assert.isFalse(initial.methods?.some((method) => method.canRemove));
      yield* savePiApiKey(agentDir, "anthropic", secret);

      const refresh = controller.refreshMethods!;
      for (const kind of ["PermissionDenied", "Unknown"] as const) {
        failure = kind;
        yield* refresh;
        const unavailable = yield* Queue.take(states);
        assert.equal(unavailable.catalogStatus, "unavailable");
        assert.isUndefined(unavailable.methods);
        assert.notInclude(JSON.stringify(unavailable), secret);

        failure = undefined;
        yield* refresh;
        const restored = yield* Queue.take(states);
        assert.equal(restored.catalogStatus, "ready");
        assert.isTrue(restored.methods?.some((method) => method.canRemove));
        assert.notInclude(JSON.stringify(restored), secret);
      }

      const modelsPath = path.join(agentDir, "models.json");
      yield* fs.writeFileString(modelsPath, `{"apiKey":"${secret}"`);
      yield* refresh;
      const malformed = yield* Queue.take(states);
      assert.equal(malformed.catalogStatus, "unavailable");
      assert.isUndefined(malformed.methods);
      assert.notInclude(JSON.stringify(malformed), secret);
    }).pipe(Effect.provide(baseTestLayer)),
);

describe("PiAuthController flows", () => {
  it.effect("routes each curated key to its pinned Pi models and revokes only that account", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { agentDir, path, controller } = yield* makeIsolatedHarness();
        const providers = [
          "kimi-coding",
          "moonshotai",
          "moonshotai-cn",
          "zai",
          "zai-coding-cn",
          "opencode",
          "opencode-go",
          "minimax",
          "minimax-cn",
          "nvidia",
          "huggingface",
        ];
        for (const provider of providers) {
          const id = `api-key:${provider}`;
          const start = yield* controller.start("owner", Effect.void, id);
          assert.isTrue(start.methods?.some((method) => method.id === id));
          const result = yield* controller.respond!("owner", {
            instanceId,
            flowId: start.flowId!,
            interactionId: start.interaction!.id,
            response: {
              type: "credentials",
              values: { apiKey: `fixture-${provider}`, providerId: "wrong-account" },
            },
          });
          assert.strictEqual(result.phase, "succeeded");
          assert.strictEqual(result.methods?.filter((m) => m.id === id && m.canRemove).length, 1);
        }
        const runtime = yield* Effect.promise(() =>
          loadPinnedPiPackage().ModelRuntime.create({
            authPath: path.join(agentDir, "auth.json"),
            modelsPath: null,
            modelsStorePath: path.join(agentDir, "models-store.json"),
            allowModelNetwork: false,
            refreshOnCreate: false,
          }),
        );
        for (const provider of providers) {
          const models = yield* Effect.promise(() => runtime.getAvailable(provider));
          assert.isAbove(models.length, 0, provider);
          assert.strictEqual(models[0]!.provider, provider);
          const auth = yield* Effect.promise(() => runtime.getAuth(models[0]!, { env: {} }));
          assert.strictEqual(auth?.auth.apiKey, `fixture-${provider}`);
        }
        const invalid = yield* controller.start("owner", Effect.void, "api-key:opencode");
        const rejected = yield* Effect.flip(
          controller.respond!("owner", {
            instanceId,
            flowId: invalid.flowId!,
            interactionId: invalid.interaction!.id,
            response: { type: "credentials", values: { apiKey: " " } },
          }),
        );
        assert.instanceOf(rejected, ProviderSetupError);
        yield* controller.removeMethod!("api-key:opencode-go", Effect.void);
        const stored = yield* readPiAuthFile(agentDir);
        assert.isUndefined(stored["opencode-go"]);
        assert.isUndefined(stored["wrong-account"]);
        assert.deepStrictEqual(stored.opencode, { type: "api_key", key: "fixture-opencode" });
      }),
    ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect("handles API key save, stopSessions abort semantics, and custom endpoint CRUD", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, path, agentDir, controller, getRefreshCount } = yield* makeIsolatedHarness();
        let stoppedCount = 0;

        // Verify failing stopSessions aborts before writing auth.json or updating snapshot.
        const failingStart = yield* controller.start(
          "owner-a",
          Effect.fail(
            new ProviderSetupError({
              instanceId,
              operation: "stopSessions",
              detail: "Cannot stop busy turn.",
            }),
          ),
          "api-key:anthropic",
        );
        const stopError = yield* Effect.flip(
          controller.respond!("owner-a", {
            instanceId,
            flowId: failingStart.flowId!,
            interactionId: failingStart.interaction!.id,
            response: {
              type: "credentials",
              values: { apiKey: "sk-supersecretvalue123" },
            },
          }),
        );
        assert.instanceOf(stopError, ProviderSetupError);
        assert.strictEqual(stopError.operation, "stopSessions");
        assert.isFalse(yield* fs.exists(path.join(agentDir, "auth.json")));
        assert.strictEqual(yield* getRefreshCount, 0);

        // Commit OpenAI API key cleanly after stopSessions succeeds.
        const openaiStart = yield* controller.start(
          "owner-a",
          Effect.sync(() => {
            stoppedCount += 1;
          }),
          "api-key:openai",
        );
        assert.strictEqual(openaiStart.phase, "waiting");
        assert.strictEqual(openaiStart.interaction?.type, "credentials");
        const openaiDone = yield* controller.respond!("owner-a", {
          instanceId,
          flowId: openaiStart.flowId!,
          interactionId: openaiStart.interaction!.id,
          response: { type: "credentials", values: { apiKey: "sk-valid-openai" } },
        });
        assert.strictEqual(openaiDone.phase, "succeeded");
        assert.isNull(openaiDone.flowId);
        assert.isNull(openaiDone.interaction);
        assert.strictEqual(stoppedCount, 1);
        assert.strictEqual(yield* getRefreshCount, 1);

        // Configure custom OpenAI-compatible endpoint with optional blank API key.
        const customStart = yield* controller.start("owner-a", Effect.void, "custom-endpoint");
        const customDone = yield* controller.respond!("owner-a", {
          instanceId,
          flowId: customStart.flowId!,
          interactionId: customStart.interaction!.id,
          response: {
            type: "credentials",
            values: {
              providerId: "ollama",
              baseUrl: "http://127.0.0.1:11434/v1",
              apiKey: "",
              modelId: "qwen2.5-coder:14b",
            },
          },
        });
        assert.strictEqual(customDone.phase, "succeeded");
        assert.isTrue(
          (customDone.methods ?? []).some((m) => m.id === "custom-endpoint:ollama" && m.canRemove),
        );

        // Add a second model to the same custom endpoint and keep existing auth key.
        const updateStart = yield* controller.start(
          "owner-a",
          Effect.void,
          "custom-endpoint:ollama",
        );
        const updateDone = yield* controller.respond!("owner-a", {
          instanceId,
          flowId: updateStart.flowId!,
          interactionId: updateStart.interaction!.id,
          response: {
            type: "credentials",
            values: {
              baseUrl: "http://127.0.0.1:11434/v1",
              apiKey: "",
              modelId: "llama3.3",
            },
          },
        });
        const updatedEntry = updateDone.methods?.find((m) => m.id === "custom-endpoint:ollama");
        assert.include(updatedEntry?.description ?? "", "2 models");

        const removed = yield* controller.removeMethod!(
          "custom-endpoint:ollama",
          Effect.sync(() => {
            stoppedCount += 1;
          }),
        );
        assert.strictEqual(removed.phase, "idle");
        assert.isFalse((removed.methods ?? []).some((m) => m.id === "custom-endpoint:ollama"));
        assert.strictEqual(stoppedCount, 2);
      }),
    ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect(
    "isolates OAuth flow by owner session and queues callback before manual_code prompt",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let promptFired = false;
          const runner: PiOAuthLoginRunner = Effect.fn("TestOAuthRunner")(function* (req) {
            req.onEvent({
              type: "browser",
              url: "https://auth.example.test/authorize",
              message: "Open browser",
              acceptsCallback: true,
            });
            yield* Effect.tryPromise({
              try: () =>
                new Promise<void>((resolve, reject) => {
                  queueMicrotask(() => {
                    promptFired = true;
                    req.onEvent({
                      type: "prompt",
                      promptKind: "manual_code",
                      message: "Paste redirect URL",
                      resolve: (value) => {
                        if (value.includes("code=good-code")) {
                          resolve();
                        } else {
                          reject(new Error("Invalid callback"));
                        }
                      },
                      reject,
                    });
                  });
                }),
              catch: (cause) =>
                new PiOAuthFlowError({
                  detail: cause instanceof Error ? cause.message : String(cause),
                  cancelled: false,
                }),
            });
            yield* req.onBeforeCommit;
            yield* savePiApiKey(req.agentDir, req.providerId, "oauth-proxy-token");
          }, Effect.orDie);

          const { controller, agentDir } = yield* makeIsolatedHarness({ oauthRunner: runner });
          const ownerAStates = yield* Queue.unbounded<ProviderAuthState>();
          const ownerBStates = yield* Queue.unbounded<ProviderAuthState>();
          const scopeA = yield* Scope.make();
          const scopeB = yield* Scope.make();
          yield* controller.subscribe("owner-a").pipe(
            Stream.runForEach((s) => Queue.offer(ownerAStates, s)),
            Effect.forkIn(scopeA),
          );
          yield* controller.subscribe("owner-b").pipe(
            Stream.runForEach((s) => Queue.offer(ownerBStates, s)),
            Effect.forkIn(scopeB),
          );
          assert.strictEqual((yield* Queue.take(ownerAStates)).phase, "idle");
          assert.strictEqual((yield* Queue.take(ownerBStates)).phase, "idle");

          const started = yield* controller.start("owner-a", Effect.void, "oauth:anthropic");
          assert.strictEqual(started.phase, "waiting");
          assert.strictEqual(started.interaction?.type, "browser");

          // Owner B cannot hijack or view Owner A's URL.
          const hijackError = yield* Effect.flip(
            controller.complete("owner-b", {
              flowId: started.flowId!,
              callbackUrl: "https://localhost/cb?code=good-code",
            }),
          );
          assert.strictEqual(hijackError.operation, "complete");

          const completed = yield* controller.complete("owner-a", {
            flowId: started.flowId!,
            callbackUrl: "https://localhost/cb?code=good-code",
          });
          assert.isTrue(promptFired);
          assert.strictEqual(completed.phase, "succeeded");
          assert.isNull(completed.flowId);
          assert.deepStrictEqual(yield* readPiAuthMetadata(agentDir), [
            { providerId: "anthropic", type: "api_key" },
          ]);

          while (true) {
            const nextB = yield* Queue.poll(ownerBStates);
            if (Option.isNone(nextB)) break;
            assert.isNull(nextB.value.flowId);
            assert.isNull(nextB.value.authorizationUrl);
          }

          yield* Scope.close(scopeA, Exit.void);
          yield* Scope.close(scopeB, Exit.void);
        }),
      ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect(
    "surfaces deviceCode expiry, supports cancellation abort, and gates access on logout",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const aborted = yield* Deferred.make<void>();
          const holdOpen = yield* Deferred.make<void>();
          const runner: PiOAuthLoginRunner = Effect.fn("DeviceOAuthRunner")(function* (req) {
            req.onEvent({
              type: "deviceCode",
              url: "https://github.com/login/device",
              userCode: "WXYZ-9876",
              expiresInSeconds: 300,
              message: "Enter code",
            });
            yield* Deferred.await(holdOpen).pipe(
              Effect.onInterrupt(() => Deferred.succeed(aborted, undefined).pipe(Effect.ignore)),
            );
          });

          const { controller, agentDir, path, fs } = yield* makeIsolatedHarness({
            oauthRunner: runner,
          });
          const started = yield* controller.start("owner-a", Effect.void, "oauth:github-copilot");
          assert.strictEqual(started.phase, "waiting");
          assert.strictEqual(started.interaction?.type, "deviceCode");
          if (started.interaction?.type === "deviceCode") {
            assert.strictEqual(started.interaction.userCode, "WXYZ-9876");
          }
          assert.strictEqual(started.expiresAt, "1970-01-01T00:05:00.000Z");

          const cancelled = yield* controller.cancel("owner-a", started.flowId!);
          assert.strictEqual(cancelled.phase, "cancelled");
          assert.isNull(cancelled.flowId);
          yield* Deferred.await(aborted);

          // Add API key + custom endpoint, start an access lease, and verify logout interrupts lease cleanly.
          yield* savePiApiKey(agentDir, "openai", "sk-live-secret");
          yield* upsertPiCustomEndpoint(agentDir, {
            providerId: "ollama",
            baseUrl: "http://127.0.0.1:11434/v1",
            apiKey: "ollama-key",
            model: { id: "qwen2.5" },
          });

          const leaseStarted = yield* Deferred.make<void>();
          const leaseInterrupted = yield* Deferred.make<void>();
          const leaseScope = yield* Scope.make();
          const leaseFiber = yield* controller.withAccess!(
            Deferred.succeed(leaseStarted, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Deferred.succeed(leaseInterrupted, undefined).pipe(Effect.ignore),
              ),
            ),
          ).pipe(Effect.provideService(Scope.Scope, leaseScope), Effect.forkChild);

          yield* Deferred.await(leaseStarted);
          let sessionsStopped = false;
          const loggedOut = yield* controller.logout(
            Effect.sync(() => {
              sessionsStopped = true;
            }),
          );
          assert.isTrue(sessionsStopped);
          assert.strictEqual(loggedOut.phase, "idle");
          yield* Deferred.await(leaseInterrupted);
          const leaseExit = yield* Fiber.await(leaseFiber);
          assert.isTrue(Exit.isFailure(leaseExit));
          yield* Scope.close(leaseScope, Exit.void);

          assert.deepStrictEqual(yield* readPiAuthFile(agentDir), {});
          assert.isTrue(yield* fs.exists(path.join(agentDir, "models.json")));
          assert.isTrue(controller.isLogoutPrompt!("/logout", false));
          assert.isFalse(controller.isLogoutPrompt!("/logout", true));
        }),
      ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect("bridges terminal select prompt and cancels flow on browser decline", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const selectedValues: Array<string> = [];
        const runner: PiOAuthLoginRunner = Effect.fn("PromptSelectOAuthRunner")(function* (req) {
          const chosen = yield* Effect.tryPromise({
            try: () =>
              new Promise<string>((resolve, reject) => {
                req.onEvent({
                  type: "prompt",
                  promptKind: "select",
                  message: "Select login mode",
                  options: [
                    { id: "mode-a", label: "Personal" },
                    { id: "mode-b", label: "Workspace" },
                  ],
                  resolve,
                  reject,
                });
              }),
            catch: (cause) =>
              new PiOAuthFlowError({
                detail: cause instanceof Error ? cause.message : String(cause),
                cancelled: false,
              }),
          });
          selectedValues.push(chosen);
          yield* req.onBeforeCommit;
          yield* savePiApiKey(req.agentDir, req.providerId, "selected-token");
        }, Effect.orDie);

        const { controller } = yield* makeIsolatedHarness({ oauthRunner: runner });
        const started = yield* controller.start("owner-a", Effect.void, "oauth:github-copilot");
        assert.strictEqual(started.phase, "waiting");
        assert.strictEqual(started.interaction?.type, "terminal");

        const finished = yield* controller.respond!("owner-a", {
          instanceId,
          flowId: started.flowId!,
          interactionId: started.interaction!.id,
          response: { type: "terminal", data: "2\n" },
        });
        assert.strictEqual(finished.phase, "succeeded");
        assert.deepStrictEqual(selectedValues, ["mode-b"]);

        // Also verify declining browser interaction cancels cleanly.
        const browserDeclineRunner: PiOAuthLoginRunner = Effect.fn("DeclineRunner")(
          function* (req) {
            req.onEvent({
              type: "browser",
              url: "https://login.example.test/start",
              message: "Open browser",
              acceptsCallback: true,
            });
            return yield* Effect.never;
          },
        );
        const declineHarness = yield* makeIsolatedHarness({ oauthRunner: browserDeclineRunner });
        const startedDecline = yield* declineHarness.controller.start(
          "owner-a",
          Effect.void,
          "oauth:xai",
        );
        const declined = yield* declineHarness.controller.respond!("owner-a", {
          instanceId,
          flowId: startedDecline.flowId!,
          interactionId: startedDecline.interaction!.id,
          response: { type: "browser", action: "decline" },
        });
        assert.strictEqual(declined.phase, "cancelled");
        assert.isNull(declined.flowId);
      }),
    ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect(
    "cancelling OAuth while onBeforeCommit is in flight resets changingRef without writing auth.json",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const stopEntered = yield* Deferred.make<void>();
          const releaseStop = yield* Deferred.make<void>();
          const runner: PiOAuthLoginRunner = Effect.fn("InFlightCommitOAuthRunner")(function* (
            req,
          ) {
            req.onEvent({
              type: "browser",
              url: "https://auth.example.test/authorize",
              message: "Open browser",
              acceptsCallback: true,
            });
            yield* req.onBeforeCommit;
            yield* savePiApiKey(req.agentDir, req.providerId, "should-never-write");
          }, Effect.orDie);

          const { controller, fs, path, agentDir } = yield* makeIsolatedHarness({
            oauthRunner: runner,
          });
          const started = yield* controller.start(
            "owner-a",
            Deferred.succeed(stopEntered, undefined).pipe(
              Effect.andThen(Deferred.await(releaseStop)),
            ),
            "oauth:anthropic",
          );
          assert.strictEqual(started.phase, "waiting");
          yield* Deferred.await(stopEntered);
          assert.isTrue(yield* controller.isChangingCredentials!);

          const cancelled = yield* controller.cancel("owner-a", started.flowId!);
          assert.strictEqual(cancelled.phase, "cancelled");
          assert.isFalse(yield* controller.isChangingCredentials!);
          assert.isFalse(yield* fs.exists(path.join(agentDir, "auth.json")));
        }),
      ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect(
    "resets changingRef before post-write failure and still refreshes snapshot when wroteAuthFile is set",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let changingDuringPostWrite = true;
          let controllerHandle: ProviderAuthController | undefined;
          const postWriteSeen = yield* Deferred.make<void>();
          const runner: PiOAuthLoginRunner = Effect.fn("PostWriteSyncFailRunner")(function* (req) {
            req.onEvent({
              type: "prompt",
              promptKind: "manual_code",
              message: "Paste code",
              resolve: () => {},
              reject: () => {},
            });
            yield* req.commitCredentialWrite!(
              writePiAuthFile(req.agentDir, {
                [req.providerId]: { type: "api_key", key: "written-key" },
              }).pipe(Effect.tap(() => Effect.sync(() => req.onAuthFileWritten?.()))),
            ).pipe(Effect.orDie);
            changingDuringPostWrite = yield* controllerHandle!.isChangingCredentials!;
            yield* Deferred.succeed(postWriteSeen, undefined).pipe(Effect.ignore);
            return yield* new PiOAuthFlowError({
              detail: "Sync failed after write with code=opaque-secret-value and state=st999",
              cancelled: false,
            });
          });

          const { controller, getRefreshCount } = yield* makeIsolatedHarness({
            oauthRunner: runner,
          });
          controllerHandle = controller;
          const started = yield* controller.start("owner-a", Effect.void, "oauth:anthropic");
          const err = yield* Effect.flip(
            controller.complete("owner-a", {
              flowId: started.flowId!,
              callbackUrl: "https://localhost/cb?code=opaque-secret-value&state=st999",
            }),
          );
          yield* Deferred.await(postWriteSeen);
          assert.isFalse(changingDuringPostWrite);
          assert.isFalse(yield* controller.isChangingCredentials!);
          assert.strictEqual(yield* getRefreshCount, 1);
          assert.notInclude(err.detail, "opaque-secret-value");
          assert.notInclude(err.detail, "st999");
        }),
      ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect(
    "serializes concurrent shared-agentDir controller writes, guards double-submit, and rejects corrupt removeMethod",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harnessA = yield* makeIsolatedHarness({
            customInstanceId: ProviderInstanceId.make("pi-a"),
          });
          const harnessB = yield* makeIsolatedHarness({
            customInstanceId: ProviderInstanceId.make("pi-b"),
            sharedAgentDir: `${harnessA.agentDir}/`,
          });

          const stopEntered = yield* Deferred.make<void>();
          const releaseStop = yield* Deferred.make<void>();
          const startA = yield* harnessA.controller.start(
            "owner-a",
            Deferred.succeed(stopEntered, undefined).pipe(
              Effect.andThen(Deferred.await(releaseStop)),
            ),
            "api-key:anthropic",
          );
          const startB = yield* harnessB.controller.start("owner-b", Effect.void, "api-key:openai");

          const respondA = yield* harnessA.controller.respond!("owner-a", {
            instanceId: ProviderInstanceId.make("pi-a"),
            flowId: startA.flowId!,
            interactionId: startA.interaction!.id,
            response: { type: "credentials", values: { apiKey: "anth-key" } },
          }).pipe(Effect.forkChild);
          yield* Deferred.await(stopEntered);

          const accessErr = yield* Effect.flip(
            harnessB.controller.withAccess!(Effect.void).pipe(Effect.scoped),
          );
          assert.include(accessErr.detail, "currently being updated");

          // Double-submit on A and concurrent write on B both wait behind A on the shared write lock.
          const doubleA = yield* harnessA.controller.respond!("owner-a", {
            instanceId: ProviderInstanceId.make("pi-a"),
            flowId: startA.flowId!,
            interactionId: startA.interaction!.id,
            response: { type: "credentials", values: { apiKey: "anth-overwrite" } },
          }).pipe(Effect.forkChild);
          const respondB = yield* harnessB.controller.respond!("owner-b", {
            instanceId: ProviderInstanceId.make("pi-b"),
            flowId: startB.flowId!,
            interactionId: startB.interaction!.id,
            response: { type: "credentials", values: { apiKey: "openai-key" } },
          }).pipe(Effect.forkChild);

          yield* Deferred.succeed(releaseStop, undefined);
          assert.strictEqual((yield* Fiber.join(respondA)).phase, "succeeded");
          assert.isTrue(isProviderSetupError(yield* Effect.flip(Fiber.join(doubleA))));
          assert.strictEqual((yield* Fiber.join(respondB)).phase, "succeeded");

          const stored = yield* readPiAuthFile(harnessA.agentDir);
          assert.deepStrictEqual(stored.anthropic, { type: "api_key", key: "anth-key" });
          assert.deepStrictEqual(stored.openai, { type: "api_key", key: "openai-key" });

          // Corrupt auth.json surfaces malformed error from removeMethod instead of missing-credentials.
          yield* harnessA.fs.writeFileString(
            harnessA.path.join(harnessA.agentDir, "auth.json"),
            "{ malformed",
          );
          const removeErr = yield* Effect.flip(
            harnessA.controller.removeMethod!("api-key:openai", Effect.void),
          );
          assert.include(removeErr.detail, "malformed");
        }),
      ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect("enforces 10-minute OAuth TTL and 30-second complete timeout", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const neverRunner: PiOAuthLoginRunner = Effect.fn("HungOAuthRunner")(function* (req) {
          req.onEvent({
            type: "browser",
            url: "https://auth.example.test/authorize",
            message: "Open browser",
            acceptsCallback: true,
          });
          return yield* Effect.never;
        });
        const { controller } = yield* makeIsolatedHarness({ oauthRunner: neverRunner });
        const states = yield* Queue.unbounded<ProviderAuthState>();
        const subScope = yield* Scope.make();
        yield* controller.subscribe("owner-a").pipe(
          Stream.runForEach((s) => Queue.offer(states, s)),
          Effect.forkIn(subScope),
        );
        assert.strictEqual((yield* Queue.take(states)).phase, "idle");

        const started = yield* controller.start("owner-a", Effect.void, "oauth:anthropic");
        assert.strictEqual((yield* Queue.take(states)).phase, "starting");
        assert.strictEqual((yield* Queue.take(states)).phase, "waiting");

        const completeFiber = yield* controller
          .complete("owner-a", {
            flowId: started.flowId!,
            callbackUrl: "https://localhost/cb?code=slow-code",
          })
          .pipe(Effect.forkChild);
        assert.strictEqual((yield* Queue.take(states)).phase, "verifying");
        yield* Effect.yieldNow;
        yield* TestClock.adjust("30 seconds");
        const pendingState = yield* Fiber.join(completeFiber);
        assert.strictEqual(pendingState.phase, "verifying");

        yield* TestClock.adjust("10 minutes");
        const timedOut = yield* Queue.take(states);
        assert.strictEqual(timedOut.phase, "failed");
        assert.include(timedOut.message ?? "", "10 minutes");
        yield* Scope.close(subScope, Exit.void);
      }),
    ).pipe(Effect.provide(baseTestLayer)),
  );
});
