import * as NodeAssert from "node:assert/strict";
import * as NodeBuffer from "node:buffer";
import * as NodeEvents from "node:events";
import * as NodeReadline from "node:readline";
import * as NodeTimersPromises from "node:timers/promises";

// Only these bounded fields may reach Actions logs, never raw stderr or identity data.
export class WindowsProcessQueryError extends Error {
  constructor(phase, category, code = 0) {
    super(`phase=${phase} category=${category} code=${code}`);
    this.name = "WindowsProcessQueryError";
  }
}

const phasePattern =
  "(open-process|birth|parent|session|owner|image|wait-identity|wait-exit|exit-code)";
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

export class WindowsProcessOwnershipError extends Error {
  constructor(role, check) {
    super(`role=${role} check=${check}`);
    this.name = "WindowsProcessOwnershipError";
  }
}

export function attestWindowsProcess(role, actual, expected, sameImage) {
  NodeAssert.ok(["launcher", "browser", "host"].includes(role));
  const need = (check, ok) => {
    if (!ok) throw new WindowsProcessOwnershipError(role, check);
  };
  need("observed", actual !== undefined);
  need("pid", actual.pid === expected.pid && actual.pid !== expected.parent);
  need("parent", actual.parent === expected.parent);
  need("sid", actual.sid === expected.sid);
  need("session", actual.session > 0 && actual.session === expected.session);
  need("image", sameImage(actual.path, expected.path));
  return actual;
}

export function attestWindowsLiveBirth(role, original, current) {
  NodeAssert.ok(["launcher", "browser"].includes(role));
  if (!current || original.pid !== current.pid || original.started !== current.started) {
    throw new WindowsProcessOwnershipError(role, "birth");
  }
}

export function watchWindowsProcessExit(identity, launch) {
  const { pid, started } = identity;
  NodeAssert.ok(isDword(pid) && pid > 0 && /^[1-9]\d{0,18}$/.test(started));
  const child = launch([String(pid), "wait", started]);
  const ready = Promise.withResolvers();
  const exited = Promise.withResolvers();
  // An early process failure can precede the first awaited promise.
  void ready.promise.catch(() => {});
  void exited.promise.catch(() => {});
  let armed = false;
  let closed = false;
  let code;
  let failure;
  const rows = NodeReadline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const fail = (error) => {
    clearTimeout(timer);
    ready.reject(error);
    exited.reject(error);
  };
  const stop = () => {
    if (!closed && child.exitCode === null && child.signalCode === null) child.kill();
  };
  const timer = setTimeout(() => {
    fail(new WindowsProcessQueryError(armed ? "wait-exit" : "wait-identity", "timeout"));
    stop();
  }, 20_000);
  rows.on("line", (line) => {
    if (failure) return;
    const reported = line.match(failed);
    if (reported) {
      const result = +reported[2];
      const category =
        reported[1] === "wait-exit" && result === 258 ? "timeout" : "native-query-failed";
      failure = new WindowsProcessQueryError(reported[1], category, result);
    } else if (!armed && line === `ready ${pid} ${started}`) {
      armed = true;
      ready.resolve();
    } else if (
      armed &&
      code === undefined &&
      /^exited \d{1,10}$/.test(line) &&
      isDword(+line.slice(7))
    ) {
      code = +line.slice(7);
    } else {
      failure = new WindowsProcessQueryError("response", "invalid-identity");
    }
    if (failure) fail(failure);
  });
  child.once("error", () => fail(new WindowsProcessQueryError("launch", "spawn-failed")));
  child.once("close", (status, signal) => {
    closed = true;
    clearTimeout(timer);
    rows.close();
    if (failure || !armed || code === undefined || status !== 0 || signal !== null) {
      fail(failure ?? new WindowsProcessQueryError("response", "invalid-identity"));
    } else {
      exited.resolve(code);
    }
  });
  return { ready: ready.promise, exited: exited.promise, stop };
}

export async function finishWindowsBrowserQuit(
  browserExit,
  launcher,
  launcherStage,
  wait = 15_000,
) {
  // Shell zero is not an Electron exit-code witness.
  const browserCode = await browserExit;
  if (!isDword(browserCode)) throw new WindowsProcessQueryError("response", "invalid-identity");
  if (browserCode !== 0) {
    throw new WindowsProcessQueryError("exit-code", "exit-failed", browserCode);
  }
  launcherStage();
  const deadline = new AbortController();
  try {
    const [status, signal] =
      launcher.exitCode !== null || launcher.signalCode !== null
        ? [launcher.exitCode, launcher.signalCode]
        : await Promise.race([
            NodeEvents.once(launcher, "exit", { signal: deadline.signal }),
            NodeTimersPromises.setTimeout(wait, undefined, { signal: deadline.signal }).then(() => {
              throw Object.assign(new Error("Windows launcher did not exit"), {
                code: "ETIMEDOUT",
              });
            }),
          ]);
    NodeAssert.equal(status, 0);
    NodeAssert.equal(signal, null);
  } finally {
    deadline.abort();
  }
}
