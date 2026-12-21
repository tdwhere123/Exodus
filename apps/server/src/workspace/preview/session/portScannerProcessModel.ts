import {
  CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS,
  PREVIEW_URL_MAX_LENGTH,
  type DiscoveredLocalServer,
} from "@exodus/contracts/workspace";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import { AGENT_THREAD_ENV } from "@exodus/shared/host/env";
import { isLoopbackHost } from "@exodus/shared/preview";
import type * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";

import type * as ProcessRunner from "../../../platform/process/processRunner.ts";
import type { ServerOwner } from "./portScannerListenerProjection.ts";

export interface AgentCommandStopWatcher {
  /** The variable the CLI sets on each command it starts, naming that command. */
  readonly variable: string;
  readonly onStop: (command: string) => Effect.Effect<void>;
  /** The signal never reached the command, so it is still running or ended by itself. */
  readonly onStopAbandoned: (command: string) => Effect.Effect<void>;
}

export type Listener = (servers: ReadonlyArray<DiscoveredLocalServer>) => Effect.Effect<void>;

export interface ListenerSubscription {
  readonly configuredUrls: ReadonlyArray<string>;
  readonly lastSnapshot: ReadonlyArray<DiscoveredLocalServer>;
}

export interface TerminalProcessOwner {
  readonly threadId: ThreadId;
  readonly terminalId: string;
}

export interface ScannerState {
  readonly listeners: ReadonlyMap<Listener, ListenerSubscription>;
  readonly terminalProcesses: ReadonlyMap<
    string,
    {
      readonly owner: TerminalProcessOwner;
      readonly processIds: ReadonlySet<number>;
    }
  >;
  readonly retainCount: number;
}

export interface ProcessTableRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
}

export interface WebProbeCacheEntry {
  readonly pid: number | null;
  readonly isWeb: boolean;
  readonly expiresAtMillis: number;
}

export interface WebProbeGroup {
  readonly server: DiscoveredLocalServer;
  readonly url: string;
  readonly configuredKey: string;
}

export interface WebProbeSnapshot {
  readonly discovered: ReadonlyArray<DiscoveredLocalServer>;
  readonly configured: ReadonlyMap<string, DiscoveredLocalServer>;
}

/**
 * A listener with an agent thread in its environment. An agent CLI is a direct child of this
 * server and has that environment too, but its own ports are not servers it started.
 */
export interface AgentListener {
  readonly threadId: ThreadId;
  readonly isAgentCli: boolean;
}

export const isOwned = (server: DiscoveredLocalServer): boolean =>
  server.terminal !== null || (server.agent ?? null) !== null;

export const terminalOwnerKey = (owner: {
  readonly threadId: string;
  readonly terminalId: string;
}): string => `${owner.threadId}\u0000${owner.terminalId}`;

