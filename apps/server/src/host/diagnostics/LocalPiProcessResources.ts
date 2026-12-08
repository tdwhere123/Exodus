import type { LocalPiRootIdentity } from "@exodus/provider-core/server/ProviderHost";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as SqlClient from "effect/sql/SqlClient";

const MAX_ROOTS = 128;
const MIN_CPU_INTERVAL_MS = 100;
const MAX_CPU_INTERVAL_MS = 60_000;

interface RootStat {
  readonly startTicks: string;
  readonly parentPid: number;
  readonly cpuTicks: number;
}

interface CurrentOwner {
  readonly botId: string;
  readonly version: number;
  readonly currentVersion: number;
  readonly memberRevision: number | null;
}

export interface LocalPiResourceSample {
  readonly botId: string;
  readonly pid: number;
  readonly cpuPercent: number | null;
  readonly rssBytes: number | null;
}

interface Registration {
  readonly root: LocalPiRootIdentity;
  readonly birth: string;
  claimCount: number;
  ambiguous: boolean;
  last: { readonly ownerKey: string; readonly ticks: number; readonly atMs: number } | undefined;
}

export class LocalPiProcessResources extends Context.Service<
  LocalPiProcessResources,
  {
    readonly acquire: (root: LocalPiRootIdentity) => Effect.Effect<Effect.Effect<void>>;
    /** Private until the diagnostics handler authorizes identity disclosure. */
    readonly read: Effect.Effect<readonly LocalPiResourceSample[]>;
  }
>()("@exodus/server/host/diagnostics/LocalPiProcessResources") {}

