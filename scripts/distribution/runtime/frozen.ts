// @effect-diagnostics nodeBuiltinImport:off - Validates pinned release metadata, never resolves a second graph.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import { resolveSpawnCommand } from "@exodus/shared/shell";
import { fromYaml } from "@exodus/shared/schemaYaml";
import rootPackage from "../../../package.json" with { type: "json" };
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ChildProcess } from "effect/process";
import { runCommand, spawnAndCollectOutput } from "../desktop-artifact/build-process.ts";
import { resolveKeyringNativeArtifacts } from "../desktop-artifact/stage-workspace.ts";
import { createRuntimeImporterManifests, formatRuntimeImporterManifest } from "./imports.ts";
import serverPackage from "../../../apps/server/package.json" with { type: "json" };
import desktopPackage from "../../../apps/desktop/package.json" with { type: "json" };

type RuntimeKind = "server" | "desktop" | "merged";
type RuntimePlatform = "mac" | "win" | "linux";
type RuntimeArch = "x64" | "arm64" | "universal";

class RuntimeClosureError extends Schema.TaggedError<RuntimeClosureError>()("RuntimeClosureError", {
  reason: Schema.String,
}) {
  override get message() {
    return `Frozen runtime closure: ${this.reason}`;
  }
}

const PackageResolution = Schema.Struct({
  resolution: Schema.Record(Schema.String, Schema.Unknown),
});
const RuntimeLock = Schema.Struct({
  packages: Schema.Record(Schema.String, PackageResolution),
  importers: Schema.Record(Schema.String, Schema.Unknown),
});
const decodeLock = Schema.decodeUnknownOption(fromYaml(RuntimeLock));
const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      packageManager: Schema.optional(Schema.String),
      dependencies: Schema.Record(Schema.String, Schema.String),
    }),
  ),
);
const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

function runtimeTargetArgs(input: {
  readonly kind: RuntimeKind;
  readonly platform: RuntimePlatform;
  readonly arch: RuntimeArch;
}) {
  const platform =
    input.platform === "mac" ? "darwin" : input.platform === "win" ? "win32" : "linux";
  return [
    "--node-linker",
    input.kind === "server" ? "hoisted" : "isolated",
    "--os",
    platform,
    "--cpu",
    input.arch === "universal" ? "arm64,x64" : input.arch,
    ...(input.platform === "linux" ? ["--libc", "glibc"] : []),
  ];
}

export function runtimeDeployArgs(input: {
  readonly kind: RuntimeKind;
  readonly platform: RuntimePlatform;
  readonly arch: RuntimeArch;
  readonly destination: string;
}) {
  return [
    "--filter",
    `@exodus/runtime-stage-${input.kind}`,
    "deploy",
    "--prod",
    "--frozen-lockfile",
    ...runtimeTargetArgs(input),
    // Platform selectors are variadic; end option parsing before the sole destination.
    "--",
    input.destination,
  ];
}

// pnpm 12 lockfiles contain a manager document and the application graph.
// Compare package resolutions, not merely version strings or installed names.
function readApplicationLock(value: string) {
  const parts = value.split(/^---\r?$/m).filter((part) => part.trim().length > 0);
  const docs = parts.map((part) => decodeLock(part));
  if (docs.some(Option.isNone)) return undefined;
  const graphs = docs.flatMap((doc) =>
    Option.isSome(doc) &&
    Object.keys(doc.value.packages).some(
      (name) => !name.startsWith("@pnpm/exe.") && !name.startsWith("pnpm@"),
    )
      ? [doc.value]
      : [],
  );
  return graphs.length === 1 ? graphs[0] : undefined;
}

export function verifyRuntimeResolutionSubset(root: string, target: string): boolean {
  const rootGraph = readApplicationLock(root);
  const targetGraph = readApplicationLock(target);
  if (!rootGraph || !targetGraph) return false;
  const source = rootGraph.packages;
  const actual = targetGraph.packages;
  return (
    Object.keys(actual).length > 0 &&
    Object.entries(actual).every(([key, value]) => {
      const locked = source[key]?.resolution;
      if (!locked || typeof locked.integrity !== "string") return false;
      return (
        Object.keys(locked).length === Object.keys(value.resolution).length &&
        Object.entries(locked).every(([name, content]) => value.resolution[name] === content)
      );
    })
  );
}

