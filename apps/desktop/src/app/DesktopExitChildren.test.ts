// @effect-diagnostics nodeBuiltinImport:off - Spawns an isolated process tree for /proc.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { stopChildProcessesBeforeExit } from "./DesktopExitChildren.ts";

const proc = vi.hoisted(() => ({
  statSync: vi.fn(),
  readdirSync: vi.fn(),
  readFileSync: vi.fn(),
}));
vi.mock("node:fs", async (original) => ({ ...(await original<typeof NodeFS>()), ...proc }));

describe.runIf(NodeFS.existsSync("/proc/self/task"))("desktop exit", () => {
  it("stops zygotes first, then remaining helpers, without touching a sibling zygote", async () => {
    // Never exercise exit cleanup on the test runner's own children.
    const sibling = NodeChildProcess.spawn("sleep", ["30"], {
      argv0: "/opt/Exodus Desktop/exodus --type=zygote",
      stdio: "ignore",
    });
    try {
      await NodeEvents.EventEmitter.once(sibling, "spawn");
      const probe = NodeURL.fileURLToPath(
        new URL("../../test/exitChildrenTestHarness.ts", import.meta.url),
      );
      const child = NodeChildProcess.spawn(process.execPath, [probe], {
        stdio: ["ignore", "inherit", "inherit"],
      });
      const [code] = await NodeEvents.EventEmitter.once(child, "exit");
      assert.strictEqual(code, 0);
      const stat = await NodeFS.promises.readFile(`/proc/${sibling.pid}/stat`, "utf8");
      assert.isFalse("ZX".includes(stat.charAt(stat.lastIndexOf(")") + 2)));
    } finally {
      sibling.kill("SIGKILL");
    }
  });

  it("does not fall back to a global scan when access is denied", () => {
    proc.statSync.mockImplementationOnce(() => {
      throw Object.assign(new Error("Access denied"), { code: "EACCES" });
    });
    assert.deepStrictEqual(stopChildProcessesBeforeExit(), []);
    assert.deepStrictEqual(proc.readdirSync.mock.calls, []);
  });

  it.each([true, false])(
    "rechecks identity before termination (children file: %s)",
    (hasChildren) => {
      const tasks = "/proc/self/task";
      const names = ["9000001", "9000002", "9000003", "9000004"];
      const [owned, unrelated, reparented, reused] = names;
      const seen = new Set<string>();
      const stopped = new Set<number>();
      proc.statSync.mockReturnValue(hasChildren ? {} : undefined);
      proc.readdirSync.mockImplementation((path: string) => {
        if (path === tasks && hasChildren) return [String(process.pid), "other-thread"];
        if (path === "/proc" && !hasChildren) return ["self", ...names];
        throw new Error("Unexpected directory");
      });
      proc.readFileSync.mockImplementation((path: string) => {
        if (path === tasks + "/other-thread/children") return names.join(" ");
        if (path === tasks + "/" + process.pid + "/children") return "";
        const pid = path.split("/")[2]!;
        const recheck = seen.has(pid);
        seen.add(pid);
        const parent = pid === unrelated || (recheck && pid === reparented) ? 0 : process.pid;
        const started = recheck && pid === reused ? 999 : 100;
        const state = stopped.has(Number(pid)) ? "Z" : "S";
        return `${pid} (test ) process) ${state} ${parent} ${"0 ".repeat(17)}${started} 0`;
      });
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        stopped.add(pid);
        return true;
      });
      try {
        assert.deepStrictEqual(stopChildProcessesBeforeExit(), []);
        assert.deepStrictEqual(kill.mock.calls, [[Number(owned), "SIGTERM"]]);
        assert.deepStrictEqual(proc.readdirSync.mock.calls, [[hasChildren ? tasks : "/proc"]]);
      } finally {
        kill.mockRestore();
        vi.clearAllMocks();
      }
    },
  );
});
