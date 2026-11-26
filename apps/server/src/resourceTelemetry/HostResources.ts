import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import type { HostResourcesSnapshot } from "@exodus/contracts";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export function agentWorkloadDomain(uid: number) {
  return `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/app-exodus.slice/app-exodus-agents.slice/exodus-workloads`;
}

export const workloadControlGroup = agentWorkloadDomain(NodeOS.userInfo().uid);

export interface MemoryDomain {
  readonly path: string;
  readonly limitBytes: number | "max" | null;
  readonly headroomBytes: number | "max" | null;
}

export interface ResourceSample extends HostResourcesSnapshot {
  readonly epoch: string;
  readonly revision: number;
  readonly freshness: "fresh" | "stale";
  readonly guestHeadroomBytes: number | null;
  readonly guestTotalBytes: number | null;
  readonly memoryDomains: ReadonlyArray<MemoryDomain>;
  readonly cpuAllowance: number | null;
  readonly swapFreeBytes: number | null;
  readonly memoryPressureAvg10: number | null;
  readonly oomKills: number | null;
  readonly provenance: Readonly<Record<string, string>>;
}

export class HostResources extends Context.Service<
  HostResources,
  {
    readonly read: Effect.Effect<HostResourcesSnapshot>;
    readonly perception?: {
      readonly epoch: string;
      readonly refresh: Effect.Effect<ResourceSample>;
      readonly latest: Effect.Effect<ResourceSample>;
      readonly history: Effect.Effect<ReadonlyArray<ResourceSample>>;
      readonly setHeavyActivity: (active: boolean) => Effect.Effect<void>;
    };
  }
>()("@exodus/server/resourceTelemetry/HostResources") {}

// Linux CPU list syntax, as in Cpus_allowed_list: "0-3,8,10-11".
function parseCpuList(list: string): ReadonlySet<number> | null {
  const cpus = new Set<number>();
  for (const range of list.split(",")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(range.trim());
    if (!match) return null;
    for (let cpu = Number(match[1]); cpu <= Number(match[2] ?? match[1]); cpu++) cpus.add(cpu);
  }
  return cpus;
}

// os.cpus() compacts online CPUs, so its indices are not CPU ids; /proc/stat lines are keyed.
function pinnedCpu(stat: string, allowed: ReadonlySet<number>) {
  const cpu = { idle: 0, total: 0, count: 0 };
  for (const [, id, fields] of stat.matchAll(/^cpu(\d+) (.+)$/gm)) {
    if (!allowed.has(Number(id))) continue;
    const counters = (fields ?? "").trim().split(/\s+/).map(Number);
    const at = (index: number) => counters[index] ?? 0;
    // user nice system idle iowait irq softirq steal
    const idle = at(3) + at(4);
    cpu.idle += idle;
    cpu.total += idle + at(0) + at(1) + at(2) + at(5) + at(6) + at(7);
    cpu.count++;
  }
  return cpu.count > 0 ? cpu : null;
}

function readCpu() {
  const cpus = NodeOS.cpus();
  const cpu = cpus.reduce(
    (sum, { times }) => ({
      idle: sum.idle + times.idle,
      total: sum.total + times.user + times.nice + times.sys + times.idle + times.irq,
    }),
    { idle: 0, total: 0 },
  );
  return { ...cpu, count: cpus.length };
}

function darwinAvailableMemory(output: string): number | null {
  const pageSize = /page size of (\d+) bytes/.exec(output)?.[1];
  const free = /^Pages free:\s+(\d+)\./m.exec(output)?.[1];
  const inactive = /^Pages inactive:\s+(\d+)\./m.exec(output)?.[1];
  const speculative = /^Pages speculative:\s+(\d+)\./m.exec(output)?.[1];
  if (!pageSize || !free || !inactive || !speculative) return null;
  // vm_stat excludes speculative from free; add it once, without overlapping purgeable pages.
  const available = (Number(free) + Number(inactive) + Number(speculative)) * Number(pageSize);
  return Number.isSafeInteger(available) && Number(pageSize) > 0 ? available : null;
}

function cgroupNumber(text: string, pattern: RegExp): number | null {
  const value = pattern.exec(text)?.[1];
  return value === undefined ? null : Number(value);
}

