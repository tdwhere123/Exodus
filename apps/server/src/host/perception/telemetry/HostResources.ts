import * as Path from "effect/Path";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
// statfs has no Effect FileSystem equivalent. A failed sample stays unknown.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import type {
  HostResourceProvenance,
  HostResourcesSnapshot,
  ResourceMeasurementScope,
  ResourceMetricProvenance,
} from "@exodus/contracts/host";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../../platform/config/ServerConfig.ts";

export const HOST_RESOURCE_MAX_STALENESS_MS = 6_000 as const;

export function agentWorkloadDomain(uid: number) {
  return `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/app-exodus.slice/app-exodus-agents.slice/exodus-workloads`;
}

export const workloadControlGroup = agentWorkloadDomain(NodeOS.userInfo().uid);

export interface MemoryDomain {
  readonly path: string;
  readonly limitBytes: number | "max" | null;
  readonly headroomBytes: number | "max" | null;
}

export interface ResourceSample {
  readonly epoch: string;
  readonly revision: number;
  readonly sampledAt: number;
  readonly freshness: "fresh" | "stale";
  readonly cpuUtilization: number | null;
  readonly cpuCount: number;
  readonly availableMemoryBytes: number;
  readonly totalMemoryBytes: number;
  readonly guestHeadroomBytes: number | null;
  readonly guestTotalBytes: number | null;
  readonly memoryDomains: ReadonlyArray<MemoryDomain>;
  readonly cpuAllowance: number | null;
  readonly swapFreeBytes: number | null;
  readonly memoryPressureAvg10: number | null;
  readonly oomKills: number | null;
  readonly provenance: Readonly<Record<string, string>>;
  readonly diskAvailableBytes?: number | null;
  readonly gpuAvailableBytes?: number | null;
}

export function readDiskCapacity(
  stats: { readonly bavail: number | bigint; readonly bsize: number | bigint } | null,
): { readonly availableBytes: number | null; readonly provenance: "statfs" | "unknown" } {
  if (stats === null) return { availableBytes: null, provenance: "unknown" };
  const bavail = typeof stats.bavail === "bigint" ? stats.bavail : BigInt(Math.trunc(stats.bavail));
  const bsize = typeof stats.bsize === "bigint" ? stats.bsize : BigInt(Math.trunc(stats.bsize));
  if (bsize <= 0n || bavail < 0n) return { availableBytes: null, provenance: "unknown" };
  const bytes = bavail * bsize;
  if (bytes > BigInt(Number.MAX_SAFE_INTEGER))
    return { availableBytes: null, provenance: "unknown" };
  return { availableBytes: Number(bytes), provenance: "statfs" };
}

export function readGpuCapacity(output: string | null): {
  readonly availableBytes: number | null;
  readonly provenance: "nvidia_smi" | "unknown";
} {
  if (output === null || output.trim() === "")
    return { availableBytes: null, provenance: "unknown" };
  let free = 0;
  let count = 0;
  for (const line of output.trim().split(/\r?\n/)) {
    const [freeText, totalText] = line.split(",").map((part) => part.trim());
    const freeMib = Number(freeText);
    const totalMib = Number(totalText);
    if (!Number.isFinite(freeMib) || !Number.isFinite(totalMib) || freeMib < 0 || totalMib <= 0)
      continue;
    const freeBytes = Math.floor(freeMib * 1024 * 1024);
    const totalBytes = Math.floor(totalMib * 1024 * 1024);
    if (!Number.isSafeInteger(freeBytes) || !Number.isSafeInteger(totalBytes)) continue;
    free += freeBytes;
    count += 1;
  }
  if (count === 0 || !Number.isSafeInteger(free))
    return { availableBytes: null, provenance: "unknown" };
  return { availableBytes: free, provenance: "nvidia_smi" };
}

interface HostSampleMetadata {
  readonly measurementScope: ResourceMeasurementScope;
  readonly provenance: HostResourceProvenance;
  readonly limitingHeadroomBytes: number | null;
  readonly cpuQuotaPercent: number | null;
}

const sampleMetadata = new WeakMap<ResourceSample, HostSampleMetadata>();

