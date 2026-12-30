// @effect-diagnostics nodeBuiltinImport:off -- Own the local daemon endpoint, CLI process and host-wide lock.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import {
  DESKTOP_DIRECTORY_POLICY,
  desktopCredentialRoots,
  isPathWithin,
  protectedStateRoots,
  RELEASE_HOME_NAME,
} from "@exodus/shared/devHome";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { CONTAINER_WORKSPACE_ROOT, desktopCheckout } from "./desktopWorkspace.ts";
import type { DomainLock } from "./linuxOperationScope.ts";

const image = "exodus-managed-tools:1";
const owner = "org.exodus.operation";
const idPattern = /^[a-f0-9]{64}$/;
const namePattern = /^exodus-op-[a-f0-9-]{36}$/;
const execute = NodeUtil.promisify(NodeChildProcess.execFile);
export interface IsolatedExec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
}

// The socket is an exclusive lock only. No requests or state are accepted.
function localLock(): Promise<DomainLock | null> {
  return new Promise((resolve) => {
    const socket = NodeNet.createServer((client) => client.destroy());
    socket.once("error", () => resolve(null));
    socket.listen({ host: "127.0.0.1", port: 48763, exclusive: true }, () => {
      socket.unref();
      resolve({ close: () => new Promise<void>((done) => socket.close(() => done())) });
    });
  });
}

const decodeContainer = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      Id: Schema.String,
      Image: Schema.String,
      Name: Schema.String,
      State: Schema.Struct({ Running: Schema.Boolean, OOMKilled: Schema.Boolean }),
      Config: Schema.Struct({
        WorkingDir: Schema.String,
        Labels: Schema.Record(Schema.String, Schema.String),
      }),
      HostConfig: Schema.Struct({
        Memory: Schema.Number,
        MemorySwap: Schema.Number,
        ReadonlyRootfs: Schema.Boolean,
        Privileged: Schema.Boolean,
      }),
      Mounts: Schema.Array(
        Schema.Struct({
          Type: Schema.String,
          Source: Schema.String,
          Destination: Schema.String,
          RW: Schema.Boolean,
        }),
      ),
    }),
  ),
);

const mountMatches = (source: string, cwd: string) => {
  if (source === cwd) return true;
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(cwd);
  const suffix = drive
    ? "/" + drive[1]!.toLowerCase() + "/" + drive[2]!.replaceAll("\\", "/")
    : cwd;
  return ["/run/desktop/mnt/host", "/host_mnt"].some((prefix) => source === prefix + suffix);
};

export const desktopEngine = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  if (platform === "win32")
    return {
      command: NodePath.win32.join(
        env.ProgramFiles ?? "C:\\Program Files",
        "Docker",
        "Docker",
        "resources",
        "bin",
        "docker.exe",
      ),
      endpoint: "npipe:////./pipe/dockerDesktopLinuxEngine",
    };
  if (platform === "darwin")
    return {
      command: "/Applications/Docker.app/Contents/Resources/bin/docker",
      endpoint: "unix://" + NodePath.join(home, ".docker/run/docker.sock"),
    };
  return undefined;
});

type Engine = NonNullable<Effect.Success<typeof desktopEngine>> & {
  readonly args?: readonly string[];
};
// Tests can exercise the same adapter against a disposable local Linux daemon.
export const DesktopEngine = Context.Reference<Engine | undefined>(
  "@exodus/server/platform/process/DesktopEngine",
  { defaultValue: () => undefined },
);

