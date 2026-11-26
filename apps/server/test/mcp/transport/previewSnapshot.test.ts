import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ServerConfig } from "../../../src/config.ts";
import { saveScreenshot } from "../../../src/mcp/transport/previewSnapshot.ts";

it.effect("distinguishes an unavailable artifact directory from a missing screenshot", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* fs.makeTempFileScoped();
    const failure = yield* Effect.flip(saveScreenshot("https://example.test", new Uint8Array([1]))).pipe(
      Effect.provide(Layer.mock(ServerConfig)({ browserArtifactsDir: file })),
    );
    expect(failure).toMatchObject({ _tag: "PreviewScreenshotSaveError", stage: "create_directory" });
    const empty = yield* Effect.flip(saveScreenshot("https://example.test", new Uint8Array())).pipe(
      Effect.provide(Layer.mock(ServerConfig)({ browserArtifactsDir: file })),
    );
    expect(empty).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "invalid_request" });
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto))),
);
