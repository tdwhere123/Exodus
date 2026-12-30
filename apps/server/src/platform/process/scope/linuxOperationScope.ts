// @effect-diagnostics nodeBuiltinImport:off -- Linux cgroup2 domain locks, scope names, and atomic rmdir use host Node APIs.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";

export const AGENT_SLICE = "app-exodus-agents.slice";
// Owns every agent slice and competes with the server's unit or scope under app.slice.
export const AGENTS_PARENT_SLICE = "app-exodus.slice";

export function agentWorkloadDomain(uid: number) {
  return `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/${AGENTS_PARENT_SLICE}/${AGENT_SLICE}/exodus-workloads`;
}

export const workloadControlGroup = agentWorkloadDomain(NodeOS.userInfo().uid);

export function parseCgroupCounter(text: string, key: string): number | undefined {
  const match = new RegExp(`^${key} (\\d+)$`, "m").exec(text);
  return match === null ? undefined : Number(match[1]);
}

export interface DomainLock {
  close(): Promise<void>;
}

interface DiscoveredOperationScope {
  readonly directory: string;
  readonly capBytes: number | null;
}

function hasRootMount(mounts: string) {
  return mounts.split("\n").some((line) => {
    const [, , , root, mount] = line.split(" ");
    return root === "/" && mount === "/sys/fs/cgroup" && line.includes(" - cgroup2 ");
  });
}

export const hasDelegatedMemoryScope = Effect.fn("AgentScope.hasDelegatedMemoryScope")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists("/usr/bin/bwrap")) || !(yield* fs.exists("/usr/bin/flock")))
      return false;
    if (yield* fs.exists("/sys/fs/cgroup/cgroup.type")) return false;
    if (!hasRootMount(yield* fs.readFileString("/proc/self/mountinfo"))) return false;
    const parent = workloadControlGroup.slice(0, workloadControlGroup.lastIndexOf("/"));
    const controllers = yield* fs.readFileString(parent + "/cgroup.subtree_control");
    return controllers.trim().split(/\s+/).includes("memory");
  },
  Effect.orElseSucceed(() => false),
);

// All servers lock the same cgroup2 root inode, independent of stateDir. flock(1) takes the
// lock on the inherited FD. The parent's open file description keeps it through helper exit.
async function lockPhysicalDomain(): Promise<DomainLock | null> {
  if (!hasRootMount(await NodeFSP.readFile("/proc/self/mountinfo", "utf8"))) return null;
  // Only the actual hierarchy root lacks cgroup.type. A private namespace may show its
  // delegated subtree as "/" in mountinfo and would otherwise acquire an independent lock.
  try {
    await NodeFSP.stat("/sys/fs/cgroup/cgroup.type");
    return null;
  } catch (cause) {
    if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "ENOENT") throw cause;
  }
  const fd = await NodeFSP.open("/sys/fs/cgroup", "r");
  try {
    const result = NodeChildProcess.spawnSync(
      "/usr/bin/flock",
      ["--exclusive", "--nonblock", "3"],
      {
        stdio: ["ignore", "ignore", "ignore", fd.fd],
        timeout: 2000,
      },
    );
    if (result.status === 0) return fd;
  } catch {
    // Unsupported locks leave protected launches unavailable.
  }
  await fd.close();
  return null;
}

// Per-operation directories live outside stateDir so every local server sees the same survivors.
const operationGroupName = /^operation-[0-9a-f-]{36}$/;

function operationScopeDirectory(
  id: string = NodeCrypto.randomUUID(),
  domain = workloadControlGroup,
): string {
  return `${domain}/operation-${id}`;
}

const prepareWorkloadDomain = Effect.fn("AgentScope.prepareWorkloadDomain")(function* (
  domain = workloadControlGroup,
) {
  const fs = yield* FileSystem.FileSystem;
  // The agent slice must already exist under the user's delegated controller tree.
  if (!(yield* fs.exists("/usr/bin/bwrap"))) return false;
  const existing = yield* fs.exists(domain);
  if (!existing) {
    yield* fs
      .makeDirectory(domain)
      .pipe(Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void));
  }
  const controllers = fs
    .readFileString(domain + "/cgroup.subtree_control")
    .pipe(Effect.map((text) => text.trim().split(/\s+/)));
  if ((yield* controllers).includes("memory")) return true;
  yield* fs.writeFileString(domain + "/cgroup.subtree_control", "+memory");
  return (yield* controllers).includes("memory");
});

