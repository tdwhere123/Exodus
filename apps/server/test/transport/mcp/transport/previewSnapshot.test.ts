import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { saveScreenshot } from "../../../../src/transport/mcp/transport/previewSnapshot.ts";

it.effect("distinguishes an unavailable artifact directory from a missing screenshot", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* fs.makeTempFileScoped();
    const config = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "preview-snapshot-" })),
    );
    const blockedArtifacts = ServerConfig.layer({ ...config, browserArtifactsDir: file });
    const failure = yield* Effect.flip(
      saveScreenshot("https://example.test", new Uint8Array([1])),
    ).pipe(Effect.provide(blockedArtifacts));
    expect(failure).toMatchObject({
      _tag: "PreviewScreenshotSaveError",
      stage: "create_directory",
    });
    const empty = yield* Effect.flip(saveScreenshot("https://example.test", new Uint8Array())).pipe(
      Effect.provide(blockedArtifacts),
    );
    expect(empty).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "invalid_request" });
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto)),
  ),
);
