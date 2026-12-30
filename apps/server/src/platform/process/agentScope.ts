// @effect-diagnostics nodeBuiltinImport:off -- unit names, RAM size, and flock inheritance use host Node APIs.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

import {
  AgentScope,
  agentScopeCommand,
  type AgentScopeShape,
  type AgentSystemdScope,
} from "@exodus/shared/AgentScope";
import * as HostProcess from "@exodus/shared/HostProcess";
import { resolveCommandPath } from "@exodus/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config/ServerConfig.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as ProviderProcesses from "./providerProcesses.ts";

const AGENT_SLICE = "app-exodus-agents.slice";
// Owns every agent slice and competes with the server's unit or scope under app.slice.
const AGENTS_PARENT_SLICE = "app-exodus.slice";

export function agentWorkloadDomain(uid: number) {
  return `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/${AGENTS_PARENT_SLICE}/${AGENT_SLICE}/exodus-workloads`;
}

export const workloadControlGroup = agentWorkloadDomain(NodeOS.userInfo().uid);
// Low weights yield CPU and disk to the server under contention, where the user manager
// has those controllers: current systemd delegates cpu, rarely io. TasksMax keeps agents
// below logind's 33% per-user task limit, leaving forks for the server.
const AGENTS_PARENT_PROPERTIES = ["CPUWeight=10", "IOWeight=10", "TasksMax=25%"];

export function ownedAgentSlice(stateDir: string): string {
  const hash = NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 12);
  return `app-exodus-agents-${hash}.slice`;
}

const GiB = 1024 ** 3;

/**
 * Agents leave about 6 GB free before throttling and 4 GB before an OOM kill (at
 * least half and three quarters of RAM go to agents) so the server and sshd keep
 * working. Without swap, MemoryHigh stalls every agent and never reaches the kill.
 */
function agentSliceMemoryLimits(totalBytes: number, hasSwap: boolean) {
  return {
    high: hasSwap ? Math.max(totalBytes - 6 * GiB, Math.floor(totalBytes / 2)) : "infinity",
    max: Math.max(totalBytes - 4 * GiB, Math.floor(totalBytes * 0.75)),
  };
}

export interface ScopeState {
  readonly loadState: string;
  readonly activeState: string;
  readonly result: string;
  readonly oomKills: number | undefined;
  readonly populated: boolean | undefined;
}

/** Pipes can close before systemd records oom-kill; stopping, empty or OOM-counted scopes remain pending. */
export function classifyScope(state: ScopeState): "oom-killed" | "gone" | "running" | "stopping" {
  if (state.result === "oom-kill") return "oom-killed";
  if (
    state.loadState !== "loaded" ||
    state.activeState === "inactive" ||
    state.activeState === "failed"
  ) {
    return "gone";
  }
  if (
    state.activeState === "deactivating" ||
    (state.oomKills ?? 0) > 0 ||
    state.populated === false
  ) {
    return "stopping";
  }
  return "running";
}

function parseKeyValues(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const index = line.indexOf("=");
    if (index > 0) values.set(line.slice(0, index), line.slice(index + 1).trim());
  }
  return values;
}

function parseCgroupCounter(text: string, key: string): number | undefined {
  const match = new RegExp(`^${key} (\\d+)$`, "m").exec(text);
  return match === null ? undefined : Number(match[1]);
}

// systemd's default 90 s stop timeout would outlast our leftover-agent wait.
// Delegation lets rootless containers (Podman, kind) manage their own cgroups.
const SCOPE_OPTIONS = ["--property=TimeoutStopSec=10s", "--property=Delegate=yes"];
const STOPPING_POLL_INTERVAL = "100 millis";
const STOPPING_POLL_ATTEMPTS = 20;
const CLEAR_FAILED_INTERVAL = "1 second";
const CLEAR_FAILED_ATTEMPTS = 120;
const MAX_TRACKED_THREADS = 500;

