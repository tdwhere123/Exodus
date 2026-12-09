import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import JSZip from "jszip";

import pins from "../../../pins.json" with { type: "json" };

type WindowsArchiveArchitecture = "x64" | "arm64";
const machineFor = { x64: 0x8664, arm64: 0xaa64 } as const;
export const windowsCliNodeVersion = `v${pins.exodus.engines.node}`;

class WindowsCliNodeRuntimeError extends Schema.TaggedError<
  WindowsCliNodeRuntimeError,
  { readonly brand: unique symbol }
>()("WindowsCliNodeRuntimeError", { detail: Schema.String }) {
  override get message() {
    return this.detail;
  }
}

function matchesWindowsPeTarget(bytes: Uint8Array, arch: WindowsArchiveArchitecture): boolean {
  if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = view.getUint32(0x3c, true);
  return (
    offset >= 0x40 &&
    offset <= bytes.length - 26 &&
    view.getUint32(offset, true) === 0x00004550 &&
    view.getUint16(offset + 4, true) === machineFor[arch] &&
    view.getUint16(offset + 24, true) === 0x20b
  );
}

/** Use the exact release ZIP used to build the SEA, not a node.exe from PATH or a build cache. */
export const stageWindowsCliNodeRuntime = Effect.fn("windowsCliNodeRuntime.stage")(function* (
  distributionDir: string,
  contentDir: string,
  arch: WindowsArchiveArchitecture,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const distribution = `node-${windowsCliNodeVersion}-win-${arch}`;
  const file = `${distribution}.zip`;
  const [archive, checksums] = yield* Effect.all([
    fs.readFile(path.join(distributionDir, file)),
    fs.readFileString(path.join(distributionDir, "SHASUMS256.txt")),
  ]);
  const matches = checksums
    .split(/\r?\n/)
    .map((line) => /^([a-f0-9]{64}) [ *]([^\s]+)$/i.exec(line))
    .filter((match) => match?.[2] === file);
  const expected = matches.length === 1 ? matches[0]?.[1]?.toLowerCase() : undefined;
  if (!expected || (yield* digest.digestHex(Digest.sha256, archive)) !== expected) {
    return yield* new WindowsCliNodeRuntimeError({
      detail: `Windows Node archive checksum missing, ambiguous, or mismatched for ${file}.`,
    });
  }

  const invalidArchive = new WindowsCliNodeRuntimeError({
    detail: `Could not extract node.exe and LICENSE from ${file}.`,
  });
  const zip = yield* Effect.tryPromise({
    try: () => JSZip.loadAsync(archive),
    catch: () => invalidArchive,
  });
  const node = zip.file(`${distribution}/node.exe`);
  const license = zip.file(`${distribution}/LICENSE`);
  if (!node || !license) return yield* invalidArchive;
  const [binary, licenseBytes] = yield* Effect.tryPromise({
    try: () => Promise.all([node.async("uint8array"), license.async("uint8array")]),
    catch: () => invalidArchive,
  });
  if (!matchesWindowsPeTarget(binary, arch) || licenseBytes.length === 0) {
    return yield* new WindowsCliNodeRuntimeError({
      detail: `Expected a Windows ${arch} PE32+ node.exe and nonempty LICENSE in ${file}.`,
    });
  }

  const runtime = path.join(contentDir, "runtime");
  yield* fs.makeDirectory(runtime);
  // Preserve upstream Authenticode bytes; unlike exodus.exe, this file is not a modified SEA.
  yield* fs.writeFile(path.join(runtime, "node.exe"), binary, { flag: "wx" });
  yield* fs.writeFile(path.join(runtime, "node.LICENSE"), licenseBytes, { flag: "wx" });
});
