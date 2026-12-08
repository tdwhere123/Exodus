import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import pins from "../../../pins.json" with { type: "json" };
import { verifyPiArchiveInputs } from "./verify-pi-archive-inputs.ts";

const pin = pins.pi.artifacts["linux-x64"];
const metadataSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeMetadata = Schema.decodeEffect(metadataSchema);
const encodeMetadata = Schema.encodeEffect(metadataSchema);

const stagePi = Effect.fn("test.stagePiArchiveInputs")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const installed = yield* path.fromFileUrl(
    new URL(`../../../apps/server/node_modules/${pin.package}/`, import.meta.url),
  );
  const stage = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-pi-inputs-" });
  const root = path.join(stage, "node_modules", pin.package);
  const chunks = Object.keys(pin.executionGuardInputs).map((name) =>
    path.join(path.dirname(pin.executableSubpath), name),
  );
  for (const file of ["package.json", pin.executableSubpath, ...chunks]) {
    yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
    yield* fs.copyFile(path.join(installed, file), path.join(root, file));
  }
  return { stage, root, chunks, installed };
});

it.layer(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto))("Pi archive inputs", (it) => {
  it.effect("reports the reference target separately from actual win/mac/linux targets", () =>
    Effect.gen(function* () {
      const { stage, chunks } = yield* stagePi();
      for (const target of [
        "win32-x64",
        "win32-arm64",
        "darwin-arm64",
        "darwin-x64",
        "linux-x64",
        "linux-arm64",
      ]) {
        assert.deepEqual(yield* verifyPiArchiveInputs(stage, target), {
          archiveTarget: target,
          referenceTarget: "linux-x64",
          inputsVerified: chunks.length + 1,
          version: pins.pi.version,
        });
      }
    }),
  );

  it.effect("rejects a changed package identity, version or bin even if the code bytes match", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stage, root } = yield* stagePi();
      const metadata = path.join(root, "package.json");
      const original = yield* decodeMetadata(yield* fs.readFileString(metadata));
      for (const change of [
        { name: "other-package" },
        { version: "0.0.0" },
        { bin: { pi: "different.js" } },
      ]) {
        yield* fs.writeFileString(metadata, yield* encodeMetadata({ ...original, ...change }));
        const failed = yield* verifyPiArchiveInputs(stage, "win32-x64").pipe(Effect.flip);
        assert.include(failed.message, "package identity");
      }
    }),
  );

  it.effect(
    "checks the shipped entry and every required guard input, including mac/windows packages",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { stage, root, chunks, installed } = yield* stagePi();
        for (const file of [pin.executableSubpath, ...chunks]) {
          yield* fs.writeFileString(path.join(root, file), "invalid");
          const failed = yield* verifyPiArchiveInputs(stage, "darwin-arm64").pipe(Effect.flip);
          assert.include(failed.message, "differs from the source pin");
          yield* fs.copyFile(path.join(installed, file), path.join(root, file));
        }
        yield* fs.remove(path.join(root, pin.executableSubpath));
        const failed = yield* verifyPiArchiveInputs(stage, "win32-x64").pipe(Effect.flip);
        assert.include(failed.message, "NotFound");
      }),
  );
});
