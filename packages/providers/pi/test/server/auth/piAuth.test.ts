import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderSetupError, type ProviderAuthState } from "@exodus/contracts/execution";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ProviderAuthController } from "@exodus/provider-core/server/auth";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  buildPiAuthMethods,
  buildPiSubProviders,
  isValidPiProviderId,
  resolvePiAuthMethodSpec,
  sanitizeAuthErrorDetail,
  sanitizeEndpointBaseUrl,
  sanitizeEndpointOrigin,
  sanitizeWebUrl,
} from "../../../src/server/auth/authCatalog.ts";
import {
  parseApiKeyCredentials,
  parseCustomEndpointCredentials,
  parseRemovalTarget,
} from "../../../src/server/auth/authForms.ts";
import {
  readPiAuthFile,
  readPiAuthMetadata,
  readPiModelsSummary,
  removePiCustomEndpoint,
  savePiApiKey,
  upsertPiCustomEndpoint,
  writePiAuthFile,
} from "../../../src/server/auth/authStorage.ts";
import { PiOAuthFlowError, type PiOAuthLoginRunner } from "../../../src/server/auth/oauthFlow.ts";
import { makePiAuthController } from "../../../src/server/auth/piAuthController.ts";

const instanceId = ProviderInstanceId.make("pi-test");
const isProviderSetupError = Schema.is(ProviderSetupError);

