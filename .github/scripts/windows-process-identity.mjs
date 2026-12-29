import * as NodeAssert from "node:assert/strict";
import * as NodeBuffer from "node:buffer";

// Only these bounded fields may reach Actions logs, never raw stderr or identity data.
export class WindowsProcessQueryError extends Error {
  constructor(phase, category, code = 0) {
    super(`phase=${phase} category=${category} code=${code}`);
    this.name = "WindowsProcessQueryError";
  }
}

const phasePattern = "(open-process|birth|parent|session|owner|image)";
const failed = new RegExp(`^failed ${phasePattern} (-?\\d{1,10})$`);
const progress = new RegExp(`^WINDOWS_PROBE_PROGRESS ${phasePattern}$`);
const isDword = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

export function queryWindowsProcessIdentity(pid, inspectOwner, execute) {
  NodeAssert.ok(isDword(pid) && pid > 0);
  NodeAssert.equal(typeof inspectOwner, "boolean");
  let result;
  try {
    result = execute([String(pid), inspectOwner ? "identity" : "birth"]);
  } catch (error) {
    const category =
      error?.code === "ETIMEDOUT"
        ? "timeout"
        : ["ENOENT", "EACCES", "EPERM"].includes(error?.code)
          ? error.code
          : Number.isInteger(error?.status)
            ? "exit-failed"
            : "spawn-failed";
    const phase = String(error?.stderr ?? "")
      .split(/\r?\n/)
      .map((line) => line.match(progress)?.[1])
      .findLast(Boolean);
    const code = Number.isInteger(error?.status) ? error.status : 0;
    throw new WindowsProcessQueryError(phase ?? "launch", category, code);
  }
  const reported = result.match(failed);
  if (reported)
    throw new WindowsProcessQueryError(reported[1], "native-query-failed", +reported[2]);
  if (result === "absent") return undefined;

  const [kind, actualPid, started, parent, session, sid, encoded, ...rest] = result.split(" ");
  if (+actualPid !== pid || !/^[1-9]\d{0,18}$/.test(started)) {
    throw new WindowsProcessQueryError("response", "invalid-identity");
  }
  if (!inspectOwner && kind === "birth" && parent === undefined) return { pid, started };
  if (
    !inspectOwner ||
    kind !== "identity" ||
    rest.length !== 0 ||
    !/^\d{1,10}$/.test(parent) ||
    !/^\d{1,10}$/.test(session) ||
    !isDword(+parent) ||
    !isDword(+session) ||
    !/^S-1-5-21-(?:\d+-){3}\d+$/.test(sid) ||
    !encoded
  ) {
    throw new WindowsProcessQueryError("response", "invalid-identity");
  }
  const pathBytes = NodeBuffer.Buffer.from(encoded, "base64");
  const path = pathBytes.toString("utf8");
  if (!path || path.includes("\0") || pathBytes.toString("base64") !== encoded) {
    throw new WindowsProcessQueryError("response", "invalid-identity");
  }
  return { pid, started, parent: +parent, session: +session, sid, path };
}