export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux") return AgentScope.defaultValue();

  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const { hasOtherLiveOwner } = yield* ProviderProcesses.ProviderProcesses;
  const ownedSlice = ownedAgentSlice(stateDir);
  const layerScope = yield* Effect.scope;

  const resolve = (command: string, env: NodeJS.ProcessEnv) =>
    resolveCommandPath(command, { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );

  const run = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: "5 seconds" }).pipe(Effect.option);

  const readCgroupFile = (controlGroup: string, file: string) =>
    fileSystem
      .readFileString(path.join("/sys/fs/cgroup", controlGroup, file))
      .pipe(Effect.orElseSucceed(() => ""));

  // Old agents keep their scopes when the server is killed, and the restarted
  // server resumes their sessions. Stop them first, so two copies of one
  // session never work in the same worktree.
  const stopLeftoverAgents = Effect.fn("agentScope.stopLeftoverAgents")(function* (
    systemctl: string,
  ) {
    if (hasOtherLiveOwner) return;
    const shown = yield* run(systemctl, [
      "--user",
      "show",
      ownedSlice,
      "--property=ActiveState,ControlGroup",
    ]);
    if (shown._tag === "None") return;
    const values = parseKeyValues(shown.value.stdout);
    if (values.get("ActiveState") !== "active") return;
    const controlGroup = values.get("ControlGroup") ?? "";
    const events = controlGroup ? yield* readCgroupFile(controlGroup, "cgroup.events") : "";
    if (parseCgroupCounter(events, "populated") === 0) return;
    yield* Effect.logWarning("Stopping agents left by a previous server", { slice: ownedSlice });
    const stopped = yield* runner
      .run({ command: systemctl, args: ["--user", "stop", ownedSlice], timeout: "30 seconds" })
      .pipe(Effect.option);
    if (stopped._tag === "None" || stopped.value.code !== 0) {
      yield* Effect.logWarning("Could not stop agents left by a previous server", {
        slice: ownedSlice,
        stderr: stopped._tag === "Some" ? stopped.value.stderr.trim() : undefined,
      });
    }
  });

  const systemd = yield* Effect.cached(
    Effect.gen(function* () {
      const runtimeDir = hostEnvironment.XDG_RUNTIME_DIR;
      if (runtimeDir === undefined || runtimeDir.length === 0) return undefined;
      const systemdRun = yield* resolve("systemd-run", hostEnvironment);
      const systemctl = yield* resolve("systemctl", hostEnvironment);
      if (systemdRun === null || systemctl === null) return undefined;
      yield* stopLeftoverAgents(systemctl);
      const probe = (options: ReadonlyArray<string>) =>
        run(systemdRun, [
          "--user",
          "--scope",
          "--quiet",
          "--collect",
          `--slice=${AGENT_SLICE}`,
          ...options,
          "--",
          "true",
        ]).pipe(Effect.map((result) => result._tag === "Some" && result.value.code === 0));
      // Scopes take OOMPolicy from systemd 253; older managers still get scopes.
      const supportsOomPolicy = yield* probe([...SCOPE_OPTIONS, "--property=OOMPolicy=stop"]);
      if (!supportsOomPolicy && !(yield* probe(SCOPE_OPTIONS))) {
        yield* Effect.logInfo("Agent scopes are off: no systemd user manager");
        return undefined;
      }
      const setProperties = Effect.fn("agentScope.setProperties")(function* (
        slice: string,
        properties: ReadonlyArray<string>,
      ) {
        const result = yield* run(systemctl, [
          "--user",
          "set-property",
          "--runtime",
          slice,
          ...properties,
        ]);
        if (result._tag === "Some" && result.value.code === 0) return true;
        yield* Effect.logWarning("Could not set resource limits on an agents slice", {
          slice,
          properties,
          stderr: result._tag === "Some" ? result.value.stderr.trim() : undefined,
        });
        return false;
      });
      // VMs and containers can resize RAM live, so each launch re-checks the total
      // the limits came from. A failed update is retried by the next launch.
      // An unreadable meminfo keeps the throttle, as before swap was checked.
      const readHasSwap = fileSystem.readFileString("/proc/meminfo").pipe(
        Effect.map((text) => /^SwapTotal:\s*0 kB$/m.exec(text) === null),
        Effect.orElseSucceed(() => true),
      );
      let appliedTotal: number | undefined;
      let appliedHasSwap: boolean | undefined;
      const memoryLimitsLock = yield* Semaphore.make(1);
      const applyMemoryLimits = memoryLimitsLock.withPermits(1)(
        Effect.gen(function* () {
          const total = NodeOS.totalmem();
          const hasSwap = yield* readHasSwap;
          if (total === appliedTotal && hasSwap === appliedHasSwap) return;
          const limits = agentSliceMemoryLimits(total, hasSwap);
          const applied = yield* setProperties(AGENT_SLICE, [
            `MemoryHigh=${limits.high}`,
            `MemoryMax=${limits.max}`,
          ]);
          if (!applied) return;
          if (appliedTotal !== undefined) {
            yield* Effect.logInfo("Agent memory limits follow a memory change", {
              slice: AGENT_SLICE,
              previousTotal: appliedTotal,
              total,
              ...limits,
            });
          }
          appliedTotal = total;
          appliedHasSwap = hasSwap;
        }),
      );
      yield* applyMemoryLimits;
      yield* setProperties(AGENTS_PARENT_SLICE, AGENTS_PARENT_PROPERTIES);
      yield* Effect.logInfo("Agent scopes are on", {
        slice: AGENT_SLICE,
        ...agentSliceMemoryLimits(NodeOS.totalmem(), yield* readHasSwap),
        oomPolicy: supportsOomPolicy,
      });
      return {
        systemdRun,
        systemctl,
        runtimeDir,
        supportsOomPolicy,
        applyMemoryLimits,
      };
    }),
  );

  // Layer acquisition is the startup barrier: recovery must not terminalize or
  // continue old runs while a previous server's providers can still execute.
  yield* systemd;

  const scopeByThread = new Map<string, { unit: string; oomKilled: boolean }>();

  const readScope = Effect.fn("agentScope.readScope")(function* (systemctl: string, unit: string) {
    const shown = yield* run(systemctl, [
      "--user",
      "show",
      unit,
      "--property=LoadState,ActiveState,Result,ControlGroup",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return undefined;
    const values = parseKeyValues(shown.value.stdout);
    const controlGroup = values.get("ControlGroup") ?? "";
    const memoryEvents = controlGroup ? yield* readCgroupFile(controlGroup, "memory.events") : "";
    const cgroupEvents = controlGroup ? yield* readCgroupFile(controlGroup, "cgroup.events") : "";
    const populated = parseCgroupCounter(cgroupEvents, "populated");
    return {
      loadState: values.get("LoadState") ?? "",
      activeState: values.get("ActiveState") ?? "",
      result: values.get("Result") ?? "",
      oomKills: parseCgroupCounter(memoryEvents, "oom_kill"),
      populated: populated === undefined ? undefined : populated === 1,
    } satisfies ScopeState;
  });

  const clearFailed = Effect.fn("agentScope.clearFailed")(function* (
    systemctl: string,
    unit: string,
  ) {
    const state = yield* readScope(systemctl, unit).pipe(
      Effect.repeat({
        times: CLEAR_FAILED_ATTEMPTS - 1,
        schedule: Schedule.spaced(CLEAR_FAILED_INTERVAL),
        while: (current) => current?.activeState === "deactivating",
      }),
    );
    if (state?.activeState === "failed") {
      yield* run(systemctl, ["--user", "reset-failed", unit]);
    }
  });

  const forget = (systemctl: string, unit: string) =>
    clearFailed(systemctl, unit).pipe(Effect.forkIn(layerScope), Effect.asVoid);

  const evictOldest = Effect.fn("agentScope.evictOldest")(function* (systemctl: string) {
    const oldest = scopeByThread.entries().next();
    if (oldest.done === true) return;
    const [threadId, tracked] = oldest.value;
    const state = yield* readScope(systemctl, tracked.unit);
    if (scopeByThread.get(threadId) !== tracked) return;
    scopeByThread.delete(threadId);
    const status = state === undefined ? "running" : classifyScope(state);
    if (status === "running" || status === "stopping") {
      scopeByThread.set(threadId, tracked);
      return;
    }
    yield* forget(systemctl, tracked.unit);
  });

  const track = Effect.fn("agentScope.track")(function* (
    systemctl: string,
    threadId: string,
    unit: string | undefined,
  ) {
    const previous = scopeByThread.get(threadId);
    scopeByThread.delete(threadId);
    if (unit !== undefined) scopeByThread.set(threadId, { unit, oomKilled: false });
    if (previous !== undefined) yield* forget(systemctl, previous.unit);
    if (scopeByThread.size > MAX_TRACKED_THREADS) yield* evictOldest(systemctl);
  });

  const oomKilled: AgentScopeShape["oomKilled"] = Effect.fn("agentScope.oomKilled")(
    function* (threadId) {
      const tracked = scopeByThread.get(threadId);
      if (tracked === undefined) return false;
      if (tracked.oomKilled) return true;
      const scope = yield* systemd;
      if (scope === undefined) return false;
      const status = yield* readScope(scope.systemctl, tracked.unit).pipe(
        Effect.map((state) => (state === undefined ? undefined : classifyScope(state))),
        Effect.repeat({
          times: STOPPING_POLL_ATTEMPTS - 1,
          schedule: Schedule.spaced(STOPPING_POLL_INTERVAL),
          while: (current) => current === "stopping",
        }),
      );
      if (status === undefined || status === "running" || status === "stopping") return false;
      yield* forget(scope.systemctl, tracked.unit);
      if (status === "gone") return false;
      yield* Effect.logWarning("Agent scope was killed: out of memory", {
        threadId,
        unit: tracked.unit,
      });
      tracked.oomKilled = true;
      return true;
    },
  );

  const stop = Effect.fn("AgentScope.stop")(function* (unit: string) {
    if (!unit.startsWith("exodus-") || !unit.endsWith(".scope")) return;
    const scope = yield* systemd;
    if (scope === undefined) return;
    const state = yield* readScope(scope.systemctl, unit);
    if (
      state === undefined ||
      state.loadState !== "loaded" ||
      state.activeState !== "active" ||
      state.result === "oom-kill" ||
      state.populated === false
    )
      return;
    // The kernel counts OOM kills before signaling the victim. Let OOMPolicy
    // record the result before a manual stop can overwrite it; an unreadable
    // counter cannot rule out that race. Older managers need us to stop it.
    if (scope.supportsOomPolicy && (state.oomKills === undefined || state.oomKills > 0)) return;
    const stopped = yield* run(scope.systemctl, ["--user", "stop", "--no-block", unit]);
    if (stopped._tag === "None" || stopped.value.code !== 0) {
      yield* Effect.logWarning("Could not stop an exited agent's scope", {
        unit,
        exitCode: stopped._tag === "Some" ? stopped.value.code : undefined,
      });
    }
  });

  const clear: AgentScopeShape["clear"] = Effect.fn("agentScope.clear")(function* (threadId) {
    if (!scopeByThread.has(threadId)) return;
    const scope = yield* systemd;
    if (scope !== undefined) yield* track(scope.systemctl, threadId, undefined);
  });

  return {
    wrap: Effect.fn("AgentScope.wrap")(function* ({
      command,
      args,
      name,
      threadId,
      env,
      survivesRestart,
      shared,
    }) {
      const resolved = yield* resolve(command, env ?? hostEnvironment);
      if (resolved === null) return { command, args };
      const scope = yield* systemd;
      if (scope === undefined) return agentScopeCommand({ command: resolved, args });
      yield* scope.applyMemoryLimits;
      const unit = `exodus-${name}-${NodeCrypto.randomUUID().slice(0, 8)}.scope`;
      // A continuing shared scope cannot attribute a tool's OOM to one thread.
      // Clear the launch thread's previous scope instead.
      const continuing = shared === true && scope.supportsOomPolicy;
      const owned = threadId !== undefined && !continuing;
      if (threadId !== undefined) yield* track(scope.systemctl, threadId, owned ? unit : undefined);
      const systemdScope: AgentSystemdScope = {
        systemdRun: scope.systemdRun,
        runtimeDir: scope.runtimeDir,
        slice: survivesRestart === true ? AGENT_SLICE : ownedSlice,
        unit,
        // Without an owning thread nothing reads the result, so let systemd
        // unload the unit even when it fails.
        options: [
          ...SCOPE_OPTIONS,
          ...(scope.supportsOomPolicy
            ? [`--property=OOMPolicy=${continuing ? "continue" : "stop"}`]
            : []),
          ...(owned ? [] : ["--collect"]),
        ],
      };
      return { ...agentScopeCommand({ command: resolved, args, scope: systemdScope }), unit };
    }),
    oomKilled,
    stop,
    clear,
  } satisfies AgentScopeShape;
});

