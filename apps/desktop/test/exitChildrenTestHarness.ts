// @effect-diagnostics nodeBuiltinImport:off - Runs only in the isolated desktop shutdown test process.
import * as NodeAssert from "node:assert";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";

import {
  stopChildProcessesBeforeExit,
  stopZygotesBeforeExit,
} from "../src/app/DesktopExitChildren.ts";

const isRunning = (pid: number) => {
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    return !"ZX".includes(stat.charAt(stat.lastIndexOf(")") + 2));
  } catch {
    return false;
  }
};

const helpers = ["zygote", "utility", "renderer"].map((type) =>
  NodeChildProcess.spawn("sleep", ["30"], {
    argv0: `/opt/Exodus Desktop/exodus --type=${type}`,
    stdio: "ignore",
  }),
);
try {
  await Promise.all(helpers.map((child) => NodeEvents.EventEmitter.once(child, "spawn")));
  const running = () => helpers.map((child) => isRunning(child.pid!));
  NodeAssert.deepStrictEqual(running(), [true, true, true]);
  stopZygotesBeforeExit();
  NodeAssert.deepStrictEqual(running(), [false, true, true]);
  NodeAssert.deepStrictEqual(stopChildProcessesBeforeExit(), []);
  NodeAssert.deepStrictEqual(running(), [false, false, false]);
} finally {
  for (const child of helpers) {
    if (child.pid && isRunning(child.pid)) child.kill("SIGKILL");
  }
}
