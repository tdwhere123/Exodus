import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import {
  queryWindowsProcessIdentity,
  WindowsProcessQueryError,
} from "./windows-process-identity.mjs";

const identity = {
  pid: 123,
  parent: 7,
  session: 1,
  started: "123456",
  path: "C:\\fixture\\node.exe",
  sid: "S-1-5-21-1-2-3-1001",
};
const query = (response, inspectOwner = true) =>
  queryWindowsProcessIdentity(123, inspectOwner, () => JSON.stringify(response));

NodeTest.test("preserves identity and distinguishes absent process from query failure", () => {
  NodeAssert.deepEqual(query({ ok: true, value: identity }), identity);
  NodeAssert.equal(query({ ok: true, value: null }), undefined);
  NodeAssert.throws(
    () => query({ ok: false, phase: "process", category: "PermissionDenied", code: -2147024891 }),
    /phase=process category=PermissionDenied code=-2147024891/,
  );
  NodeAssert.throws(
    () => query({ ok: false, phase: "owner", category: "method-failed", code: 2 }),
    /phase=owner category=method-failed code=2/,
  );
});

NodeTest.test("reports launch failure without logging raw stderr, command, or credentials", () => {
  for (const [native, category, code] of [
    [{ code: "ETIMEDOUT", status: null }, "timeout", 0],
    [{ code: "ENOENT", status: null }, "ENOENT", 0],
    [{ status: 1 }, "exit-failed", 1],
    [{ code: "arbitrary-private-text" }, "spawn-failed", 0],
  ]) {
    NodeAssert.throws(
      () =>
        queryWindowsProcessIdentity(123, true, () => {
          throw Object.assign(new Error("private-error"), native, {
            stderr: "private-stderr",
            spawnargs: ["secret"],
          });
        }),
      (error) =>
        error instanceof WindowsProcessQueryError &&
        error.message === `phase=launch category=${category} code=${code}`,
    );
  }
});

NodeTest.test(
  "fails closed on invalid JSON, invalid identity, and untrusted diagnostic strings",
  () => {
    NodeAssert.throws(
      () => queryWindowsProcessIdentity(123, true, () => "private-stdout"),
      /phase=response category=invalid-json/,
    );
    for (const response of [
      {},
      { ok: true, value: { ...identity, pid: 999 } },
      { ok: true, value: { ...identity, sid: null } },
    ]) {
      NodeAssert.throws(() => query(response), WindowsProcessQueryError);
    }
    NodeAssert.throws(
      () =>
        query({
          ok: false,
          phase: "private-phase",
          category: "private-category",
          code: "private-code",
        }),
      { message: "phase=response category=operation-failed code=0" },
    );
  },
);

NodeTest.test(
  "queries only a checked PID, and exit observation may omit owner without masking errors",
  () => {
    NodeAssert.throws(() =>
      queryWindowsProcessIdentity("123; other", true, () => NodeAssert.fail("must not execute")),
    );
    queryWindowsProcessIdentity(123, false, (args) => {
      NodeAssert.deepEqual(args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
      NodeAssert.match(args[3], /ProcessId=123/);
      NodeAssert.doesNotMatch(args[3], /Invoke-CimMethod/);
      return JSON.stringify({ ok: true, value: { ...identity, sid: null } });
    });
    NodeAssert.throws(
      () => query({ ok: false, phase: "process", category: "InvalidOperation", code: 7 }, false),
      /phase=process category=InvalidOperation/,
    );
  },
);
