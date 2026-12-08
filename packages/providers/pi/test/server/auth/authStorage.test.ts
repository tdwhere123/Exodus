import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import {
  readPiAuthFile,
  readPiAuthMetadata,
  readPiModelsSummary,
  removePiCustomEndpoint,
  savePiApiKey,
  upsertPiCustomEndpoint,
} from "../../../src/server/auth/authStorage.ts";

const baseTestLayer = Layer.mergeAll(
  NodeServices.layer,
  Layer.succeed(HostProcess.Platform, "linux"),
);

describe("authStorage", () => {
  it.effect(
    "retains a custom model's image capability on credential refresh unless explicitly changed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-images-" });
        const endpoint = {
          providerId: "vision-fixture",
          baseUrl: "http://127.0.0.1:11434/v1",
        };
        yield* upsertPiCustomEndpoint(agentDir, {
          ...endpoint,
          model: { id: "vision-model", supportsImages: true },
        });
        yield* upsertPiCustomEndpoint(agentDir, {
          ...endpoint,
          model: { id: "vision-model" },
        });
        assert.strictEqual(
          (yield* readPiModelsSummary(agentDir))[0]?.models[0]?.supportsImages,
          true,
        );
        yield* upsertPiCustomEndpoint(agentDir, {
          ...endpoint,
          model: { id: "vision-model", supportsImages: false },
        });
        assert.strictEqual(
          (yield* readPiModelsSummary(agentDir))[0]?.models[0]?.supportsImages,
          false,
        );
      }).pipe(Effect.provide(baseTestLayer)),
  );

  it.effect.each([
    { file: "auth.json", read: readPiAuthMetadata },
    { file: "models.json", read: readPiModelsSummary },
  ])("rejects malformed $file metadata and treats an absent file as empty", ({ file, read }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-metadata-" });
      assert.deepStrictEqual(yield* read(agentDir), []);
      const secret = "redacted-test-credential";
      for (const malformed of [`{"key":"${secret}"`, "", "[]"]) {
        yield* fs.writeFileString(path.join(agentDir, file), malformed);
        const result: Effect.Effect<
          ReadonlyArray<unknown>,
          Effect.Error<ReturnType<typeof read>>,
          Effect.Services<ReturnType<typeof read>>
        > = read(agentDir);
        const error = yield* Effect.flip(result);
        assert.include(error.detail, "malformed");
        assert.notInclude(JSON.stringify(error), secret);
      }
    }).pipe(Effect.provide(baseTestLayer)),
  );
  it.effect(
    "writes isolated auth.json with 0600 permissions and credential-blind models.json",
    () =>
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
        assert.strictEqual(
          yield* fs.readFileString(path.join(agentDir, "auth.json")),
          "{ not-valid-json",
        );
      }),
    ).pipe(Effect.provide(baseTestLayer)),
  );
  it.effect(
    "keeps auth.json and models.json consistent on malformed files and filters unsafe provider keys",
    () =>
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

          yield* fs.writeFileString(
            path.join(agentDir, "models.json"),
            '{"providers": {"ollama": null}}',
          );
          const badEntryErr = yield* Effect.flip(removePiCustomEndpoint(agentDir, "ollama"));
          assert.include(badEntryErr.detail, "malformed");

          // Prototype/oversized keys in auth.json and models.json are ignored by metadata/summary readers.
          yield* fs.writeFileString(
            path.join(agentDir, "auth.json"),
            JSON.stringify({
              __proto__: { type: "api_key", key: "bad" },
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
});