export function toHostResourcesSnapshot(
  sample: ResourceSample,
  metadata?: HostSampleMetadata,
): HostResourcesSnapshot {
  const attached = metadata ?? sampleMetadata.get(sample);
  const finiteDomainHeadrooms = sample.memoryDomains.flatMap((domain) =>
    typeof domain.headroomBytes === "number" ? [Math.max(0, Math.floor(domain.headroomBytes))] : [],
  );
  const candidateHeadrooms = [
    ...(sample.guestHeadroomBytes === null
      ? []
      : [Math.max(0, Math.floor(sample.guestHeadroomBytes))]),
    Math.max(0, Math.floor(sample.availableMemoryBytes)),
    ...finiteDomainHeadrooms,
  ];
  const limitingHeadroomBytes =
    attached !== undefined
      ? attached.limitingHeadroomBytes
      : candidateHeadrooms.length > 0
        ? Math.min(...candidateHeadrooms)
        : null;
  const hasCgroupDomains = sample.memoryDomains.some((domain) => domain.limitBytes !== null);
  const hasFiniteCgroupDomain = sample.memoryDomains.some(
    (domain) => typeof domain.limitBytes === "number",
  );
  const measurementScope: ResourceMeasurementScope = attached?.measurementScope ?? {
    containment: hasCgroupDomains ? "cgroup_and_host" : "host_only",
    cgroupPath: sample.memoryDomains[0]?.path ?? null,
    memoryDomain: hasFiniteCgroupDomain ? "cgroup_clamped_host" : "host_mem_available",
  };
  const provenance: HostResourceProvenance = attached?.provenance ?? {
    cpuUtilization: sample.cpuUtilization === null ? "unknown" : "os_sysinfo",
    cpuCount: "os_sysinfo",
    availableMemoryBytes: sample.guestHeadroomBytes !== null ? "proc_meminfo" : "os_sysinfo",
    totalMemoryBytes: sample.guestTotalBytes !== null ? "proc_meminfo" : "os_sysinfo",
    cgroupHeadroom: hasCgroupDomains ? "cgroup_v2" : "unknown",
  };
  return {
    epoch: sample.epoch,
    revision: Math.max(0, Math.floor(sample.revision)),
    sampledAt: Math.max(0, Math.floor(sample.sampledAt)),
    freshness: {
      status: sample.freshness,
      maxStalenessMs: HOST_RESOURCE_MAX_STALENESS_MS,
    },
    measurementScope,
    provenance,
    cpuUtilization: sample.cpuUtilization,
    cpuCount: Math.max(0, Math.floor(sample.cpuCount)),
    availableMemoryBytes: Math.max(0, Math.floor(sample.availableMemoryBytes)),
    totalMemoryBytes: Math.max(0, Math.floor(sample.totalMemoryBytes)),
    limitingHeadroomBytes,
    swapFreeBytes:
      sample.swapFreeBytes === null ? null : Math.max(0, Math.floor(sample.swapFreeBytes)),
    cpuQuotaPercent: attached?.cpuQuotaPercent ?? null,
    diskAvailableBytes: sample.diskAvailableBytes ?? null,
    diskProvenance: sample.provenance["disk"] === "statfs" ? "statfs" : "unknown",
    gpuAvailableBytes: sample.gpuAvailableBytes ?? null,
    gpuProvenance: sample.provenance["gpu"] === "nvidia_smi" ? "nvidia_smi" : "unknown",
  };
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
      readonly retainSubscriber?: Effect.Effect<void, never, Scope.Scope>;
      readonly changes?: Stream.Stream<ResourceSample>;
    };
  }