export const deployFrozenRuntime = Effect.fn("deployFrozenRuntime")(function* (input: {
  readonly repoRoot: string;
  readonly destination: string;
  readonly kind: RuntimeKind;
  readonly platform: RuntimePlatform;
  readonly arch: RuntimeArch;
  readonly verbose: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const expectedVersion = rootPackage.packageManager.split("@").at(-1);
  const versionCommand = yield* resolveSpawnCommand("pnpm", ["--version"]);
  const version = yield* spawnAndCollectOutput(
    ChildProcess.make(versionCommand.command, versionCommand.args, {
      cwd: input.repoRoot,
      shell: versionCommand.shell,
    }),
  );
  if (version.exitCode !== 0 || version.stdout.trim() !== expectedVersion)
    return yield* new RuntimeClosureError({ reason: "pinned pnpm version unavailable" });
  // Native deploy must own the empty destination. Do not resolve, copy or flatten
  // the developer's existing node_modules.
  if (yield* fs.exists(input.destination)) {
    if ((yield* fs.readDirectory(input.destination)).length !== 0)
      return yield* new RuntimeClosureError({ reason: "deployment destination is not empty" });
  }
  const expected = createRuntimeImporterManifests(
    serverPackage.dependencies,
    desktopPackage.dependencies,
  ).find(({ kind }) => kind === input.kind)?.manifest;
  const sourceManifestText = yield* fs.readFileString(
    path.join(input.repoRoot, "scripts/distribution/runtime", input.kind, "package.json"),
  );
  if (!expected || sourceManifestText !== formatRuntimeImporterManifest(expected))
    return yield* new RuntimeClosureError({ reason: "source runtime manifest is outdated" });
  const sourceLock = path.join(input.repoRoot, "pnpm-lock.yaml");
  const targetLock = path.join(input.destination, "pnpm-lock.yaml");
  const sourceBytes = yield* fs.readFile(sourceLock);
  const args = runtimeDeployArgs(input);
  const command = yield* resolveSpawnCommand("pnpm", args);
  yield* runCommand(
    ChildProcess.make(command.command, command.args, {
      cwd: input.repoRoot,
      shell: command.shell,
    }),
    { label: `pnpm frozen runtime deploy (${input.kind})`, verbose: input.verbose },
  );
  const deployedBytes = yield* fs.readFile(targetLock);
  if (
    !verifyRuntimeResolutionSubset(
      Buffer.from(sourceBytes).toString("utf8"),
      Buffer.from(deployedBytes).toString("utf8"),
    )
  )
    return yield* new RuntimeClosureError({
      reason: "deployed package resolution differs from root lock",
    });
  const manifest = yield* decodeManifest(
    yield* fs.readFileString(path.join(input.destination, "package.json")),
  );
  yield* Effect.log(`Native runtime deployment (${input.kind})`, {
    packageManagerDeclared: manifest.packageManager !== undefined,
    rootLockSha256: sha256(sourceBytes),
    targetLockSha256: sha256(deployedBytes),
  });
  const sourceManifest = expected;
  if (
    Object.keys(manifest.dependencies).sort().join("\n") !==
    Object.keys(sourceManifest.dependencies).sort().join("\n")
  )
    return yield* new RuntimeClosureError({
      reason: "deployed dependency roots differ from source manifest",
    });
  const realDestination = yield* fs.realPath(input.destination);
  const actualGraph = readApplicationLock(Buffer.from(deployedBytes).toString("utf8"));
  if (!actualGraph) return yield* new RuntimeClosureError({ reason: "missing deployed graph" });
  const decodePackageIdentity = Schema.decodeUnknownEffect(
    Schema.fromJsonString(
      Schema.Struct({
        name: Schema.String,
        version: Schema.String,
      }),
    ),
  );
  const contained = (real: string) => {
    const relative = path.relative(realDestination, real);
    return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
  };
  for (const name of Object.keys(manifest.dependencies)) {
    const packageDir = path.join(realDestination, "node_modules", ...name.split("/"));
    const real = yield* fs.realPath(packageDir);
    const relative = path.relative(realDestination, real);
    if (
      !contained(real) ||
      (input.kind === "server" && relative !== path.relative(realDestination, packageDir))
    )
      return yield* new RuntimeClosureError({
        reason: "deployed dependency is not contained in the required layout",
      });
    const identity = yield* decodePackageIdentity(
      yield* fs.readFileString(path.join(real, "package.json")),
    );
    if (
      identity.name !== name ||
      !Object.hasOwn(actualGraph.packages, `${identity.name}@${identity.version}`)
    )
      return yield* new RuntimeClosureError({
        reason: "installed package identity does not match the deployed lock",
      });
  }
  const loader = path.join(realDestination, "node_modules", "@napi-rs", "keyring", "index.js");
  const keyringRequire = NodeModule.createRequire(yield* fs.realPath(loader));
  for (const artifact of resolveKeyringNativeArtifacts(input.platform, input.arch)) {
    const binary = yield* Effect.try({
      try: () => keyringRequire.resolve(`${artifact.packageName}/${artifact.binaryFileName}`),
      catch: () =>
        new RuntimeClosureError({ reason: "required target-platform keyring binary is missing" }),
    });
    if (!contained(yield* fs.realPath(binary)))
      return yield* new RuntimeClosureError({
        reason: "target-platform keyring binary is outside the deployment",
      });
  }
  if (input.kind !== "server") {
    // This package's TypeScript peer is typings-only, and the deployed loader
    // must not resolve a compiler from the development workspace.
    const webAuthn = NodeModule.createRequire(
      yield* fs.realPath(
        path.join(realDestination, "node_modules", "electron-webauthn", "package.json"),
      ),
    );
    const compiler = yield* Effect.try({
      try: () => webAuthn.resolve("typescript/package.json"),
      catch: () => undefined,
    }).pipe(Effect.option);
    if (Option.isSome(compiler))
      return yield* new RuntimeClosureError({
        reason: "typing-only WebAuthn peer is unexpectedly installed",
      });
  }
  const readback = yield* resolveSpawnCommand("pnpm", [
    "--dir",
    input.destination,
    "install",
    "--prod",
    "--frozen-lockfile",
    "--lockfile-only",
    "--ignore-scripts",
    ...runtimeTargetArgs(input),
  ]);
  yield* runCommand(
    ChildProcess.make(readback.command, readback.args, {
      cwd: input.repoRoot,
      shell: readback.shell,
    }),
    { label: `pnpm frozen runtime lock readback (${input.kind})`, verbose: input.verbose },
  );
  if (
    sha256(sourceBytes) !== sha256(yield* fs.readFile(sourceLock)) ||
    sha256(deployedBytes) !== sha256(yield* fs.readFile(targetLock))
  )
    return yield* new RuntimeClosureError({
      reason: "root or deployed lock changed during frozen readback",
    });
  yield* Effect.log(`Verified frozen runtime closure (${input.kind})`, {
    roots: Object.keys(manifest.dependencies).length,
    rootLockSha256: sha256(sourceBytes),
    targetLockSha256: sha256(deployedBytes),
  });
  return manifest.dependencies;
});
