const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { stageWindowsJourneyFixture } = require("./stage-windows-journey-fixture.cjs");

const checkout = path.resolve(__dirname, "../..");

test("locked Playwright and the bundled HTTP fixture work with no checkout dependency", (t) => {
  const inputs = fs.mkdtempSync(path.join(os.tmpdir(), "exodus-windows-fixture-"));
  t.after(() => fs.rmSync(inputs, { recursive: true, force: true }));
  stageWindowsJourneyFixture(checkout, inputs);

  const script = `
    import assert from 'node:assert/strict';
    import {realpathSync} from 'node:fs';
    import {createRequire} from 'node:module';
    import {resolve} from 'node:path';
    const req = createRequire(import.meta.url);
    assert.equal(realpathSync(req.resolve('playwright-core/package.json')),
                 realpathSync(resolve('node_modules/playwright-core/package.json')));
    assert.equal(typeof req('playwright-core')._electron.launch, 'function');
    const fixture = await import('./local-model-endpoint.mjs');
    assert.deepEqual(Object.keys(fixture), ['startLocalModelEndpoint']);
    await using endpoint = await fixture.startLocalModelEndpoint({chunks:[{text:'local only'}]});
    const url = new URL(endpoint.baseUrl);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(endpoint.requestCount, 0);
    const reply = await fetch(new URL('v1/chat/completions', url), {
      method:'POST', body:JSON.stringify({model:'deterministic',messages:[]}),
      signal:AbortSignal.timeout(3000),
    });
    assert.equal(reply.status, 200);
    assert.match(await reply.text(), /local only/);
    assert.equal(endpoint.requestCount, 1);
  `;
  const entry = path.join(inputs, "preflight.mjs");
  fs.writeFileSync(entry, script);
  const child = childProcess.spawnSync(process.execPath, [entry], {
    cwd: inputs,
    env: {
      HOME: inputs,
      USERPROFILE: inputs,
      APPDATA: inputs,
      LOCALAPPDATA: inputs,
      TMP: inputs,
      TEMP: inputs,
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(child.status, 0, child.stderr);
});

test("fixture failures report a bounded class and numeric errno without leaking details", async () => {
  const { windowsJourneyFailure } = await import("./windows-journey-failure.mjs");
  assert.equal(
    windowsJourneyFailure({ code: "ERR_MODULE_NOT_FOUND", message: "private path" }),
    "category=ERR_MODULE_NOT_FOUND errno=none",
  );
  assert.equal(
    windowsJourneyFailure({ code: "EPERM", errno: -4092 }),
    "category=EPERM errno=-4092",
  );
  assert.equal(
    windowsJourneyFailure({ code: "private code", errno: "private errno" }),
    "category=unexpected errno=none",
  );
});
