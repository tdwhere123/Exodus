// Test-owned desktop only: no profile lookup or default host fallback.
import * as NodePath from "node:path";
import * as NodeFSP from "node:fs/promises";
import { readProcessStat, requireOwnedHost } from "./idle-terminal-witness.mjs";
export async function packagedHostContext(context, repo, desktop, read = readProcessStat) {
  const p = await NodeFSP.realpath(context.profile);
  const home = await NodeFSP.realpath(context.env.EXODUS_HOME);
  if (home !== NodePath.join(p, "home", ".exodus")) throw Error("Unexpected benchmark home");
  const file = NodePath.join(home, "userdata", "server-runtime.json");
  async function owner() {
    if ((await NodeFSP.realpath(file)) !== file) throw Error("Unexpected runtime metadata path");
    const m = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    const origin = new URL(m.origin);
    if (
      origin.protocol !== "http:" ||
      !["127.0.0.1", "[::1]"].includes(origin.hostname) ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash ||
      !Number.isSafeInteger(m.port) ||
      m.port <= 0 ||
      m.port > 65535 ||
      Number(origin.port) !== m.port ||
      typeof m.ownerId !== "string" ||
      !m.ownerId.length
    )
      throw Error("Unverified local host endpoint");
    const start = (await read(m.pid))?.start;
    if (!start) throw Error("Host not running");
    const host = { pid: m.pid, start };
    await requireOwnedHost(desktop, host, read);
    return { host, ownerId: m.ownerId, origin: origin.origin };
  }
  const first = await owner();
  return {
    ...context,
    repo,
    origin: first.origin,
    host: first.host,
    verifyOwnedHost: async () => {
      const live = await owner();
      if (
        live.host.pid !== first.host.pid ||
        live.host.start !== first.host.start ||
        live.ownerId !== first.ownerId ||
        live.origin !== first.origin
      )
        throw Error("Packaged host changed");
      return live.host;
    },
  };
}