function integer(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** /proc/PID/stat comm can contain spaces and ')' characters. */
export function decodeLocalPiStat(text: string, pid: number): RootStat | undefined {
  const commEnd = text.lastIndexOf(")");
  if (!text.startsWith(`${pid} (`) || commEnd < 0) return undefined;
  const fields = text
    .slice(commEnd + 1)
    .trim()
    .split(/\s+/);
  const parentPid = integer(fields[1]);
  const userTicks = integer(fields[11]);
  const systemTicks = integer(fields[12]);
  const startTicks = fields[19];
  if (
    !fields[0] ||
    fields[0] === "Z" ||
    fields[0] === "X" ||
    parentPid === undefined ||
    userTicks === undefined ||
    systemTicks === undefined ||
    !Number.isSafeInteger(userTicks + systemTicks) ||
    startTicks === undefined ||
    integer(startTicks) === undefined
  )
    return undefined;
  return { startTicks, parentPid, cpuTicks: userTicks + systemTicks };
}

function readRss(text: string): number | null {
  const kilobytes = integer(/^VmRSS:\s+(\d+)\s+kB\s*$/m.exec(text)?.[1]);
  return kilobytes !== undefined && Number.isSafeInteger(kilobytes * 1024)
    ? kilobytes * 1024
    : null;
}

export const makeLocalPiProcessResources = Effect.fn("LocalPiProcessResources.make")(
  function* (deps: {
    readonly parentPid: number;
    readonly bootId: string | undefined;
    readonly readStats: (pid: number) => Effect.Effect<string>;
    readonly readStatus: (pid: number) => Effect.Effect<string>;
    readonly clockTicksPerSecond: Effect.Effect<number | undefined>;
    readonly nowMs: Effect.Effect<number>;
    readonly resolveOwner: (root: LocalPiRootIdentity) => Effect.Effect<CurrentOwner | undefined>;
  }) {
    const { bootId } = deps;
    const leases = new Map<number, Registration>();
    const readLock = yield* Semaphore.make(1);

    const stat = (pid: number) =>
      deps.readStats(pid).pipe(
        Effect.map((text) => {
          const row = decodeLocalPiStat(text, pid);
          return row?.parentPid === deps.parentPid ? row : undefined;
        }),
      );
    const birthOf = (row: RootStat | undefined) =>
      row === undefined ? undefined : `${bootId}:${row.startTicks}`;
    const ownerKey = (owner: CurrentOwner) =>
      JSON.stringify([owner.botId, owner.version, owner.currentVersion, owner.memberRevision]);

    const acquire = Effect.fn("LocalPiProcessResources.acquire")(function* (
      root: LocalPiRootIdentity,
    ) {
      const { pid } = root;
      if (
        bootId === undefined ||
        !Number.isSafeInteger(pid) ||
        pid < 2 ||
        pid === deps.parentPid ||
        leases.size >= MAX_ROOTS
      )
        return Effect.void;
      if (!(yield* root.isLive)) return Effect.void;
      const birth = birthOf(yield* stat(pid));
      if (birth === undefined || !(yield* root.isLive) || leases.size >= MAX_ROOTS)
        return Effect.void;
      const prior = leases.get(pid);
      const lease: Registration =
        prior?.birth === birth
          ? prior
          : { root, birth, claimCount: 0, ambiguous: false, last: undefined };
      lease.claimCount++;
      if (lease.claimCount > 1) lease.ambiguous = true;
      leases.set(pid, lease);
      let released = false;
      return Effect.sync(() => {
        if (released) return;
        released = true;
        lease.claimCount--;
        if (leases.get(pid) === lease && lease.claimCount === 0) leases.delete(pid);
      });
    });

    const uniqueLiveBinding = (lease: Registration) =>
      !lease.ambiguous &&
      leases.get(lease.root.pid) === lease &&
      ![...leases.values()].some(
        (other) =>
          other !== lease &&
          other.root.bindingId === lease.root.bindingId &&
          other.root.bindingGeneration === lease.root.bindingGeneration,
      );

    const readOne = Effect.fn("LocalPiProcessResources.readRoot")(function* (
      lease: Registration,
      ticksPerSecond: number | undefined,
    ) {
      const { pid } = lease.root;
      if (!uniqueLiveBinding(lease) || !(yield* lease.root.isLive)) {
        lease.last = undefined;
        return undefined;
      }
      const before = yield* deps.resolveOwner(lease.root);
      if (before === undefined || birthOf(yield* stat(pid)) !== lease.birth) {
        lease.last = undefined;
        return undefined;
      }
      const rssBytes = readRss(yield* deps.readStatus(pid));
      const after = yield* deps.resolveOwner(lease.root);
      const observed = yield* stat(pid);
      const atMs = yield* deps.nowMs;
      const currentKey = ownerKey(before);
      if (
        after === undefined ||
        ownerKey(after) !== currentKey ||
        observed === undefined ||
        birthOf(observed) !== lease.birth ||
        !(yield* lease.root.isLive) ||
        !uniqueLiveBinding(lease)
      ) {
        lease.last = undefined;
        return undefined;
      }
      const last = lease.last;
      const elapsedMs = last === undefined ? 0 : atMs - last.atMs;
      const cpuPercent =
        last !== undefined &&
        last.ownerKey === currentKey &&
        elapsedMs >= MIN_CPU_INTERVAL_MS &&
        elapsedMs <= MAX_CPU_INTERVAL_MS &&
        ticksPerSecond !== undefined &&
        Number.isFinite(ticksPerSecond) &&
        ticksPerSecond > 0 &&
        observed.cpuTicks >= last.ticks
          ? ((observed.cpuTicks - last.ticks) / ticksPerSecond / elapsedMs) * 100_000
          : null;
      if (last?.ownerKey !== currentKey || elapsedMs >= MIN_CPU_INTERVAL_MS) {
        lease.last = { ownerKey: currentKey, ticks: observed.cpuTicks, atMs };
      }
      return { botId: before.botId, pid, cpuPercent, rssBytes };
    });

    return LocalPiProcessResources.of({
      acquire,
      read: readLock.withPermits(1)(
        Effect.gen(function* () {
          if (leases.size === 0) return [];
          const ticksPerSecond = yield* deps.clockTicksPerSecond;
          const candidates = yield* Effect.forEach(
            [...leases.values()],
            (lease) => readOne(lease, ticksPerSecond),
            { concurrency: 4 },
          );
          return candidates.filter((candidate) => candidate !== undefined);
        }),
      ),
    });
  },
);

export const layer = Layer.effect(
  LocalPiProcessResources,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "linux") {
      return LocalPiProcessResources.of({
        acquire: Effect.fn("LocalPiProcessResources.acquireUnsupported")(() =>
          Effect.succeed(Effect.void),
        ),
        read: Effect.succeed([]),
      });
    }
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const sql = yield* SqlClient.SqlClient;
    const readFile = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    const bootId = (yield* readFile("/proc/sys/kernel/random/boot_id")).trim();
    // Cached and only evaluated by an actual read on a host with registered roots.
    const clockTicksPerSecond = yield* Effect.cached(
      spawner
        .string(
          ChildProcess.make("/usr/bin/getconf", ["CLK_TCK"], {
            cwd: "/",
            stdin: "ignore",
            stderr: "ignore",
            // System utility: don't give it provider/workspace environments.
            env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
            extendEnv: false,
          }),
        )
        .pipe(
          Effect.timeout("500 millis"),
          Effect.map((output) => integer(output.trim())),
          Effect.map((value) => (value !== undefined && value > 0 ? value : undefined)),
          Effect.orElseSucceed(() => undefined),
        ),
    );
    return yield* makeLocalPiProcessResources({
      parentPid: process.pid,
      bootId: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(bootId) ? bootId : undefined,
      readStats: (pid) => readFile(`/proc/${pid}/stat`),
      readStatus: (pid) => readFile(`/proc/${pid}/status`),
      clockTicksPerSecond,
      nowMs: Clock.currentTimeNanos.pipe(Effect.map((nanos) => Number(nanos / 1_000_000n))),
      resolveOwner: ({ threadId, bindingId, bindingGeneration }) =>
        sql<CurrentOwner>`
        SELECT b.bot_id AS botId, b.version AS version, cur.version AS currentVersion,
               member.revision AS memberRevision
        FROM exodus_execution_bindings b
        JOIN exodus_current_bindings cur ON cur.binding_id = b.binding_id
        JOIN exodus_bots bot ON bot.bot_id = b.bot_id AND bot.lifecycle = 'active'
        JOIN exodus_conversations c ON c.conversation_id = b.conversation_id
        LEFT JOIN exodus_rooms room ON room.room_id = c.room_id AND room.conversation_id = c.conversation_id
        LEFT JOIN exodus_room_members member ON member.room_id = room.room_id
          AND member.bot_id = b.bot_id AND member.status = 'active'
        WHERE b.thread_id = ${threadId} AND b.binding_id = ${bindingId}
          AND b.generation = ${bindingGeneration} AND b.status = 'valid'
          AND b.environment_id = 'local'
          -- Do not expose project-bound roots until a consumer can check per-project ACL.
          AND b.project_id IS NULL
          AND (b.kind IN ('bot_main', 'bot_fork') OR
               (b.kind = 'room_member' AND member.bot_id IS NOT NULL AND room.project_id IS NULL))
      `.pipe(
          Effect.map((rows) => (rows.length === 1 ? rows[0] : undefined)),
          Effect.orElseSucceed(() => undefined),
        ),
    });
  }),
);