const baseTestLayer = Layer.mergeAll(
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

describe("Pi auth catalog, forms, and storage", () => {
  it("caps auth methods at 32 while keeping custom endpoints and fallback methods", () => {
    const customProviders = Array.from({ length: 24 }, (_, idx) => ({
      providerId: `custom-${idx}`,
      baseUrl: `http://127.0.0.1:${8000 + idx}/v1`,
      api: "openai-completions",
      hasInlineApiKey: false,
      models: [{ id: `model-${idx}` }],
    }));
    const storedCredentials = Array.from({ length: 12 }, (_, idx) => ({
      providerId: `extra-${idx}`,
      type: "api_key" as const,
    }));

    const methods = buildPiAuthMethods(storedCredentials, customProviders);
    assert.isAtMost(methods.length, 32);
    assert.isTrue(methods.some((entry) => entry.id === "custom-endpoint"));
    assert.isTrue(methods.some((entry) => entry.id === "api-key:other"));
    assert.isTrue(methods.some((entry) => entry.id === "custom-endpoint:custom-0" && entry.canRemove));
  });

  it("resolves curated and dynamic method IDs safely and sanitizes URLs and secrets", () => {
    assert.deepStrictEqual(resolvePiAuthMethodSpec("oauth:anthropic", "client"), {
      kind: "oauth",
      methodId: "oauth:anthropic",
      providerId: "anthropic",
      variant: "copy_code",
      displayName: "Anthropic (Claude Pro/Max)",
    });
    assert.deepStrictEqual(resolvePiAuthMethodSpec("oauth:openai-codex", "client"), {
      kind: "oauth",
      methodId: "oauth:openai-codex",
      providerId: "openai-codex",
      variant: "device_code",
      displayName: "OpenAI Codex (ChatGPT)",
    });
    assert.deepStrictEqual(resolvePiAuthMethodSpec("custom-endpoint:ollama"), {
      kind: "custom_endpoint",
      methodId: "custom-endpoint:ollama",
      providerId: "ollama",
      displayName: "Custom: ollama",
    });
    assert.deepStrictEqual(parseRemovalTarget("custom-endpoint:ollama"), {
      kind: "custom_endpoint",
      providerId: "ollama",
    });
    assert.isNull(resolvePiAuthMethodSpec("oauth:bad/id"));

    assert.isUndefined(sanitizeWebUrl("javascript:alert(1)"));
    assert.isUndefined(sanitizeWebUrl("ftp://example.com"));
    assert.strictEqual(sanitizeEndpointOrigin("https://api.example.com/v1/chat"), "https://api.example.com");

    const redacted = sanitizeAuthErrorDetail(
      new Error("Failed with Bearer abc.def.ghi and https://x.test?code=secret123 sk-testsecret999\ncustom"),
      ["my-raw-api-key"],
    );
    assert.notInclude(redacted, "abc.def.ghi");
    assert.notInclude(redacted, "secret123");
    assert.notInclude(redacted, "sk-testsecret999");

    const withExtraSecret = sanitizeAuthErrorDetail("Rejected key my-raw-api-key now", [
      "my-raw-api-key",
    ]);
    assert.notInclude(withExtraSecret, "my-raw-api-key");
  });

  it("validates API key and custom endpoint submissions", () => {
    const badProvider = parseApiKeyCredentials(instanceId, null, {
      providerId: "default",
      apiKey: "sk-123",
    });
    assert.instanceOf(badProvider, ProviderSetupError);

    const badEndpoint = parseCustomEndpointCredentials(instanceId, null, {
      providerId: "ollama",
      baseUrl: "file:///etc/passwd",
      modelId: "qwen2.5",
    });
    assert.instanceOf(badEndpoint, ProviderSetupError);

    const badWindow = parseCustomEndpointCredentials(instanceId, null, {
      providerId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      modelId: "qwen2.5",
      contextWindow: "-5",
    });
    assert.instanceOf(badWindow, ProviderSetupError);

    const parsed = parseCustomEndpointCredentials(instanceId, null, {
      providerId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "local-secret",
      modelId: "qwen2.5",
      modelName: "Qwen 2.5",
      contextWindow: "65536",
      maxTokens: "8192",
      reasoning: "true",
    });
    assert.notInstanceOf(parsed, ProviderSetupError);
    if (!isProviderSetupError(parsed)) {
      assert.strictEqual(parsed.providerId, "ollama");
      assert.strictEqual(parsed.model.reasoning, true);
      assert.strictEqual(parsed.model.contextWindow, 65536);
      assert.strictEqual(parsed.model.maxTokens, 8192);
    }
  });

  it("builds Pi subProviders from discovered models, stored credentials, and custom endpoints", () => {
    const subProviders = buildPiSubProviders({
      discoveredModels: [
        {
          slug: "openai/gpt-5",
          name: "gpt-5",
          subProvider: "openai",
          isCustom: false,
          capabilities: null,
        },
      ],
      storedCredentials: [
        { providerId: "openai", type: "api_key" },
        { providerId: "anthropic", type: "oauth" },
      ],
      customProviders: [
        {
          providerId: "ollama",
          baseUrl: "http://127.0.0.1:11434/v1",
          api: "openai-completions",
          hasInlineApiKey: false,
          models: [{ id: "qwen2.5" }],
        },
      ],
      unavailableActiveProvider: "xai",
    });
    assert.deepStrictEqual(subProviders, [
      { name: "openai" },
      { name: "ollama", unavailableReason: "Credentials missing." },
      { name: "anthropic", unavailableReason: "No available models." },
      { name: "xai", unavailableReason: "Not signed in." },
    ]);
  });

  it.effect("writes isolated auth.json with 0600 permissions and credential-blind models.json", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-storage-" });
        const agentDir = path.join(root, "agent");

        yield* savePiApiKey(agentDir, "anthropic", "anth-secret-1");
        yield* savePiApiKey(agentDir, "openai", "oai-secret-2");

        const authStat = yield* fs.stat(path.join(agentDir, "auth.json"));
        const dirStat = yield* fs.stat(agentDir);
        if (authStat.mode !== undefined && dirStat.mode !== undefined) {
          assert.strictEqual(dirStat.mode & 0o777, 0o700);
          assert.strictEqual(authStat.mode & 0o777, 0o600);
        }

        yield* upsertPiCustomEndpoint(agentDir, {
          providerId: "ollama",
          baseUrl: "http://127.0.0.1:11434/v1",
          model: { id: "qwen2.5:14b" },
        });
        yield* upsertPiCustomEndpoint(agentDir, {
          providerId: "ollama",
          baseUrl: "http://127.0.0.1:11434/v1",
          apiKey: "explicit-local-key",
          model: { id: "llama3.3", reasoning: true },
        });

        const modelsJsonRaw = yield* fs.readFileString(path.join(agentDir, "models.json"));
        assert.notInclude(modelsJsonRaw, "explicit-local-key");
        assert.notInclude(modelsJsonRaw, "anth-secret-1");

        const authRecord = yield* readPiAuthFile(agentDir);
        assert.deepStrictEqual(authRecord.anthropic, { type: "api_key", key: "anth-secret-1" });
        assert.deepStrictEqual(authRecord.ollama, { type: "api_key", key: "explicit-local-key" });

        const modelsSummary = yield* readPiModelsSummary(agentDir);
        assert.strictEqual(modelsSummary.length, 1);
        assert.strictEqual(modelsSummary[0]?.models.length, 2);

        yield* removePiCustomEndpoint(agentDir, "ollama");
        const metaAfterRemove = yield* readPiAuthMetadata(agentDir);
        assert.deepStrictEqual(
          metaAfterRemove.map((entry) => entry.providerId),
          ["anthropic", "openai"],
        );
        assert.deepStrictEqual(yield* readPiModelsSummary(agentDir), []);
      }),
    ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect("rejects malformed existing auth.json instead of silently overwriting it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-corrupt-" });
        const agentDir = path.join(root, "agent");
        yield* fs.makeDirectory(agentDir, { recursive: true });
        yield* fs.writeFileString(path.join(agentDir, "auth.json"), "{ not-valid-json");

        const error = yield* Effect.flip(savePiApiKey(agentDir, "openai", "sk-new"));
        assert.include(error.detail, "malformed");
        assert.strictEqual(yield* fs.readFileString(path.join(agentDir, "auth.json")), "{ not-valid-json");
      }),
    ).pipe(Effect.provide(baseTestLayer)),
  );
});

