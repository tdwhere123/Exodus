import * as NodeAssert from "node:assert/strict";
import * as NodeBuffer from "node:buffer";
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
  path: "C:\\fixture 名\\node.exe",
  sid: "S-1-5-21-1-2-3-1001",
};
const encoded = NodeBuffer.Buffer.from(identity.path, "utf8").toString("base64");
const response = `identity 123 123456 7 1 ${identity.sid} ${encoded}`;
const query = (value, inspectOwner = true) =>
  queryWindowsProcessIdentity(123, inspectOwner, () => value);

NodeTest.test("preserves native identity and does not turn access denial into absence", () => {
  NodeAssert.deepEqual(query(response), identity);
  NodeAssert.equal(query("absent"), undefined);
  NodeAssert.throws(
    () => query("failed open-process 5"),
    /phase=open-process category=native-query-failed code=5/,
  );
  NodeAssert.throws(
    () => query("failed owner -2147024891"),
    /phase=owner category=native-query-failed code=-2147024891/,
  );
});

NodeTest.test(
  "classifies timeouts by last native progress without logging raw process output",
  () => {
    for (const [native, phase, category, code] of [
      [{ code: "ETIMEDOUT", status: null }, "launch", "timeout", 0],
      [
        {
          code: "ETIMEDOUT",
          status: null,
          stderr: "WINDOWS_PROBE_PROGRESS parent\r\nWINDOWS_PROBE_PROGRESS owner\r\nsecret",
        },
        "owner",
        "timeout",
        0,
      ],
      [{ code: "ENOENT", status: null }, "launch", "ENOENT", 0],
      [{ status: 1 }, "launch", "exit-failed", 1],
    ]) {
      NodeAssert.throws(
        () =>
          queryWindowsProcessIdentity(123, true, () => {
            throw Object.assign(
              new Error("private-error"),
              { stderr: "private-stderr", spawnargs: ["secret"] },
              native,
            );
          }),
        (error) =>
          error instanceof WindowsProcessQueryError &&
          error.message === `phase=${phase} category=${category} code=${code}`,
      );
    }
  },
);

NodeTest.test(
  "rejects mismatched PID, missing owner, malformed path, and untrusted diagnostics",
  () => {
    for (const value of [
      "private-stdout",
      "failed secret 3",
      "birth 123 123456",
      response.replace("123", "999"),
      response.replace(identity.sid, "null"),
      response + "?",
      response.replace(" 1 ", " -1 "),
    ]) {
      NodeAssert.throws(() => query(value), {
        message: "phase=response category=invalid-identity code=0",
      });
    }
  },
);

NodeTest.test(
  "uses only a DWORD PID; death observation uses that process birth rather than querying its owner",
  () => {
    for (const pid of ["123; other", 0, 0x1_0000_0000]) {
      NodeAssert.throws(() =>
        queryWindowsProcessIdentity(pid, true, () => NodeAssert.fail("must not execute")),
      );
    }
    NodeAssert.deepEqual(
      queryWindowsProcessIdentity(123, false, (args) => {
        NodeAssert.deepEqual(args, ["123", "birth"]);
        return "birth 123 123456";
      }),
      { pid: 123, started: "123456" },
    );
    NodeAssert.equal(query("absent", false), undefined);
    NodeAssert.throws(() => query("failed birth 5", false), WindowsProcessQueryError);
  },
);
