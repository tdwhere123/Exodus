import assert from "node:assert/strict";
import { test } from "node:test";
import { probeIsolation } from "./isolation.js";

test("probeIsolation on linux reports degraded without claiming kernel sandbox", () => {
  const probe = probeIsolation("linux");
  assert.equal(probe.isolationLevel, "degraded");
  assert.equal(probe.capabilities.pathGate, true);
  assert.equal(probe.capabilities.processGroup, true);
  assert.equal(probe.capabilities.envScrub, true);
  assert.equal(probe.capabilities.userNamespace, false);
  assert.equal(probe.capabilities.seccomp, false);
  assert.equal(probe.capabilities.bubblewrap, false);
  assert.ok(probe.reasons.length > 0);
  assert.ok(!probe.reasons.some((r) => /full isolation|fully isolated/i.test(r)));
});

test("probeIsolation on win32 is unsupported and does not claim path gate isolation", () => {
  const probe = probeIsolation("win32");
  assert.equal(probe.isolationLevel, "unsupported");
  assert.equal(probe.capabilities.pathGate, false);
  assert.equal(probe.capabilities.bubblewrap, false);
});

test("probeIsolation on darwin is unsupported", () => {
  const probe = probeIsolation("darwin");
  assert.equal(probe.isolationLevel, "unsupported");
});
