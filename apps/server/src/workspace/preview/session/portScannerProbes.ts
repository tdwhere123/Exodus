import type { DiscoveredLocalServer } from "@exodus/contracts/workspace";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import { FetchHttpClient, type HttpClient, type HttpClientError } from "effect/http";

import type * as ProcessRunner from "../../../platform/process/processRunner.ts";
import {
  lsofProcessIds,
  parseLsofOutput,
  parseProcNetTcp,
  type ServerOwner,
  UNOWNED,
} from "./portScannerListenerProjection.ts";
import {
  exitedWithError,
  isCommandNotFound,
  isOwned,
  makeWebProbeGroups,
  parseProcEnvironThread,
  parseProcStatParent,
  parsePsEnvironmentThreads,
  type AgentListener,
  type WebProbeCacheEntry,
  type WebProbeSnapshot,
} from "./portScannerProcessModel.ts";
import { parseTasklistProcessName } from "./portScannerWindowsProjection.ts";

const LSOF_TIMEOUT_MS = 5_000;
const PROC_FD_WALK_LIMIT = 50_000;
const SOCKET_OWNER_ATTEMPTS = 3;
const WINDOWS_LISTENER_TIMEOUT_MS = 5_000;
const WEB_PROBE_TIMEOUT = Duration.seconds(1);
const WEB_PROBE_CACHE_TTL_MS = Duration.toMillis(Duration.seconds(15));
/** Bounds how long a cached Windows image name can outlive its process if Windows reuses the PID. */
const WINDOWS_PROCESS_NAME_TTL_MS = Duration.toMillis(Duration.seconds(60));
const WINDOWS_PROCESS_NAME_CONCURRENCY = 4;
const WEB_PROBE_CONCURRENCY = 16;
const NAVIGATION_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
export const PS_TIMEOUT_MS = 5_000;
export const PS_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export interface PortProbeDeps {
  readonly processRunner: ProcessRunner.ProcessRunner["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly hostPlatform: NodeJS.Platform;
  readonly httpClient: HttpClient.HttpClient.With<HttpClientError.HttpClientError, Scope.Scope>;
  readonly webProbeCacheRef: Ref.Ref<ReadonlyMap<string, WebProbeCacheEntry>>;
  readonly lsofMissingRef: Ref.Ref<boolean>;
  readonly windowsProcessNamesRef: Ref.Ref<
    ReadonlyMap<number, { readonly name: string | null; readonly expiresAtMillis: number }>
  >;
  readonly socketOwnersRef: Ref.Ref<
    ReadonlyMap<string, { readonly pid: number; readonly processName: string | null }>
  >;
  readonly socketOwnerMissesRef: Ref.Ref<ReadonlyMap<string, number>>;
  readonly agentThreadsRef: Ref.Ref<ReadonlyMap<number, AgentListener | null>>;
  readonly markAgentScanPending: () => void;
  readonly clearAgentScanPending: () => void;
}

const readAgentThreadsFor = Effect.fn("PortDiscovery.readAgentThreads")(function* (
  deps: PortProbeDeps,
  pids: ReadonlyArray<number>,
) {
  const cached = yield* Ref.get(deps.agentThreadsRef);
  const unread = pids.filter((pid) => !cached.has(pid));
  const readProcListener = Effect.fnUntraced(function* (pid: number) {
    const threadId = yield* deps.fileSystem.readFileString(`/proc/${pid}/environ`).pipe(
      Effect.map(parseProcEnvironThread),
      Effect.orElseSucceed(() => null),
    );
    if (threadId === null) return [pid, null] as const;
    const parent = yield* deps.fileSystem.readFileString(`/proc/${pid}/stat`).pipe(
      Effect.map(parseProcStatParent),
      Effect.orElseSucceed(() => null),
    );
    return [pid, { threadId, isAgentCli: parent === process.pid }] as const;
  });
  const read: ReadonlyMap<number, AgentListener | null> =
    unread.length === 0
      ? new Map()
      : deps.hostPlatform === "linux"
        ? new Map(yield* Effect.forEach(unread, readProcListener, { concurrency: 16 }))
        : yield* deps.processRunner
            .run({
              command: "ps",
              args: ["-E", "-ww", "-o", "pid=,ppid=,command=", "-p", unread.join(",")],
              timeout: Duration.millis(PS_TIMEOUT_MS),
              maxOutputBytes: PS_MAX_OUTPUT_BYTES,
            })
            .pipe(
              Effect.map((result) => parsePsEnvironmentThreads(result.stdout, process.pid)),
              Effect.orElseSucceed(() => {
                deps.markAgentScanPending();
                return new Map();
              }),
            );
  const next = new Map<number, AgentListener | null>();
  for (const pid of pids) {
    const listener = cached.has(pid) ? cached.get(pid) : read.get(pid);
    if (listener !== undefined) next.set(pid, listener);
  }
  yield* Ref.set(deps.agentThreadsRef, next);
  return next;
});

const withAgentOwnersFor = Effect.fn("PortDiscovery.withAgentOwners")(function* (
  deps: PortProbeDeps,
  terminalOwners: ReadonlyMap<number, ServerOwner>,
  pids: ReadonlyArray<number>,
) {
  // Runs only once a listener snapshot exists, so a failed read leaves the scan pending.
  deps.clearAgentScanPending();
  const threads = yield* readAgentThreadsFor(
    deps,
    pids.filter((pid) => !terminalOwners.has(pid)),
  );
  const owners = new Map(terminalOwners);
  for (const [pid, listener] of threads) {
    if (listener !== null && !listener.isAgentCli) {
      owners.set(pid, { terminal: null, agent: { threadId: listener.threadId } });
    }
  }
  return owners;
});

const findSocketOwnersFor = Effect.fn("PortDiscovery.findSocketOwners")(function* (
  deps: PortProbeDeps,
  inodes: ReadonlySet<string>,
) {
  const owners = new Map<string, { pid: number; processName: string | null }>();
  const entries = yield* deps.fileSystem.readDirectory("/proc").pipe(Effect.option);
  if (Option.isNone(entries)) return null;
  const pids = entries.value.filter((entry) => /^\d+$/.test(entry));
  let budget = PROC_FD_WALK_LIMIT;
  for (const pidText of pids) {
    if (owners.size === inodes.size || budget <= 0) break;
    const fds = yield* deps.fileSystem
      .readDirectory(`/proc/${pidText}/fd`)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const walked = fds.slice(0, budget);
    budget -= walked.length;
    const links = yield* Effect.forEach(
      walked,
      (fd) =>
        deps.fileSystem.readLink(`/proc/${pidText}/fd/${fd}`).pipe(Effect.orElseSucceed(() => "")),
      { concurrency: 16 },
    );
    const held = links.flatMap((link) => /^socket:\[(\d+)\]$/.exec(link)?.[1] ?? []);
    const matched = held.filter((inode) => inodes.has(inode) && !owners.has(inode));
    if (matched.length === 0) continue;
    const processName = yield* deps.fileSystem.readFileString(`/proc/${pidText}/comm`).pipe(
      Effect.map((name) => name.trim() || null),
      Effect.orElseSucceed(() => null),
    );
    for (const inode of matched) owners.set(inode, { pid: Number(pidText), processName });
  }
  const lsofMissing = yield* Ref.get(deps.lsofMissingRef);
  return budget <= 0 && owners.size < inodes.size && !lsofMissing ? null : owners;
});

const scanProcListenersFor = Effect.fn("PortDiscovery.scanProcListeners")(function* (
  deps: PortProbeDeps,
  resolveOwners: (pids: ReadonlyArray<number>) => Effect.Effect<ReadonlyMap<number, ServerOwner>>,
) {
  if (deps.hostPlatform !== "linux") return null;
  const tables = yield* Effect.forEach(["/proc/net/tcp", "/proc/net/tcp6"], (path) =>
    deps.fileSystem.readFileString(path).pipe(
      // Kernels without IPv6 omit tcp6; a denied table can hide listeners on a shared port.
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
      Effect.option,
    ),
  );
  if (tables.some(Option.isNone)) return null;
  const readable = tables.flatMap((table) =>
    Option.isSome(table) && table.value !== null ? [table.value] : [],
  );
  if (
    readable.length === 0 ||
    readable.some((table) => !/^\s*sl\s+local_address\s+(?:rem|remote)_address\s+st\s/.test(table))
  )
    return null;
  const listeners = readable.flatMap(parseProcNetTcp);
  const known = yield* Ref.get(deps.socketOwnersRef);
  const knownMisses = yield* Ref.get(deps.socketOwnerMissesRef);
  const inodes = new Set(listeners.map((listener) => listener.inode));
  // Walk fds only for unowned sockets; stop after repeated misses for inaccessible or exited processes.
  const unseen = new Set(
    [...inodes].filter(
      (inode) => !known.has(inode) && (knownMisses.get(inode) ?? 0) < SOCKET_OWNER_ATTEMPTS,
    ),
  );
  const found = unseen.size === 0 ? new Map() : yield* findSocketOwnersFor(deps, unseen);
  if (found === null) return null;
  const owners = new Map([...known, ...found].filter(([inode]) => inodes.has(inode)));
  const misses = new Map([...knownMisses].filter(([inode]) => inodes.has(inode)));
  for (const inode of unseen) {
    if (!found.has(inode)) misses.set(inode, (misses.get(inode) ?? 0) + 1);
  }
  yield* Ref.set(deps.socketOwnersRef, owners);
  yield* Ref.set(deps.socketOwnerMissesRef, misses);
  const serverOwners = yield* resolveOwners([
    ...new Set([...owners.values()].map(({ pid }) => pid)),
  ]);
  const seen = new Map<number, DiscoveredLocalServer>();
  for (const { port, inode } of listeners) {
    const socketOwner = owners.get(inode) ?? null;
    const owner = socketOwner === null ? undefined : serverOwners.get(socketOwner.pid);
    const existing = seen.get(port);
    if (existing && (existing.pid !== null || socketOwner === null)) {
      if (owner === undefined) seen.set(port, { ...existing, ...UNOWNED });
      continue;
    }
    seen.set(port, {
      host: "localhost",
      port,
      url: `http://localhost:${port}`,
      processName: socketOwner?.processName ?? null,
      pid: socketOwner?.pid ?? null,
      ...(existing ? UNOWNED : (owner ?? UNOWNED)),
    });
  }
  return [...seen.values()].toSorted((left, right) => left.port - right.port);
});

const probeWebUrlWith = (httpClient: PortProbeDeps["httpClient"]) =>
  Effect.fn("PortDiscovery.probeWebUrl")((url: string) =>
    httpClient.get(url).pipe(
      Effect.map((response) => {
        const location = response.headers.location?.trim();
        if (NAVIGATION_REDIRECT_STATUSES.has(response.status) && location) return url;
        if (response.status < 200 || response.status >= 300) return null;
        if (response.status === 204 || response.status === 205) return null;
        const contentType = response.headers["content-type"]
          ?.split(";", 1)[0]
          ?.trim()
          .toLowerCase();
        return contentType === "text/html" || contentType === "application/xhtml+xml" ? url : null;
      }),
      Effect.scoped,
      Effect.timeoutOption(WEB_PROBE_TIMEOUT),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    ),
  );

// Only configured URLs are requested. Owned listeners are listed as plain HTTP without a
// request: owning a process says nothing about its protocol, and HTTP or TLS bytes break
// binary ones such as Unity's test runner or Steam's IPC.
// Idle polls omit this span; requested scans and uncached probes retain their own spans.
const probeWebServersFor = Effect.fnUntraced(function* (
  deps: PortProbeDeps,
  probeWebUrl: (url: string) => Effect.Effect<string | null>,
  servers: ReadonlyArray<DiscoveredLocalServer>,
  configuredUrls: ReadonlyArray<string>,
) {
  const nowMillis = yield* Clock.currentTimeMillis;
  const cached = yield* Ref.get(deps.webProbeCacheRef);
  const groups = makeWebProbeGroups(servers, configuredUrls);
  const probed = yield* Effect.forEach(
    groups,
    (group) => {
      const { pid } = group.server;
      const cachedProbe = cached.get(group.configuredKey);
      return cachedProbe?.pid === pid && cachedProbe.expiresAtMillis > nowMillis
        ? Effect.succeed({ group, probe: cachedProbe, fresh: false })
        : probeWebUrl(group.url).pipe(
            Effect.map((result) => ({
              group,
              probe: { pid, isWeb: result !== null, expiresAtMillis: 0 },
              fresh: true,
            })),
          );
    },
    { concurrency: WEB_PROBE_CONCURRENCY },
  );
  const completedAtMillis = yield* Clock.currentTimeMillis;
  const nextCache = new Map(
    [...cached].filter(([, probe]) => probe.expiresAtMillis > completedAtMillis),
  );
  const configured = new Map<string, DiscoveredLocalServer>();
  for (const { group, probe, fresh } of probed) {
    nextCache.set(
      group.configuredKey,
      fresh ? { ...probe, expiresAtMillis: completedAtMillis + WEB_PROBE_CACHE_TTL_MS } : probe,
    );
    if (probe.isWeb) configured.set(group.configuredKey, { ...group.server, url: group.url });
  }
  yield* Ref.set(deps.webProbeCacheRef, nextCache);
  return { discovered: servers.filter(isOwned), configured } satisfies WebProbeSnapshot;
});

// tasklist costs 200-300ms per PID; query visible servers with bounded concurrency and cache names.
const withWindowsProcessNamesFor = Effect.fn("PortDiscovery.withWindowsProcessNames")(function* (
  deps: PortProbeDeps,
  snapshot: WebProbeSnapshot,
) {
  const servers = [...snapshot.discovered, ...snapshot.configured.values()];
  const pids = new Set(servers.flatMap((server) => (server.pid === null ? [] : [server.pid])));
  const nowMillis = yield* Clock.currentTimeMillis;
  const cached = [...(yield* Ref.get(deps.windowsProcessNamesRef))].filter(
    ([pid, entry]) => pids.has(pid) && entry.expiresAtMillis > nowMillis,
  );
  const cachedPids = new Set(cached.map(([pid]) => pid));
  const expiresAtMillis = nowMillis + WINDOWS_PROCESS_NAME_TTL_MS;
  const fetched = yield* Effect.forEach(
    [...pids].filter((pid) => !cachedPids.has(pid)),
    (pid) =>
      deps.processRunner
        .run({
          command: "tasklist.exe",
          args: ["/FO", "CSV", "/NH", "/FI", `PID eq ${pid}`],
          timeout: Duration.millis(WINDOWS_LISTENER_TIMEOUT_MS),
          maxOutputBytes: 64 * 1024,
        })
        .pipe(
          Effect.map((result) =>
            exitedWithError(result)
              ? []
              : [
                  [
                    pid,
                    { name: parseTasklistProcessName(result.stdout, pid), expiresAtMillis },
                  ] as const,
                ],
          ),
          Effect.orElseSucceed(() => []),
        ),
    { concurrency: WINDOWS_PROCESS_NAME_CONCURRENCY },
  );
  const names = new Map([...cached, ...fetched.flat()]);
  yield* Ref.set(deps.windowsProcessNamesRef, names);
  const withName = (server: DiscoveredLocalServer): DiscoveredLocalServer =>
    server.pid === null || server.processName !== null
      ? server
      : { ...server, processName: names.get(server.pid)?.name ?? null };
  return {
    discovered: snapshot.discovered.map(withName),
    configured: new Map([...snapshot.configured].map(([key, server]) => [key, withName(server)])),
  } satisfies WebProbeSnapshot;
});

const recoverProcessProbeFailureFor =
  (hostPlatform: NodeJS.Platform, probe: "lsof" | "windows-listeners") =>
  (error: ProcessRunner.ProcessRunError) =>
    Effect.logDebug("preview port process probe failed; probing configured URLs only", {
      cause: error,
      probe,
      platform: hostPlatform,
    }).pipe(Effect.as(null));

const scanUnixListenersFor = Effect.fnUntraced(function* (
  deps: PortProbeDeps,
  resolveOwners: (pids: ReadonlyArray<number>) => Effect.Effect<ReadonlyMap<number, ServerOwner>>,
) {
  const fromProc = yield* scanProcListenersFor(deps, resolveOwners);
  if (fromProc !== null) return fromProc;
  const recoverLsofProbeFailure = recoverProcessProbeFailureFor(deps.hostPlatform, "lsof");
  if (yield* Ref.get(deps.lsofMissingRef)) return [];
  const lsofResult = yield* deps.processRunner
    .run({
      command: "lsof",
      args: ["-iTCP", "-sTCP:LISTEN", "-P", "-n", "-F", "pcn"],
      timeout: Duration.millis(LSOF_TIMEOUT_MS),
      // Partial output could hide another app's listener on an owned port.
      maxOutputBytes: 1024 * 1024,
    })
    .pipe(
      Effect.flatMap((result) =>
        resolveOwners(lsofProcessIds(result.stdout)).pipe(
          Effect.map((owners) => parseLsofOutput(result.stdout, owners)),
        ),
      ),
      Effect.catchTags({
        ProcessSpawnError: (error) =>
          (isCommandNotFound(error) ? Ref.set(deps.lsofMissingRef, true) : Effect.void).pipe(
            Effect.andThen(recoverLsofProbeFailure(error)),
          ),
        ProcessStdinError: recoverLsofProbeFailure,
        ProcessOutputLimitError: recoverLsofProbeFailure,
        ProcessReadError: recoverLsofProbeFailure,
        ProcessTimeoutError: recoverLsofProbeFailure,
      }),
    );
  if (lsofResult !== null) return lsofResult;
  // A missing lsof makes a bounded, partial /proc owner walk the only available discovery.
  const withoutLsof = (yield* Ref.get(deps.lsofMissingRef))
    ? yield* scanProcListenersFor(deps, resolveOwners)
    : null;
  return withoutLsof ?? [];
});

export const makePortProbes = (deps: PortProbeDeps) => {
  const probeWebUrl = probeWebUrlWith(deps.httpClient);
  return {
    withAgentOwners: (
      terminalOwners: ReadonlyMap<number, ServerOwner>,
      pids: ReadonlyArray<number>,
    ) => withAgentOwnersFor(deps, terminalOwners, pids),
    probeWebServers: (
      servers: ReadonlyArray<DiscoveredLocalServer>,
      configuredUrls: ReadonlyArray<string>,
    ) => probeWebServersFor(deps, probeWebUrl, servers, configuredUrls),
    withWindowsProcessNames: (snapshot: WebProbeSnapshot) =>
      withWindowsProcessNamesFor(deps, snapshot),
    recoverProcessProbeFailure: (probe: "lsof" | "windows-listeners") =>
      recoverProcessProbeFailureFor(deps.hostPlatform, probe),
    scanUnixListeners: (
      resolveOwners: (
        pids: ReadonlyArray<number>,
      ) => Effect.Effect<ReadonlyMap<number, ServerOwner>>,
    ) => scanUnixListenersFor(deps, resolveOwners),
    clearOwnerCaches: Effect.gen(function* () {
      yield* Ref.set(deps.socketOwnersRef, new Map());
      yield* Ref.set(deps.socketOwnerMissesRef, new Map());
      const prior = yield* Ref.getAndSet(deps.agentThreadsRef, new Map());
      if ([...prior.values()].some((owner) => owner !== null)) deps.markAgentScanPending();
    }),
  };
};
