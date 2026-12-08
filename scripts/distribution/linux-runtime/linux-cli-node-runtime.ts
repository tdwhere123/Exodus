import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@exodus/shared/HostProcess";

import pins from "../../../pins.json" with { type: "json" };

type LinuxArchiveArchitecture = "x64" | "arm64";
const nodeVersion = `v${pins.exodus.engines.node}`;

export class LinuxCliNodeRuntimeError extends Schema.TaggedError<
  LinuxCliNodeRuntimeError,
  { readonly brand: unique symbol }
>()("LinuxCliNodeRuntimeError", { detail: Schema.String }) {
  override get message() {
    return this.detail;
  }
}

interface LinuxCliNodeSource {
  readonly binary: string;
  readonly license: string;
}

const probeNodeVersion = Effect.fn("linuxCliNodeRuntime.probeVersion")(function* (binary: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const actual = yield* spawner.string(
    ChildProcess.make(binary, ["--version"], { env: { PATH: "" }, extendEnv: false }),
  );
  if (actual.trim() !== nodeVersion) {
    return yield* new LinuxCliNodeRuntimeError({
      detail: `The Linux archive requires plain Node ${nodeVersion}, got ${actual.trim()}.`,
    });
  }
});

export const resolveLinuxCliNodeSource = Effect.fn("linuxCliNodeRuntime.resolve")(function* (
  targetArch: LinuxArchiveArchitecture,
) {
  const hostPlatform = yield* HostProcess.Platform;
  const hostArch = yield* HostProcess.Architecture;
  const libc = yield* HostProcess.LinuxLibc;
  const isSea = yield* HostProcess.IsExecutable;
  if (hostPlatform !== "linux" || targetArch !== hostArch || libc !== "gnu" || isSea) {
    return yield* new LinuxCliNodeRuntimeError({
      detail: `Build the Linux ${targetArch} archive on same-architecture glibc Linux with plain Node ${nodeVersion}.`,
    });
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const binary = yield* fs.realPath(yield* HostProcess.ExecutablePath);
  const expectedMachine = targetArch === "x64" ? 62 : 183;
  const prefix = yield* fs.open(binary, { flag: "r" }).pipe(
    Effect.flatMap((file) => file.readAlloc(20)),
    Effect.scoped,
  );
  const header = Option.getOrUndefined(prefix);
  if (
    header === undefined ||
    header.length !== 20 ||
    header[0] !== 0x7f ||
    header[1] !== 0x45 ||
    header[2] !== 0x4c ||
    header[3] !== 0x46 ||
    header[4] !== 2 ||
    header[5] !== 1 ||
    header[18] !== expectedMachine ||
    header[19] !== 0
  ) {
    return yield* new LinuxCliNodeRuntimeError({
      detail: `The current Node executable is not a native 64-bit little-endian Linux ${targetArch} ELF.`,
    });
  }

  const license = path.join(path.dirname(binary), "..", "LICENSE");
  const licenseStat = yield* fs.stat(license).pipe(Effect.option);
  if (
    Option.isNone(licenseStat) ||
    licenseStat.value.type !== "File" ||
    licenseStat.value.size === 0n
  ) {
    return yield* new LinuxCliNodeRuntimeError({
      detail: `Node's distribution LICENSE was not found at ${license}. Run the build with the binary under the pinned Node distribution's bin/ directory.`,
    });
  }
  yield* probeNodeVersion(binary);
  return { binary, license } satisfies LinuxCliNodeSource;
});

export const verifyLinuxCliNodeRuntime = Effect.fn("linuxCliNodeRuntime.verify")(function* (
  contentDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const binary = path.join(contentDir, "runtime", "node");
  const license = path.join(contentDir, "runtime", "node.LICENSE");
  const bundledLibatomic = path.join(contentDir, "lib", "libatomic.so.1");
  for (const required of [binary, license, bundledLibatomic]) {
    const stat = yield* fs.stat(required).pipe(Effect.option);
    if (Option.isNone(stat) || stat.value.type !== "File" || stat.value.size === 0n) {
      return yield* new LinuxCliNodeRuntimeError({
        detail: `The Linux archive is missing ${path.relative(contentDir, required)}.`,
      });
    }
  }
  const ldd = yield* spawner.string(
    ChildProcess.make("ldd", [binary], { env: { PATH: "/usr/bin:/bin" }, extendEnv: false }),
  );
  const library = /libatomic\.so\.1 => (\/.*) \(0x[0-9a-f]+\)/.exec(ldd)?.[1];
  if (
    library === undefined ||
    (yield* fs.realPath(library)) !== (yield* fs.realPath(bundledLibatomic))
  ) {
    return yield* new LinuxCliNodeRuntimeError({
      detail: "The bundled Node executable does not load the archive's libatomic.so.1.",
    });
  }
  yield* probeNodeVersion(binary);
});

export const stageLinuxCliNodeRuntime = Effect.fn("linuxCliNodeRuntime.stage")(function* (
  source: LinuxCliNodeSource,
  contentDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const runtime = path.join(contentDir, "runtime");
  const binary = path.join(runtime, "node");
  yield* fs.makeDirectory(runtime, { recursive: true });
  yield* fs.copyFile(source.binary, binary);
  yield* fs.copyFile(source.license, path.join(runtime, "node.LICENSE"));
  yield* fs.chmod(binary, 0o755);
  const patch = yield* spawner
    .spawn(ChildProcess.make("patchelf", ["--set-rpath", "$ORIGIN/../lib", binary]))
    .pipe(Effect.flatMap((child) => child.exitCode));
  if (Number(patch) !== 0) {
    return yield* new LinuxCliNodeRuntimeError({
      detail: `patchelf could not set the bundled Node RUNPATH (exit ${String(patch)}).`,
    });
  }
  yield* verifyLinuxCliNodeRuntime(contentDir);
});