export const layer = Layer.effect(AgentScope, make).pipe(
  Layer.provide(ProcessRunner.layer),
  Layer.provideMerge(ProviderProcesses.layer),
);

export interface DomainLock {
  close(): Promise<void>;
}

// All servers lock the same cgroup2 root inode, independent of stateDir. flock(1) takes the
// lock on the inherited FD. The parent's open file description keeps it through helper exit.
export async function lockPhysicalDomain(): Promise<DomainLock | null> {
  const mounts = await NodeFSP.readFile("/proc/self/mountinfo", "utf8");
  if (
    !mounts
      .split("\n")
      .some(
        (line) =>
          line.split(" ")[3] === "/" &&
          line.split(" ")[4] === "/sys/fs/cgroup" &&
          line.includes(" - cgroup2 "),
      )
  )
    return null;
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

export function operationScopeDirectory(
  id: string = NodeCrypto.randomUUID(),
  domain = workloadControlGroup,
): string {
  return `${domain}/operation-${id}`;
}

export const prepareWorkloadDomain = Effect.fn("AgentScope.prepareWorkloadDomain")(function* (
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

export const createOperationScope = Effect.fn("AgentScope.createOperationScope")(function* (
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

interface DiscoveredOperationScope {
  readonly directory: string;
  readonly capBytes: number | null;
}

export const scanOperationScopes = Effect.fn("AgentScope.scanOperationScopes")(function* () {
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

export const verifyOperationMember = Effect.fn("AgentScope.verifyOperationMember")(function* (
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

export const drainOperationScope = Effect.fn("AgentScope.drainOperation")(function* (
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