describe("PiAuthController flows", () => {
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
        const updateStart = yield* controller.start("owner-a", Effect.void, "custom-endpoint:ollama");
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

  it.effect("isolates OAuth flow by owner session and queues callback before manual_code prompt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let promptFired = false;
        const runner: PiOAuthLoginRunner = Effect.fn("TestOAuthRunner")(
          function* (req) {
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
          },
          Effect.orDie,
        );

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

  it.effect("surfaces deviceCode expiry, supports cancellation abort, and gates access on logout", () =>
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

        const { controller, agentDir, path, fs } = yield* makeIsolatedHarness({ oauthRunner: runner });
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
            Effect.onInterrupt(() => Deferred.succeed(leaseInterrupted, undefined).pipe(Effect.ignore)),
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
        const runner: PiOAuthLoginRunner = Effect.fn("PromptSelectOAuthRunner")(
          function* (req) {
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
          },
          Effect.orDie,
        );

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
        const browserDeclineRunner: PiOAuthLoginRunner = Effect.fn("DeclineRunner")(function* (req) {
          req.onEvent({
            type: "browser",
            url: "https://login.example.test/start",
            message: "Open browser",
            acceptsCallback: true,
          });
          return yield* Effect.never;
        });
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

  it("redacts JSON secret fields, JWTs, start-of-string query tokens, and rejects unsafe URLs or prototype keys", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzIn0.signatureToken999";
    const detail = sanitizeAuthErrorDetail(
      `code=topsecret&state=st1 {"access_token":"tok123","refresh_token":"ref456","client_secret":"sec789"} ${jwt}`,
    );
    assert.notInclude(detail, "topsecret");
    assert.notInclude(detail, "st1");
    assert.notInclude(detail, "tok123");
    assert.notInclude(detail, "ref456");
    assert.notInclude(detail, "sec789");
    assert.notInclude(detail, "eyJhbGciOiJIUzI1NiJ9");

    assert.isUndefined(sanitizeWebUrl("https://user:pass@example.com/auth"));
    assert.isUndefined(sanitizeEndpointBaseUrl("http://user:pass@127.0.0.1:11434/v1"));
    assert.isUndefined(sanitizeEndpointBaseUrl("http://127.0.0.1:11434/v1?api_key=leak"));
    assert.isUndefined(sanitizeEndpointBaseUrl("http://127.0.0.1:11434/v1#frag"));
    assert.isDefined(sanitizeEndpointBaseUrl("http://127.0.0.1:11434/v1"));

    const userInfoEndpoint = parseCustomEndpointCredentials(instanceId, null, {
      providerId: "ollama",
      baseUrl: "http://user:pass@127.0.0.1:11434/v1",
      modelId: "qwen2.5",
    });
    assert.isTrue(isProviderSetupError(userInfoEndpoint));

    for (const badId of ["__proto__", "constructor", "prototype", "toString", "valueOf", "a".repeat(65)]) {
      assert.isFalse(isValidPiProviderId(badId));
    }
  });

  it.effect("keeps auth.json and models.json consistent on malformed files and filters unsafe provider keys", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-storage-safe-" });
        const agentDir = path.join(root, "agent");
        yield* fs.makeDirectory(agentDir, { recursive: true });

        // Malformed auth.json prevents models.json from being written during upsertPiCustomEndpoint.
        yield* fs.writeFileString(path.join(agentDir, "auth.json"), "{ invalid-auth");
        const authErr = yield* Effect.flip(
          upsertPiCustomEndpoint(agentDir, {
            providerId: "ollama",
            baseUrl: "http://127.0.0.1:11434/v1",
            apiKey: "secret-key",
            model: { id: "qwen2.5" },
          }),
        );
        assert.include(authErr.detail, "malformed");
        assert.isFalse(yield* fs.exists(path.join(agentDir, "models.json")));

        // Malformed providers section or non-object provider entry in models.json fails closed.
        yield* fs.writeFileString(path.join(agentDir, "auth.json"), "{}\n");
        yield* fs.writeFileString(path.join(agentDir, "models.json"), '{"providers": []}');
        const badProvidersErr = yield* Effect.flip(
          upsertPiCustomEndpoint(agentDir, {
            providerId: "ollama",
            baseUrl: "http://127.0.0.1:11434/v1",
            model: { id: "qwen2.5" },
          }),
        );
        assert.include(badProvidersErr.detail, "malformed");

        yield* fs.writeFileString(path.join(agentDir, "models.json"), '{"providers": {"ollama": null}}');
        const badEntryErr = yield* Effect.flip(removePiCustomEndpoint(agentDir, "ollama"));
        assert.include(badEntryErr.detail, "malformed");

        // Prototype/oversized keys in auth.json and models.json are ignored by metadata/summary readers.
        yield* fs.writeFileString(
          path.join(agentDir, "auth.json"),
          JSON.stringify({
            "__proto__": { type: "api_key", key: "bad" },
            ["x".repeat(65)]: { type: "api_key", key: "bad" },
            openai: { type: "api_key", key: "good" },
          }),
        );
        yield* fs.writeFileString(
          path.join(agentDir, "models.json"),
          JSON.stringify({
            providers: {
              constructor: { baseUrl: "http://127.0.0.1:11434/v1", models: [{ id: "m" }] },
              ollama: { baseUrl: "http://127.0.0.1:11434/v1", models: [{ id: "qwen2.5" }] },
            },
          }),
        );
        assert.deepStrictEqual(yield* readPiAuthMetadata(agentDir), [
          { providerId: "openai", type: "api_key" },
        ]);
        assert.deepStrictEqual(
          (yield* readPiModelsSummary(agentDir)).map((entry) => entry.providerId),
          ["ollama"],
        );
      }),
    ).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect("cancelling OAuth while onBeforeCommit is in flight resets changingRef without writing auth.json", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const stopEntered = yield* Deferred.make<void>();
        const releaseStop = yield* Deferred.make<void>();
        const runner: PiOAuthLoginRunner = Effect.fn("InFlightCommitOAuthRunner")(
          function* (req) {
            req.onEvent({
              type: "browser",
              url: "https://auth.example.test/authorize",
              message: "Open browser",
              acceptsCallback: true,
            });
            yield* req.onBeforeCommit;
            yield* savePiApiKey(req.agentDir, req.providerId, "should-never-write");
          },
          Effect.orDie,
        );

        const { controller, fs, path, agentDir } = yield* makeIsolatedHarness({ oauthRunner: runner });
        const started = yield* controller.start(
          "owner-a",
          Deferred.succeed(stopEntered, undefined).pipe(Effect.andThen(Deferred.await(releaseStop))),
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

  it.effect("resets changingRef before post-write failure and still refreshes snapshot when wroteAuthFile is set", () =>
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
          yield* req
            .commitCredentialWrite!(
              writePiAuthFile(req.agentDir, {
                [req.providerId]: { type: "api_key", key: "written-key" },
              }).pipe(Effect.tap(() => Effect.sync(() => req.onAuthFileWritten?.()))),
            )
            .pipe(Effect.orDie);
          changingDuringPostWrite = yield* controllerHandle!.isChangingCredentials!;
          yield* Deferred.succeed(postWriteSeen, undefined).pipe(Effect.ignore);
          return yield* new PiOAuthFlowError({
            detail: "Sync failed after write with code=opaque-secret-value and state=st999",
            cancelled: false,
          });
        });

        const { controller, getRefreshCount } = yield* makeIsolatedHarness({ oauthRunner: runner });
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

  it.effect("serializes concurrent shared-agentDir controller writes, guards double-submit, and rejects corrupt removeMethod", () =>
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
          Deferred.succeed(stopEntered, undefined).pipe(Effect.andThen(Deferred.await(releaseStop))),
          "api-key:anthropic",
        );
        const startB = yield* harnessB.controller.start("owner-b", Effect.void, "api-key:openai");

        const respondA = yield* harnessA.controller
          .respond!("owner-a", {
            instanceId: ProviderInstanceId.make("pi-a"),
            flowId: startA.flowId!,
            interactionId: startA.interaction!.id,
            response: { type: "credentials", values: { apiKey: "anth-key" } },
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(stopEntered);

        const accessErr = yield* Effect.flip(
          harnessB.controller.withAccess!(Effect.void).pipe(Effect.scoped),
        );
        assert.include(accessErr.detail, "currently being updated");

        // Double-submit on A and concurrent write on B both wait behind A on the shared write lock.
        const doubleA = yield* harnessA.controller
          .respond!("owner-a", {
            instanceId: ProviderInstanceId.make("pi-a"),
            flowId: startA.flowId!,
            interactionId: startA.interaction!.id,
            response: { type: "credentials", values: { apiKey: "anth-overwrite" } },
          })
          .pipe(Effect.forkChild);
        const respondB = yield* harnessB.controller
          .respond!("owner-b", {
            instanceId: ProviderInstanceId.make("pi-b"),
            flowId: startB.flowId!,
            interactionId: startB.interaction!.id,
            response: { type: "credentials", values: { apiKey: "openai-key" } },
          })
          .pipe(Effect.forkChild);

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
