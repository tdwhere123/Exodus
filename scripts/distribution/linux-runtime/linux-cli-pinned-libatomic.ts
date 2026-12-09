// @effect-diagnostics-next-line nodeBuiltinImport:off -- Digest the two small official Debian package inputs.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class PinnedLibatomicError extends Schema.TaggedError<
  PinnedLibatomicError,
  { readonly brand: unique symbol }
>()("PinnedLibatomicError", { detail: Schema.String }) {
  override get message() {
    return this.detail;
  }
}

// Debian trixie, gcc-14 14.2.0-19 (GNU/Linux amd64 only).
// https://packages.debian.org/de/trixie/amd64/libatomic1/download
// https://packages.debian.org/trixie/amd64/gcc-14-base/download
const version = "14.2.0-19";
const libraryPin = {
  name: "libatomic1",
  size: 9_308,
  sha256: "212b399aae2f7299203d261a57e49372e09565a9a5ea971905f94a3960366c05",
};
const copyrightPin = {
  name: "gcc-14-base",
  size: 49_432,
  sha256: "5b6825de4263824b78c4c51f6476414f3b4e89c2ab63e81dc8b9b5501e867cf6",
};
const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const extractPinnedDeb = Effect.fn("linuxCliLibatomic.extract")(function* (
  inputFile: string,
  extractionRoot: string,
  pin: typeof libraryPin,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const stat = yield* fs.stat(inputFile);
  if (stat.type !== "File" || stat.size !== BigInt(pin.size)) {
    return yield* new PinnedLibatomicError({
      detail: `Expected the exact ${pin.name} Debian package size.`,
    });
  }
  const bytes = yield* fs.readFile(inputFile);
  if (sha256(bytes) !== pin.sha256) {
    return yield* new PinnedLibatomicError({
      detail: `The ${pin.name} package did not match its pinned SHA-256.`,
    });
  }
  // dpkg-deb sees the same already verified bytes in private staging.
  const deb = path.join(extractionRoot, `${pin.name}.deb`);
  yield* fs.writeFile(deb, bytes);
  const metadata = yield* spawner.string(
    ChildProcess.make("dpkg-deb", ["--field", deb, "Package", "Version", "Architecture", "Source"]),
  );
  const fields = new Set(metadata.trim().split(/\r?\n/));
  if (
    fields.size !== 4 ||
    !fields.has(`Package: ${pin.name}`) ||
    !fields.has(`Version: ${version}`) ||
    !fields.has("Architecture: amd64") ||
    !fields.has("Source: gcc-14")
  ) {
    return yield* new PinnedLibatomicError({
      detail: `The ${pin.name} Debian metadata did not match its pin.`,
    });
  }
  const code = yield* spawner
    .spawn(ChildProcess.make("dpkg-deb", ["--extract", deb, extractionRoot]))
    .pipe(Effect.flatMap((child) => child.exitCode));
  if (Number(code) !== 0) {
    return yield* new PinnedLibatomicError({ detail: `dpkg-deb could not extract ${pin.name}.` });
  }
});

export const stagePinnedDebianLibatomic = Effect.fn("linuxCliLibatomic.stage")(function* (input: {
  readonly libraryDeb: string;
  readonly copyrightDeb: string;
  readonly contentDir: string;
  readonly gplAndException: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-libatomic-verified-" });
  yield* extractPinnedDeb(input.libraryDeb, root, libraryPin);
  yield* extractPinnedDeb(input.copyrightDeb, root, copyrightPin);
  const library = yield* fs.readFile(
    path.join(root, "usr/lib/x86_64-linux-gnu/libatomic.so.1.2.0"),
  );
  const copyright = yield* fs.readFile(path.join(root, "usr/share/doc/gcc-14-base/copyright"));
  const fileHash = "9558489f171274c220104894258f483055853ed8a23d4ff754c850ce55765aa2";
  if (
    sha256(library) !== fileHash ||
    sha256(copyright) !== "20390f8a6f3b1e4d7cb45dd8652dabb259bbef688cbad839bcdb0b9ba7252f79"
  ) {
    return yield* new PinnedLibatomicError({
      detail: "Extracted Debian library or copyright failed its pin.",
    });
  }

  const libDir = path.join(input.contentDir, "lib");
  const target = path.join(libDir, "libatomic.so.1");
  yield* fs.makeDirectory(libDir, { recursive: true });
  yield* fs.writeFile(target, library);
  if (sha256(yield* fs.readFile(target)) !== fileHash) {
    return yield* new PinnedLibatomicError({
      detail: "Staged libatomic.so.1 differs from the verified package.",
    });
  }
  const notice = [
    `Unmodified libatomic.so.1.2.0 from Debian libatomic1 ${version} (amd64).`,
    `Debian copyright from gcc-14-base ${version} (amd64).`,
    "Corresponding GCC source: https://sources.debian.org/src/gcc-14/14.2.0-19/",
    "Source archives: https://packages.debian.org/source/trixie/gcc-14",
    "",
    new TextDecoder().decode(copyright),
    "",
    yield* fs.readFileString(input.gplAndException),
  ].join("\n");
  yield* fs.writeFileString(`${target}.LICENSE`, notice);
  yield* Effect.log(
    "[cli-archive] Bundled verified Debian libatomic1 with GCC copyright and license.",
  );
});