const readOperationCap = Effect.fn("AgentScope.readOperationCap")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const raw = (yield* fs.readFileString(directory + "/memory.max")).trim();
  const bytes = Number(raw);
  return Number.isSafeInteger(bytes) && bytes > 0 && String(bytes) === raw ? bytes : null;
});

const capOperationScope = Effect.fn("AgentScope.capOperation")(function* (
  directory: string,
  bytes: number,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(directory + "/memory.max", String(bytes));
  return (yield* readOperationCap(directory)) === bytes;
});

const createOperationScope = Effect.fn("AgentScope.createOperationScope")(function* (
  directory: string,
  bytes: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const created = yield* fs.makeDirectory(directory).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!created) return { created: false, capped: false };
  const capped = yield* capOperationScope(directory, bytes).pipe(Effect.orElseSucceed(() => false));
  return { created: true, capped };
});

const scanOperationScopes = Effect.fn("AgentScope.scanOperationScopes")(function* () {
  const fs = yield* FileSystem.FileSystem;
  // A different server (including another user manager) may have lost the host lock on crash.
  // Inaccessible prior domains quarantine admission. Missing inactive slices have no descendants.
  const userSlices = yield* fs.readDirectory("/sys/fs/cgroup/user.slice");
  const scopes: Array<DiscoveredOperationScope> = [];
  for (const slice of userSlices) {
    const uid = /^user-(\d+)\.slice$/.exec(slice)?.[1];
    if (uid === undefined) continue;
    const domain = agentWorkloadDomain(Number(uid));
    const entries = yield* fs
      .readDirectory(domain)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));
    for (const entry of entries) {
      if (!operationGroupName.test(entry)) {
        if ((yield* fs.stat(domain + "/" + entry)).type === "Directory") {
          return { ok: false, reason: "unknown_group" } as const;
        }
        continue;
      }
      const directory = domain + "/" + entry;
      const capBytes = yield* readOperationCap(directory).pipe(Effect.orElseSucceed(() => null));
      scopes.push({ directory, capBytes });
    }
  }
  return { ok: true, scopes } as const;
});

const verifyOperationMember = Effect.fn("AgentScope.verifyOperationMember")(function* (
  directory: string,
  pid: number,
  bytes: number,
  expectedCwd?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const members = (yield* fs.readFileString(directory + "/cgroup.procs")).trim().split(/\s+/);
  const cap = yield* readOperationCap(directory);
  const group = (yield* fs.readFileString(`/proc/${pid}/cgroup`)).trim().split("\n");
  if (
    !members.includes(String(pid)) ||
    cap !== bytes ||
    !group.includes("0::" + directory.slice("/sys/fs/cgroup".length))
  ) {
    return false;
  }
  if (expectedCwd === undefined) return true;
  return (yield* fs.realPath(`/proc/${pid}/cwd`)) === expectedCwd;
});

const drainOperationScope = Effect.fn("AgentScope.drainOperation")(function* (
  directory: string,
  terminate = true,
) {
  const fs = yield* FileSystem.FileSystem;
  const read = (file: string) => fs.readFileString(directory + "/" + file);
  const events = yield* read("cgroup.events");
  if (terminate && parseCgroupCounter(events, "populated") === 1) {
    yield* fs.writeFileString(directory + "/cgroup.kill", "1");
  }
  const readPopulated = read("cgroup.events").pipe(
    Effect.map((content) => parseCgroupCounter(content, "populated")),
  );
  const populated = yield* terminate
    ? readPopulated.pipe(
        Effect.repeat({
          times: 10,
          schedule: Schedule.spaced("50 millis"),
          while: (value) => value === 1,
        }),
      )
    : readPopulated;
  const empty = populated === 0;
  const oom = parseCgroupCounter(
    yield* read("memory.events").pipe(Effect.orElseSucceed(() => "")),
    "oom_kill",
  );
  // rmdir atomically excludes a late attach after the empty observation.
  if (empty) {
    yield* Effect.tryPromise({
      try: () => NodeFSP.rmdir(directory),
      catch: (cause) =>
        PlatformError.systemError({
          _tag: "Unknown",
          module: "FileSystem",
          method: "rmdir",
          pathOrDescriptor: directory,
          cause,
        }),
    });
  }
  return { empty, oomKilled: oom === undefined ? null : oom > 0 };
});

export const linuxOperationScope = {
  kind: "linux" as const,
  lockPhysicalDomain,
  operationScopeDirectory,
  prepareWorkloadDomain,
  createOperationScope,
  scanOperationScopes,
  verifyOperationMember,
  drainOperationScope,
};
