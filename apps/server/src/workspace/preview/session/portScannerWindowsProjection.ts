import type { DiscoveredLocalServer } from "@exodus/contracts/workspace";
import type * as WindowsTcpListeners from "../../../platform/process/windowsTcpListeners.ts";
type ServerOwner = Pick<DiscoveredLocalServer, "terminal" | "agent">;

export const parseTasklistProcessName = (raw: string, pid: number): string | null => {
  for (const line of raw.split(/\r?\n/g)) {
    const match = /^"([^"]*)","(\d+)"/.exec(line.trim());
    if (match && Number(match[2]) === pid) return match[1]!.replace(/\.exe$/i, "") || null;
  }
  return null;
};

export const discoveredWindowsListeners = (
  listeners: ReadonlyArray<WindowsTcpListeners.WindowsTcpListener>,
  owners: ReadonlyMap<number, ServerOwner>,
  unowned: ServerOwner,
): ReadonlyArray<DiscoveredLocalServer> => {
  const seen = new Map<number, DiscoveredLocalServer>();
  for (const { port, pid } of listeners) {
    const owner = pid === null ? undefined : owners.get(pid);
    const existing = seen.get(port);
    if (existing) {
      if (owner === undefined) seen.set(port, { ...existing, ...unowned });
      continue;
    }
    seen.set(port, {
      host: "localhost",
      port,
      url: `http://localhost:${port}`,
      processName: null,
      pid,
      ...(owner ?? unowned),
    });
  }
  return [...seen.values()].toSorted((left, right) => left.port - right.port);
};