const make = Effect.fn("makeHostResources")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const readFile = (path: string) => fs.readFileString(path).pipe(Effect.orElseSucceed(() => ""));

  const epoch = NodeCrypto.randomUUID();
  let revision = 0;
  let heavyActivity = false;
  const memoryDomains = Effect.fn("HostResources.memoryDomains")(function* (target: string) {
    const domains: MemoryDomain[] = [];
    for (let dir = target; dir.startsWith("/sys/fs/cgroup/"); dir = NodePath.dirname(dir)) {
      const max = (yield* readFile(dir + "/memory.max")).trim();
      const limit = max === "max" ? "max" : cgroupNumber(max, /^(\d+)$/);
      const current = cgroupNumber(yield* readFile(dir + "/memory.current"), /^(\d+)$/m);
      domains.push({
        path: dir,
        limitBytes: limit,
        headroomBytes:
          limit === "max"
            ? "max"
            : limit === null || current === null
              ? null
              : Math.max(0, limit - current),
      });
    }
    return domains;
  });

  const sample = Effect.fn("HostResources.sample")(function* () {
    // cgroup v2 only; limits of the server's own cgroup, which is `/` inside a container.
    const cgroupPath =
      platform === "linux"
        ? /^0::(\/.*)$/m.exec(yield* readFile("/proc/self/cgroup"))?.[1]
        : undefined;
    const cgroup =
      cgroupPath === undefined ? null : `/sys/fs/cgroup${cgroupPath.replace(/\/$/, "")}`;
    const cpuMax = cgroup
      ? /^(\d+) (\d+)$/.exec((yield* readFile(`${cgroup}/cpu.max`)).trim())
      : null;
    const readCpuUsage = () =>
      cpuMax
        ? Effect.map(readFile(`${cgroup}/cpu.stat`), (stat) =>
            cgroupNumber(stat, /^usage_usec (\d+)$/m),
          )
        : Effect.succeed(null);
    // Affinity (cpuset) pins the server to some CPUs; idle CPUs outside it are of no use.
    const allowedCpus =
      platform === "linux"
        ? parseCpuList(
            /^Cpus_allowed_list:\s*(\S+)$/m.exec(yield* readFile("/proc/self/status"))?.[1] ?? "",
          )
        : null;

    const sampleCpu = () =>
      allowedCpus
        ? Effect.map(readFile("/proc/stat"), (stat) => pinnedCpu(stat, allowedCpus) ?? readCpu())
        : Effect.sync(readCpu);

    const previousCpu = yield* sampleCpu();
    const previousUsage = yield* readCpuUsage();
    const startedAt = yield* Clock.currentTimeMillis;
    yield* Effect.sleep("200 millis");
    const cpu = yield* sampleCpu();
    const usage = yield* readCpuUsage();
    const elapsedMicros = ((yield* Clock.currentTimeMillis) - startedAt) * 1000;
    const totalDelta = cpu.total - previousCpu.total;
    const idleDelta = cpu.idle - previousCpu.idle;
    let cpuCount = cpu.count;
    const hostUtilization =
      previousCpu.count === cpu.count && totalDelta > 0 && idleDelta >= 0
        ? Math.min(1, Math.max(0, 1 - idleDelta / totalDelta))
        : null;
    let cpuUtilization = hostUtilization;
    if (cpuMax) {
      const capacity = Math.min(Number(cpuMax[1]) / Number(cpuMax[2]), cpu.count);
      cpuCount = Math.max(1, Math.floor(capacity));
      const cgroupIdle =
        previousUsage !== null && usage !== null && elapsedMicros > 0
          ? capacity - (usage - previousUsage) / elapsedMicros
          : null;
      // Agents can run in sibling cgroups (agentScope.ts), so a busy host still counts.
      const hostIdle = hostUtilization === null ? null : cpu.count * (1 - hostUtilization);
      const idle =
        cgroupIdle === null || hostIdle === null
          ? (cgroupIdle ?? hostIdle)
          : Math.min(cgroupIdle, hostIdle);
      cpuUtilization = idle === null ? null : Math.min(1, Math.max(0, 1 - idle / capacity));
    }

    let guestHeadroomBytes: number | null = null;
    let guestTotalBytes: number | null = null;
    let swapFreeBytes: number | null = null;
    let memoryPressureAvg10: number | null = null;
    let oomKills: number | null = null;
    let cpuAllowance: number | null = null;
    let domains: MemoryDomain[] = [];
    let totalMemoryBytes = NodeOS.totalmem();
    // On Windows libuv returns GlobalMemoryStatusEx.ullAvailPhys, including standby memory.
    let availableMemoryBytes = NodeOS.freemem();
    if (platform === "linux") {
      const meminfo = yield* readFile("/proc/meminfo");
      const available = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo)?.[1];
      const total = cgroupNumber(meminfo, /^MemTotal:\s+(\d+) kB$/m);
      guestTotalBytes = total === null ? null : total * 1024;
      const swap = cgroupNumber(meminfo, /^SwapFree:\s+(\d+) kB$/m);
      swapFreeBytes = swap === null ? null : swap * 1024;
      if (available) availableMemoryBytes = guestHeadroomBytes = Number(available) * 1024;
      domains = yield* memoryDomains(workloadControlGroup);
      const pressure = yield* readFile(workloadControlGroup + "/memory.pressure");
      memoryPressureAvg10 = cgroupNumber(pressure, /^some avg10=(\d+(?:\.\d+)?)/m);
      oomKills = cgroupNumber(
        yield* readFile(workloadControlGroup + "/memory.events"),
        /^oom_kill (\d+)$/m,
      );
      cpuAllowance =
        parseCpuList((yield* readFile(workloadControlGroup + "/cpuset.cpus.effective")).trim())
          ?.size ?? null;
      for (const domain of domains) {
        const quota = /^(max|\d+) (\d+)$/.exec((yield* readFile(domain.path + "/cpu.max")).trim());
        if (quota === null || Number(quota[2]) <= 0) {
          cpuAllowance = null;
          break;
        }
        if (quota[1] !== "max" && cpuAllowance !== null)
          cpuAllowance = Math.min(cpuAllowance, Number(quota[1]) / Number(quota[2]));
      }
    } else if (platform === "darwin") {
      const output = yield* spawner
        .string(ChildProcess.make("/usr/bin/vm_stat", [], { stdin: "ignore", stderr: "ignore" }))
        .pipe(
          Effect.timeout("1 second"),
          Effect.orElseSucceed(() => ""),
        );
      availableMemoryBytes = darwinAvailableMemory(output) ?? availableMemoryBytes;
    }
    const memoryMax = cgroup
      ? cgroupNumber(yield* readFile(`${cgroup}/memory.max`), /^(\d+)$/m)
      : null;
    const memoryCurrent =
      memoryMax === null
        ? null
        : cgroupNumber(yield* readFile(`${cgroup}/memory.current`), /^(\d+)$/m);
    // Without usage, a capped total would read as a near-empty cgroup; keep host values instead.
    if (memoryMax !== null && memoryCurrent !== null) {
      totalMemoryBytes = Math.min(totalMemoryBytes, memoryMax);
      // inactive_file is page cache the kernel reclaims before hitting memory.max.
      const stat = yield* readFile(`${cgroup}/memory.stat`);
      const reclaimable = cgroupNumber(stat, /^inactive_file (\d+)$/m) ?? 0;
      availableMemoryBytes = Math.min(
        availableMemoryBytes,
        memoryMax - (memoryCurrent - reclaimable),
      );
    }
    return {
      epoch,
      revision: ++revision,
      freshness: "fresh" as const,
      guestHeadroomBytes,
      guestTotalBytes,
      memoryDomains: domains,
      swapFreeBytes,
      cpuAllowance,
      oomKills,
      memoryPressureAvg10,
      provenance: {
        guestHeadroomBytes: guestHeadroomBytes === null ? "unknown" : "/proc/meminfo:MemAvailable",
        guestTotalBytes: guestTotalBytes === null ? "unknown" : "/proc/meminfo:MemTotal",
        memoryDomains: domains.length ? "cgroup2:memory.max,memory.current" : "unknown",
        swapFreeBytes: swapFreeBytes === null ? "unknown" : "/proc/meminfo:SwapFree",
        cpuAllowance: cpuAllowance === null ? "unknown" : "cgroup2:cpuset.cpus.effective,cpu.max",
        memoryPressureAvg10: memoryPressureAvg10 === null ? "unknown" : "cgroup2:memory.pressure",
        oomKills: oomKills === null ? "unknown" : "cgroup2:memory.events",
        disk: "unknown",
        gpu: "unknown",
        windowsHost: "unknown",
      },
      sampledAt: DateTime.toEpochMillis(yield* DateTime.now),
      cpuUtilization,
      cpuCount,
      availableMemoryBytes: Math.min(totalMemoryBytes, Math.max(0, availableMemoryBytes)),
      totalMemoryBytes,
    };
  });

  const history: ResourceSample[] = [];
  const first = yield* Deferred.make<ResourceSample>();
  const sampling = yield* Semaphore.make(1);
  const refresh = sampling.withPermit(
    Effect.gen(function* () {
      const value = yield* sample();
      history.push(value);
      if (history.length > 120) history.shift();
      yield* Deferred.succeed(first, value);
      return value;
    }),
  );
  yield* Effect.gen(function* () {
    while (true) {
      yield* refresh;
      for (let tick = 0; tick < 5; tick++) {
        yield* Effect.sleep(heavyActivity ? "800 millis" : "960 millis");
        if (heavyActivity) break;
      }
    }
  }).pipe(Effect.forkScoped);
  const latest = Effect.gen(function* () {
    const value = history.at(-1) ?? (yield* Deferred.await(first));
    const age = (yield* Clock.currentTimeMillis) - value.sampledAt;
    return age >= 0 && age <= 6000 ? value : { ...value, freshness: "stale" as const };
  });
  return HostResources.of({
    read: latest,
    perception: {
      epoch,
      refresh,
      latest,
      history: Effect.sync(() => history.slice()),
      setHeavyActivity: (active) =>
        Effect.sync(() => {
          heavyActivity = active;
        }),
    },
  });
});

export const layer = Layer.effect(HostResources, make());