export const makeDesktopOperationScope = Effect.fn("DesktopOperationScope.make")(function* (
  engine: Engine,
) {
  const platform = yield* HostProcess.Platform;
  const fs = yield* FileSystem.FileSystem;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const config = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-engine-" });
  const prefix = [...(engine.args ?? []), "--host", engine.endpoint, "--config", config];
  const run = Effect.fn("DesktopOperationScope.control")((...args: string[]) =>
    Effect.tryPromise({
      try: async (signal) =>
        (
          await execute(engine.command, [...prefix, ...args], {
            env: { SystemRoot: env.SystemRoot, HOME: home, USERPROFILE: home },
            windowsHide: true,
            timeout: 8000,
            killSignal: "SIGKILL",
            signal,
            maxBuffer: 1024 * 1024,
          })
        ).stdout.trim(),
      catch: () => "engine_unavailable" as const,
    }),
  );
  const inspect = Effect.fn("DesktopOperationScope.inspect")((id: string) =>
    run("container", "inspect", "--format", "{{json .}}", id).pipe(Effect.flatMap(decodeContainer)),
  );
  const pendingImages = new Map<string, string>();
  const roots = [
    ...protectedStateRoots(NodePath, home, true),
    ...desktopCredentialRoots(NodePath, platform, home, env),
    ...[...DESKTOP_DIRECTORY_POLICY.home, ".docker", RELEASE_HOME_NAME].map((name) =>
      NodePath.resolve(home, name),
    ),
    ...(platform === "win32"
      ? DESKTOP_DIRECTORY_POLICY.windows.map((name) =>
          NodePath.resolve(NodePath.parse(home).root, name),
        )
      : [...DESKTOP_DIRECTORY_POLICY.macOS, ...DESKTOP_DIRECTORY_POLICY.posix]),
  ];
  const allowed = Effect.fn("DesktopOperationScope.workspace")(function* (cwd: string) {
    if (
      !NodePath.isAbsolute(cwd) ||
      /[,\r\n"]/.test(cwd) ||
      cwd.startsWith("\\\\") ||
      (yield* fs.realPath(cwd)) !== cwd ||
      (yield* fs.stat(cwd)).type !== "Directory"
    )
      return false;
    for (const root of roots) {
      if (isPathWithin(NodePath, root, cwd) || isPathWithin(NodePath, cwd, root)) return false;
      // Windows system directories may deny metadata reads even for unrelated projects.
      if (platform === "win32" && !isPathWithin(NodePath, home, root)) continue;
      const resolved = yield* fs
        .realPath(root)
        .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(root)));
      if (isPathWithin(NodePath, resolved, cwd) || isPathWithin(NodePath, cwd, resolved))
        return false;
    }
    return true;
  });
  const workspace = Effect.fn("DesktopOperationScope.mounts")(function* (cwd: string) {
    if (!(yield* allowed(cwd))) return yield* Effect.fail("workspace_unavailable");
    const checkout = desktopCheckout(cwd, platform);
    const directory = checkout?.directory ?? CONTAINER_WORKSPACE_ROOT;
    const mounts = [{ source: cwd, target: directory }];
    if (checkout) {
      const { metadata } = checkout;
      if (!(yield* allowed(metadata))) return yield* Effect.fail("workspace_unavailable");
      // Never follow a gitfile to an arbitrary host directory. Both paths are derived
      // from the checkout layout, and the registration must point back to this checkout.
      const readLinkFile = Effect.fn("DesktopOperationScope.registration")(function* (
        file: string,
      ) {
        if ((yield* fs.realPath(file)) !== file || (yield* fs.stat(file)).size > 4096n)
          return yield* Effect.fail("workspace_unavailable");
        return (yield* fs.readFileString(file)).trimEnd();
      });
      const gitfile = yield* readLinkFile(NodePath.join(cwd, ".git"));
      const id = /^gitdir: \/workspace\/\.git\/worktrees\/([^/\\\r\n:]+)$/.exec(gitfile)?.[1];
      if (!id || id === "." || id === "..") return yield* Effect.fail("workspace_unavailable");
      const back = yield* readLinkFile(NodePath.join(metadata, "worktrees", id, "gitdir"));
      if (back !== directory + "/.git") return yield* Effect.fail("workspace_unavailable");
      mounts.push({ source: metadata, target: CONTAINER_WORKSPACE_ROOT + "/.git" });
    }
    return { directory, mounts };
  });
  const list = Effect.fn("DesktopOperationScope.list")(function* () {
    const rows = yield* run(
      "container",
      "ls",
      "-a",
      "--no-trunc",
      "--filter",
      "label=" + owner,
      "--format",
      "{{.ID}} {{.Names}}",
    );
    const entries = [];
    for (const row of rows ? rows.split(/\r?\n/) : []) {
      const [id, name] = row.split(" ");
      if (!id || !name || !idPattern.test(id) || !namePattern.test(name))
        return yield* Effect.fail("unknown_container");
      entries.push({ id, name });
    }
    return entries;
  });
  const scanOperationScopes = Effect.fn("DesktopOperationScope.scan")(function* () {
    const scopes = [];
    for (const { id, name } of yield* list()) {
      const prior = yield* inspect(id);
      if (prior.Id !== id || prior.Config.Labels[owner] !== name || prior.Name !== "/" + name)
        return { ok: false } as const;
      scopes.push({ directory: name, capBytes: prior.HostConfig.Memory || null });
    }
    return { ok: true, scopes } as const;
  });
  const resolveImage = Effect.fn("DesktopOperationScope.resolveImage")(function* () {
    const descriptor = yield* run(
      "image",
      "inspect",
      "--format",
      '{{.Os}} {{index .Config.Labels "org.exodus.managed-tools"}} {{.Id}}',
      image,
    );
    return /^linux 1 (sha256:[0-9a-f]{64})$/.exec(descriptor)?.[1];
  });
  const prepareWorkloadDomain = () => resolveImage().pipe(Effect.map(Boolean));
  const start = Effect.fn("DesktopOperationScope.start")(function* (
    name: string,
    bytes: number,
    cwd: string,
  ) {
    const { directory, mounts } = yield* workspace(cwd);
    const digest = yield* resolveImage();
    if (!digest) return yield* Effect.fail("image_unavailable");
    const id = yield* run(
      "create",
      "--pull=never",
      "--name",
      name,
      "--label",
      owner + "=" + name,
      "--memory",
      String(bytes),
      "--memory-swap",
      String(bytes),
      "--pids-limit=256",
      ...(NodeProcess.getuid && NodeProcess.getgid
        ? ["--user", NodeProcess.getuid() + ":" + NodeProcess.getgid()]
        : []),
      "--read-only",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      ...mounts.flatMap(({ source, target }) => [
        "--mount",
        "type=bind,source=" + source + ",target=" + target + ",bind-recursive=disabled",
      ]),
      "--workdir",
      directory,
      "--env",
      "HOME=/tmp",
      "--entrypoint",
      "/bin/sleep",
      digest,
      "infinity",
    );
    if (!idPattern.test(id)) return yield* Effect.fail("container_unavailable");
    yield* run("start", id);
    pendingImages.set(name, digest);
    return id;
  });
  const confirm = Effect.fn("DesktopOperationScope.confirm")(function* (
    name: string,
    id: string,
    cwd: string,
    bytes: number,
  ) {
    const info = yield* inspect(id);
    const binds = info.Mounts.filter((m) => m.Type !== "tmpfs");
    const { directory, mounts } = yield* workspace(cwd);
    if (
      info.Id !== id ||
      info.Image !== pendingImages.get(name) ||
      info.Name !== "/" + name ||
      info.Config.Labels[owner] !== name ||
      !info.State.Running ||
      info.HostConfig.Memory !== bytes ||
      info.HostConfig.MemorySwap !== bytes ||
      !info.HostConfig.ReadonlyRootfs ||
      info.HostConfig.Privileged ||
      info.Config.WorkingDir !== directory ||
      binds.length !== mounts.length ||
      !mounts.every(({ source, target }) =>
        binds.some(
          (mount) =>
            mount.RW &&
            mount.Type === "bind" &&
            mount.Destination === target &&
            mountMatches(mount.Source, source),
        ),
      )
    )
      return undefined;
    // Docker can accept --memory with a warning when the controller is unavailable.
    if ((yield* run("exec", id, "/bin/cat", "/sys/fs/cgroup/memory.max")) !== String(bytes))
      return undefined;
    pendingImages.delete(name);
    return {
      command: engine.command,
      args: [...prefix, "exec", "-i", id],
      cwd: directory,
    } satisfies IsolatedExec;
  });
  const drainOperationScope = Effect.fn("DesktopOperationScope.drain")(function* (
    name: string,
    expectedId?: string,
  ) {
    pendingImages.delete(name);
    const existing = (yield* list()).find((row) => row.name === name || row.id === expectedId);
    if (!existing) return { empty: true, oomKilled: null };
    if (existing.name !== name || (expectedId && existing.id !== expectedId))
      return { empty: false, oomKilled: null };
    const info = yield* inspect(existing.id);
    if (info.Id !== existing.id || info.Config.Labels[owner] !== name || info.Name !== "/" + name)
      return { empty: false, oomKilled: null };
    yield* run("rm", "--force", info.Id);
    const empty = !(yield* list()).some((row) => row.id === info.Id || row.name === name);
    return { empty, oomKilled: info.State.OOMKilled };
  });
  return {
    kind: "desktop" as const,
    lockPhysicalDomain: localLock,
    prepareWorkloadDomain,
    operationScopeDirectory: () => "exodus-op-" + NodeCrypto.randomUUID(),
    scanOperationScopes,
    start,
    confirm,
    drainOperationScope,
  };
});