const parseConfiguredUrl = (raw: string): URL | null => {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!isLoopbackHost(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
};

const localServerKey = (host: string, port: number): string =>
  `${isLoopbackHost(host) ? "loopback" : host.toLowerCase()}:${port}`;

const urlPort = (url: URL): number =>
  url.port.length > 0 ? Number.parseInt(url.port, 10) : url.protocol === "http:" ? 80 : 443;

const webProbeCacheKey = (raw: string): string => {
  const url = new URL(raw);
  url.hash = "";
  return url.href;
};

export const normalizeConfiguredUrls = (urls: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(
    urls
      .slice(0, CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS)
      .filter((raw) => raw.length <= PREVIEW_URL_MAX_LENGTH)
      .map(parseConfiguredUrl)
      .filter((url): url is URL => url !== null && url.href.length <= PREVIEW_URL_MAX_LENGTH)
      .map((url) => {
        if (url.hostname === "0.0.0.0") url.hostname = "localhost";
        return url.href;
      })
      .filter((url) => url.length <= PREVIEW_URL_MAX_LENGTH),
  ),
];

export const projectWebProbeSnapshot = (
  snapshot: WebProbeSnapshot,
  configuredUrls: ReadonlyArray<string>,
): ReadonlyArray<DiscoveredLocalServer> => {
  const visibleByServer = new Map<string, DiscoveredLocalServer>();
  const firstConfiguredByServer = new Map<string, string>();
  for (const raw of normalizeConfiguredUrls(configuredUrls)) {
    const url = new URL(raw);
    const port = urlPort(url);
    const serverKey = localServerKey(url.hostname, port);
    if (!firstConfiguredByServer.has(serverKey)) firstConfiguredByServer.set(serverKey, raw);
    if (visibleByServer.has(serverKey)) continue;
    const configured = snapshot.configured.get(webProbeCacheKey(raw));
    if (configured) visibleByServer.set(serverKey, { ...configured, url: raw });
  }
  // An owned listener whose configured check failed still opens at this caller's configured URL.
  for (const server of snapshot.discovered) {
    const key = localServerKey(server.host, server.port);
    if (visibleByServer.has(key)) continue;
    const configuredUrl = firstConfiguredByServer.get(key);
    visibleByServer.set(key, configuredUrl ? { ...server, url: configuredUrl } : server);
  }
  return [...visibleByServer.values()].toSorted((left, right) => left.port - right.port);
};

export const makeWebProbeGroups = (
  servers: ReadonlyArray<DiscoveredLocalServer>,
  configuredUrls: ReadonlyArray<string>,
): ReadonlyArray<WebProbeGroup> => {
  const serversByKey = new Map(
    servers.map((server) => [localServerKey(server.host, server.port), server] as const),
  );
  const groups: WebProbeGroup[] = [];
  const configuredResources = new Set<string>();
  for (const raw of configuredUrls) {
    const url = new URL(raw);
    const port = urlPort(url);
    const key = localServerKey(url.hostname, port);
    const resourceKey = webProbeCacheKey(raw);
    if (configuredResources.has(resourceKey)) continue;
    configuredResources.add(resourceKey);
    groups.push({
      server: serversByKey.get(key) ?? {
        host: url.hostname,
        port,
        url: raw,
        processName: null,
        pid: null,
        terminal: null,
      },
      url: raw,
      configuredKey: resourceKey,
    });
  }
  return groups;
};

export const terminalOwnersOf = (state: ScannerState) => {
  const terminalOwners = new Map<number, ServerOwner>();
  for (const registration of state.terminalProcesses.values()) {
    for (const processId of registration.processIds) {
      terminalOwners.set(processId, { terminal: registration.owner, agent: null });
    }
  }
  return terminalOwners;
};

export const exitedWithError = (result: ProcessRunner.ProcessRunOutput): boolean =>
  result.code !== null && result.code !== 0;

const AGENT_THREAD_ASSIGNMENT = new RegExp(`(?:^|\\s)${AGENT_THREAD_ENV}=(\\S+)`);

/** Reads `/proc/<pid>/environ`, whose entries are NUL-separated. */
export const parseProcEnvironThread = (raw: string): ThreadId | null => {
  const prefix = `${AGENT_THREAD_ENV}=`;
  const value = raw
    .split("\0")
    .find((entry) => entry.startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
  return value ? ThreadId.make(value) : null;
};

/** Reads the parent pid from `/proc/<pid>/stat`, whose command field can hold spaces. */
export const parseProcStatParent = (raw: string): number | null => {
  const parent = Number(
    raw
      .slice(raw.lastIndexOf(")") + 1)
      .trim()
      .split(" ")[1],
  );
  return Number.isInteger(parent) ? parent : null;
};

/**
 * Reads macOS `ps -E -o pid=,ppid=,command=`, which appends each process's launch environment
 * to its argv with spaces, so an argument that spells the assignment out also matches.
 */
export const parsePsEnvironmentThreads = (
  raw: string,
  serverPid: number,
): ReadonlyMap<number, AgentListener | null> => {
  const threads = new Map<number, AgentListener | null>();
  for (const line of raw.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line);
    if (!match) continue;
    const value = AGENT_THREAD_ASSIGNMENT.exec(match[3]!)?.[1];
    threads.set(
      Number(match[1]),
      value ? { threadId: ThreadId.make(value), isAgentCli: Number(match[2]) === serverPid } : null,
    );
  }
  return threads;
};

/** Splits `/proc/<pid>/environ` on NUL, or the environment macOS `ps -E` appends on spaces. */
export const parseEnvironmentVariables = (
  raw: string,
  separator: "\0" | RegExp,
  names: ReadonlyArray<string>,
): ReadonlyMap<string, string> => {
  const variables = new Map<string, string>();
  for (const entry of raw.split(separator)) {
    const name = names.find((candidate) => entry.startsWith(`${candidate}=`));
    if (name !== undefined && !variables.has(name)) {
      variables.set(name, entry.slice(name.length + 1));
    }
  }
  return variables;
};

/**
 * The agent commands that signaling a group stops, by the variable naming each. A CLI starts a
 * command as a group leader and names it in the command's environment, which the CLI itself does
 * not carry. A job the command moved to its own group inherits the name from its parent, and
 * stopping that job does not end the command.
 */
export const agentCommandsInGroup = (
  variables: ReadonlyMap<number, ReadonlyMap<string, string>>,
  leader: ProcessTableRow,
): ReadonlyMap<string, string> => {
  const commands = new Map<string, string>();
  const parent = variables.get(leader.ppid);
  // An unreadable parent cannot rule out an inherited name.
  if (parent === undefined) return commands;
  for (const [name, command] of variables.get(leader.pid) ?? []) {
    if (command !== "" && parent.get(name) !== command) commands.set(name, command);
  }
  return commands;
};

export const parseProcessTable = (raw: string): ReadonlyMap<number, ProcessTableRow> => {
  const rows = new Map<number, ProcessTableRow>();
  for (const line of raw.split("\n")) {
    const [pid, ppid, pgid] = line.trim().split(/\s+/).map(Number);
    if (Number.isInteger(pid) && Number.isInteger(ppid) && Number.isInteger(pgid)) {
      rows.set(pid!, { pid: pid!, ppid: ppid!, pgid: pgid! });
    }
  }
  return rows;
};

/**
 * The process group stopping `pid` signals. Shells with job control and agent tool shells give
 * every job its own group, so the group is the job. Null when the group also holds this server,
 * a direct child of it (agent CLIs and terminal shells), or one of its ancestors.
 */
export const stoppableProcessGroup = (
  table: ReadonlyMap<number, ProcessTableRow>,
  pid: number,
  serverPid: number,
): number | null => {
  const group = table.get(pid)?.pgid;
  if (group === undefined || group <= 1) return null;
  const guarded = new Set([serverPid]);
  for (
    let parent = table.get(serverPid)?.ppid;
    parent !== undefined && parent > 1 && !guarded.has(parent);
    parent = table.get(parent)?.ppid
  ) {
    guarded.add(parent);
  }
  for (const row of table.values()) {
    if (row.pgid === group && (guarded.has(row.pid) || row.ppid === serverPid)) return null;
  }
  return group;
};

export const serversEqual = (
  left: ReadonlyArray<DiscoveredLocalServer>,
  right: ReadonlyArray<DiscoveredLocalServer>,
): boolean => {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) return false;
    if (
      a.host !== b.host ||
      a.port !== b.port ||
      a.url !== b.url ||
      a.processName !== b.processName ||
      a.pid !== b.pid ||
      a.terminal?.threadId !== b.terminal?.threadId ||
      a.terminal?.terminalId !== b.terminal?.terminalId ||
      a.agent?.threadId !== b.agent?.threadId
    ) {
      return false;
    }
  }
  return true;
};

export const isNoSuchProcess = (cause: unknown): boolean =>
  typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ESRCH";

export const isCommandNotFound = (error: ProcessRunner.ProcessSpawnError): boolean =>
  PlatformError.isPlatformError(error.cause) && error.cause.reason._tag === "NotFound";
