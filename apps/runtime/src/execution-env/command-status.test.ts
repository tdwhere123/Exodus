import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dispositionForRestartOrphan,
  dispositionFromLiveOutcome,
  hasExitCode,
} from "./command-status.js";

test("completed disposition carries the real exit code", () => {
  const d = dispositionFromLiveOutcome({ exitCode: 0, signal: null });
  assert.equal(d.kind, "completed");
  assert.ok(hasExitCode(d));
  assert.equal(d.exitCode, 0);
});

test("timeout and cancel dispositions do not invent an exit code", () => {
  const timed = dispositionFromLiveOutcome({
    exitCode: null,
    signal: "SIGTERM",
    timedOut: true,
  });
  assert.deepEqual(timed, { kind: "interrupted", reason: "timeout" });
  assert.equal(hasExitCode(timed), false);

  const cancelled = dispositionFromLiveOutcome({
    exitCode: null,
    signal: "SIGTERM",
    aborted: true,
  });
  assert.deepEqual(cancelled, { kind: "interrupted", reason: "cancel" });
  assert.equal(hasExitCode(cancelled), false);
});

test("restart orphan is unknown without an exit code", () => {
  const d = dispositionForRestartOrphan();
  assert.deepEqual(d, { kind: "unknown", reason: "restart_orphan" });
  assert.equal(hasExitCode(d), false);
});
