import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Digest from "effect/crypto/Digest";
import JSZip from "jszip";

import { stageWindowsCliNodeRuntime, windowsCliNodeVersion } from "./windows-cli-node-runtime.ts";

function makePe(machine: number) {
  const bytes = new Uint8Array(128);
  const view = new DataView(bytes.buffer);
  bytes.set([0x4d, 0x5a]);
  view.setUint32(0x3c, 0x40, true);
  view.setUint32(0x40, 0x00004550, true);
  view.setUint16(0x44, machine, true);
  view.setUint16(0x58, 0x20b, true);
  return bytes;
}

const makeArchive = Effect.fn("test.WindowsNodeArchive")(function* (input: {
  readonly arch?: "x64" | "arm64";
  readonly binary?: Uint8Array;
  readonly noLicense?: boolean;
  readonly changeManifest?: (entry: string) => string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-windows-cli-node-" });
  const content = path.join(root, "versioned-archive-root");
  yield* fs.makeDirectory(content);
  const arch = input.arch ?? "x64";
  const distribution = `node-${windowsCliNodeVersion}-win-${arch}`;
  const zip = new JSZip();
  const binary = input.binary ?? makePe(arch === "x64" ? 0x8664 : 0xaa64);
  zip.file(`${distribution}/node.exe`, binary);
  zip.file(`${distribution}/path-node.exe`, "wrong file");
  if (!input.noLicense) zip.file(`${distribution}/LICENSE`, "test-only upstream license");
  const bytes = yield* Effect.promise(() =>
    zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }),
  );
  const file = `${distribution}.zip`;
  yield* fs.writeFile(path.join(root, file), bytes);
  const entry = `${yield* digest.digestHex(Digest.sha256, bytes)}  ${file}`;
  yield* fs.writeFileString(
    path.join(root, "SHASUMS256.txt"),
    input.changeManifest?.(entry) ?? `${entry}\r\n`,
  );
  return { root, content, binary, runtime: path.join(content, "runtime") };
});

it.layer(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto))(
  "Windows CLI Node runtime",
  (it) => {
    it.effect.each(["x64", "arm64"] as const)(
      "stages unmodified Windows %s Node and its license",
      (arch) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, content, binary, runtime } = yield* makeArchive({ arch });
          yield* stageWindowsCliNodeRuntime(root, content, arch);
          assert.deepEqual(
            Array.from(yield* fs.readFile(path.join(runtime, "node.exe"))),
            Array.from(binary),
          );
          assert.equal(
            yield* fs.readFileString(path.join(runtime, "node.LICENSE")),
            "test-only upstream license",
          );
          assert.isFalse(yield* fs.exists(path.join(runtime, "path-node.exe")));
        }),
    );

    const badChecksums = [
      {
        label: "wrong digest",
        changeManifest: (entry: string) => entry.replace(/^.{64}/, "0".repeat(64)),
      },
      { label: "duplicate record", changeManifest: (entry: string) => `${entry}\n${entry}\n` },
      {
        label: "wrong target",
        changeManifest: (entry: string) => entry.replace("win-x64", "win-arm64"),
      },
    ];
    it.effect.each(badChecksums)(
      "refuses to stage with $label in SHASUMS256",
      ({ changeManifest }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { root, content, runtime } = yield* makeArchive({ changeManifest });
          const failed = yield* stageWindowsCliNodeRuntime(root, content, "x64").pipe(Effect.flip);
          assert.include(failed.message, "checksum");
          assert.isFalse(yield* fs.exists(runtime));
        }),
    );

    it.effect("rejects an incorrectly targeted or truncated executable", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        for (const binary of [makePe(0xaa64), new Uint8Array([0x4d, 0x5a])]) {
          const { root, content, runtime } = yield* makeArchive({ binary });
          const failed = yield* stageWindowsCliNodeRuntime(root, content, "x64").pipe(Effect.flip);
          assert.include(failed.message, "PE32+");
          assert.isFalse(yield* fs.exists(runtime));
        }
      }),
    );

    it.effect("requires a source license and exact target ZIP", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { root, content, runtime } = yield* makeArchive({ noLicense: true });
        const noLicense = yield* stageWindowsCliNodeRuntime(root, content, "x64").pipe(Effect.flip);
        const noZip = yield* stageWindowsCliNodeRuntime(root, content, "arm64").pipe(Effect.flip);
        assert.include(noLicense.message, "LICENSE");
        assert.include(noZip.message, "NotFound");
        assert.isFalse(yield* fs.exists(runtime));
      }),
    );
  },
);
