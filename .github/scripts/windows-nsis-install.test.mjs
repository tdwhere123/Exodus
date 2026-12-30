import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { windowsNsisResult } from "./windows-nsis-install.mjs";

NodeTest.test(
  "distinguishes an installer timeout, launch rejection, signal, and nonzero exit",
  () => {
    const cases = [
      [{ status: 0, signal: null }, "ok", "0", "none"],
      [{ status: 2, signal: null }, "exit", "2", "none"],
      [{ status: 3221225477, signal: null }, "exit", "3221225477", "none"],
      [{ status: null, signal: "SIGTERM" }, "signal", "none", "none"],
      [
        { status: null, signal: "SIGTERM", error: { code: "ETIMEDOUT" } },
        "timeout",
        "none",
        "none",
      ],
      [{ status: null, error: { code: "EACCES", errno: -4092 } }, "access-denied", "none", "-4092"],
      [{ status: null, error: { code: "ENOENT" } }, "not-found", "none", "none"],
    ];
    for (const [result, outcome, status, errno] of cases) {
      NodeAssert.equal(
        windowsNsisResult(result),
        `outcome=${outcome} status=${status} errno=${errno}`,
      );
    }
  },
);

NodeTest.test("does not log arbitrary subprocess errors or identity data", () => {
  const result = {
    status: "private-status",
    error: { code: "private-code", errno: 0x100000000, message: "private-message" },
    spawnargs: ["private-path"],
    stderr: "private-stderr",
  };
  NodeAssert.equal(windowsNsisResult(result), "outcome=spawn-error status=none errno=none");
});