>()("@exodus/server/host/perception/telemetry/HostResources") {}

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
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  let gpuProbe:
    | { readonly at: number; readonly reading: ReturnType<typeof readGpuCapacity> }
    | undefined;
  const readGpuSample = Effect.fn("HostResources.readGpu")(function* () {
    // Absent binary stays unknown and must not spawn. A present binary is sampled at most once a minute.
    const present = yield* fs.exists("/usr/bin/nvidia-smi").pipe(Effect.orElseSucceed(() => false));
    if (!present) return readGpuCapacity(null);
    const now = yield* Clock.currentTimeMillis;
    if (gpuProbe !== undefined && now - gpuProbe.at < 60_000) return gpuProbe.reading;
    const output = yield* spawner
      .string(
        ChildProcess.make(
          "/usr/bin/nvidia-smi",
          ["--query-gpu=memory.free,memory.total", "--format=csv,noheader,nounits"],
          { stdin: "ignore", stderr: "ignore" },
        ),
      )
      .pipe(
        Effect.timeout("1 second"),
        Effect.orElseSucceed(() => ""),
      );
    const reading = readGpuCapacity(output);
    gpuProbe = { at: now, reading };
    return reading;
  });
  const readDiskSample = Effect.fn("HostResources.readDisk")(function* () {
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
    const directory = config?.stateDir ?? process.cwd();
    const stats = yield* Effect.try({
      try: () => NodeFS.statfsSync(directory),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    return readDiskCapacity(stats);
  });

  const readFile = (path: string) => fs.readFileString(path).pipe(Effect.orElseSucceed(() => ""));

  const epoch = uuidV4Unsafe();
  let revision = 0;
  let heavyActivity = false;
  const memoryDomains = Effect.fn("HostResources.memoryDomains")(function* (target: string) {
    const domains: MemoryDomain[] = [];
    for (let dir = target; dir.startsWith("/sys/fs/cgroup/"); dir = path.dirname(dir)) {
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
    let cgroupCpuUsed = false;
    let cpuQuotaPercent: number | null = null;
    if (cpuMax) {
      const period = Number(cpuMax[2]);
      const quotaRatio = period > 0 ? Number(cpuMax[1]) / period : 0;
      const capacity = Math.min(quotaRatio, cpu.count);
      cpuQuotaPercent = period > 0 ? Math.max(0, quotaRatio * 100) : null;
      cpuCount = Math.max(1, Math.floor(capacity));
      const cgroupIdle =
        previousUsage !== null && usage !== null && elapsedMicros > 0
          ? capacity - (usage - previousUsage) / elapsedMicros
          : null;
      // Agents can run in sibling cgroups (agentScope.ts), so a busy host still counts.
      const hostIdle = hostUtilization === null ? null : cpu.count * (1 - hostUtilization);
      cgroupCpuUsed = cgroupIdle !== null && (hostIdle === null || cgroupIdle <= hostIdle);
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
    let meminfoAvailableReadable = false;
    let meminfoTotalReadable = false;
    let totalMemoryBytes = NodeOS.totalmem();
    // On Windows libuv returns GlobalMemoryStatusEx.ullAvailPhys, including standby memory.
    let availableMemoryBytes = NodeOS.freemem();
    if (platform === "linux") {
      const meminfo = yield* readFile("/proc/meminfo");
      const available = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo)?.[1];
      const total = cgroupNumber(meminfo, /^MemTotal:\s+(\d+) kB$/m);
      if (total !== null) meminfoTotalReadable = true;
      guestTotalBytes = total === null ? null : total * 1024;
      const swap = cgroupNumber(meminfo, /^SwapFree:\s+(\d+) kB$/m);
      swapFreeBytes = swap === null ? null : swap * 1024;
      if (available) {
        meminfoAvailableReadable = true;
        availableMemoryBytes = guestHeadroomBytes = Number(available) * 1024;
      }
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
    let cgroupMemoryClamped = false;
    // Without usage, a capped total would read as a near-empty cgroup; keep host values instead.
    if (memoryMax !== null && memoryCurrent !== null) {
      cgroupMemoryClamped = true;
      totalMemoryBytes = Math.min(totalMemoryBytes, memoryMax);
      // inactive_file is page cache the kernel reclaims before hitting memory.max.
      const stat = yield* readFile(`${cgroup}/memory.stat`);
      const reclaimable = cgroupNumber(stat, /^inactive_file (\d+)$/m) ?? 0;
      availableMemoryBytes = Math.min(
        availableMemoryBytes,
        memoryMax - (memoryCurrent - reclaimable),
      );
    }
    const clampedAvailableMemory = Math.min(totalMemoryBytes, Math.max(0, availableMemoryBytes));
    const hasCgroupDomains = domains.some((domain) => domain.limitBytes !== null);
    const hasFiniteDomainClamp = domains.some((domain) => typeof domain.limitBytes === "number");
    const containment: ResourceMeasurementScope["containment"] =
      platform === "linux"
        ? cgroup !== null || hasCgroupDomains
          ? "cgroup_and_host"
          : "host_only"
        : "host_only";
    const memoryDomain: ResourceMeasurementScope["memoryDomain"] =
      cgroupMemoryClamped || hasFiniteDomainClamp
        ? "cgroup_clamped_host"
        : meminfoAvailableReadable || availableMemoryBytes >= 0
          ? "host_mem_available"
          : "unknown";
    const cpuUtilizationProvenance: ResourceMetricProvenance =
      cpuUtilization === null ? "unknown" : cgroupCpuUsed ? "cgroup_v2" : "os_sysinfo";
    const finiteDomainHeadrooms = domains.flatMap((domain) =>
      typeof domain.headroomBytes === "number"
        ? [Math.max(0, Math.floor(domain.headroomBytes))]
        : [],
    );
    const headroomCandidates = [
      ...(guestHeadroomBytes === null ? [] : [Math.max(0, Math.floor(guestHeadroomBytes))]),
      Math.max(0, Math.floor(clampedAvailableMemory)),
      ...finiteDomainHeadrooms,
    ];
    const disk = yield* readDiskSample();
    const gpu = yield* readGpuSample();
    const nextSample: ResourceSample = {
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
        disk: disk.provenance,
        gpu: gpu.provenance,
        windowsHost: "unknown",
      },
      diskAvailableBytes: disk.availableBytes,
      gpuAvailableBytes: gpu.availableBytes,
      sampledAt: DateTime.toEpochMillis(yield* DateTime.now),
      cpuUtilization,
      cpuCount,
      availableMemoryBytes: clampedAvailableMemory,
      totalMemoryBytes,
    };
    sampleMetadata.set(nextSample, {
      measurementScope: {
        containment,
        cgroupPath: cgroup ?? domains[0]?.path ?? null,
        memoryDomain,
      },
      provenance: {
        cpuUtilization: cpuUtilizationProvenance,
        cpuCount: cpuMax ? "cgroup_v2" : "os_sysinfo",
        availableMemoryBytes: cgroupMemoryClamped
          ? "cgroup_v2"
          : meminfoAvailableReadable
            ? "proc_meminfo"
            : "os_sysinfo",
        totalMemoryBytes: cgroupMemoryClamped
          ? "cgroup_v2"
          : meminfoTotalReadable
            ? "proc_meminfo"
            : "os_sysinfo",
        cgroupHeadroom: hasCgroupDomains ? "cgroup_v2" : "unknown",
      },
      limitingHeadroomBytes: headroomCandidates.length > 0 ? Math.min(...headroomCandidates) : null,
      cpuQuotaPercent,
    });
    return nextSample;
  });

  const history: ResourceSample[] = [];
  const first = yield* Deferred.make<ResourceSample>();
  const sampling = yield* Semaphore.make(1);
  const wakes = yield* Queue.sliding<void>(1);
  const wakeSampler = Queue.offer(wakes, undefined).pipe(Effect.asVoid);
  const changes = yield* PubSub.sliding<ResourceSample>(1);
  let subscriberCount = 0;
  const isSamplingActive = () => heavyActivity || subscriberCount > 0;
  const refresh = sampling.withPermit(
    Effect.gen(function* () {
      const value = yield* sample();
      history.push(value);
      if (history.length > 120) history.shift();
      yield* Deferred.succeed(first, value);
      yield* PubSub.publish(changes, value);
      return value;
    }),
  );
  yield* Effect.gen(function* () {
    // Take one startup sample so initial reads never block, then park until heavy activity
    // or a live telemetry subscriber demands periodic sampling.
    yield* refresh;
    while (true) {
      if (!isSamplingActive()) {
        yield* Queue.take(wakes);
        if (!isSamplingActive()) continue;
        yield* refresh;
        continue;
      }
      yield* Queue.clear(wakes);
      if (!isSamplingActive()) continue;
      const tickLimit = heavyActivity ? 1 : 5;
      for (let tick = 0; tick < tickLimit; tick++) {
        const woke = Option.isSome(
          yield* Queue.take(wakes).pipe(
            Effect.timeoutOption(heavyActivity ? "800 millis" : "960 millis"),
          ),
        );
        if (!isSamplingActive() || heavyActivity || woke) break;
      }
      if (isSamplingActive()) {
        yield* refresh;
      }
    }
  }).pipe(Effect.forkScoped);
  const retainSubscriber: Effect.Effect<void, never, Scope.Scope> = Effect.acquireRelease(
    Effect.sync(() => {
      const shouldWake = subscriberCount === 0 && !heavyActivity;
      subscriberCount += 1;
      return shouldWake;
    }).pipe(Effect.flatMap((shouldWake) => (shouldWake ? wakeSampler : Effect.void))),
    () =>
      Effect.sync(() => {
        subscriberCount = Math.max(0, subscriberCount - 1);
        return subscriberCount === 0 && !heavyActivity;
      }).pipe(Effect.flatMap((shouldPark) => (shouldPark ? wakeSampler : Effect.void))),
  ).pipe(Effect.asVoid);
  const latest = Effect.gen(function* () {
    const value = history.at(-1) ?? (yield* Deferred.await(first));
    const age = (yield* Clock.currentTimeMillis) - value.sampledAt;
    if (age >= 0 && age <= HOST_RESOURCE_MAX_STALENESS_MS) return value;
    const stale: ResourceSample = { ...value, freshness: "stale" as const };
    const metadata = sampleMetadata.get(value);
    if (metadata !== undefined) sampleMetadata.set(stale, metadata);
    return stale;
  });
  return HostResources.of({
    read: Effect.map(latest, (sampleValue) => toHostResourcesSnapshot(sampleValue)),
    perception: {
      epoch,
      refresh,
      latest,
      history: Effect.sync(() => history.slice()),
      setHeavyActivity: (active) =>
        Effect.sync(() => {
          const changed = heavyActivity !== active;
          heavyActivity = active;
          return changed;
        }).pipe(Effect.flatMap((changed) => (changed ? wakeSampler : Effect.void))),
      retainSubscriber,
      changes: Stream.fromPubSub(changes),
    },
  });
});

export const layer = Layer.effect(HostResources, make()).pipe(Layer.provide(Path.layer));
