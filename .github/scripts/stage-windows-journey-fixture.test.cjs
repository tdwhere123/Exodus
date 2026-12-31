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
    assert.deepEqual(Object.keys(fixture), [
      'installedMainCardText', 'installedMainPrompt', 'installedMainRequestCount',
      'startInstalledMainTools', 'verifyInstalledMainTools',
    ]);
    assert.equal(fixture.installedMainRequestCount, 12);
    await using endpoint = await fixture.startInstalledMainTools('local only');
    const url = new URL(endpoint.baseUrl);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(endpoint.requestCount, 0);
    for (let i = 0; i < fixture.installedMainRequestCount; i++) {
      const reply = await fetch(new URL('v1/chat/completions', url), {
        method:'POST', body:JSON.stringify({model:'deterministic',messages:[]}),
        signal:AbortSignal.timeout(3000),
      });
      assert.equal(reply.status, 200);
      const body = await reply.text();
      if (i === 0) assert.match(body, /exodus_history_search/);
      if (i === 7) assert.ok(body.includes(fixture.installedMainCardText));
      if (i === 8) assert.match(body, /native-search-write/);
      if (i === 9) assert.match(body, /native-search-grep/);
      if (i === 10) assert.match(body, /native-search-find/);
      if (i === 11) assert.match(body, /local only/);
    }
    assert.equal(endpoint.requestCount, fixture.installedMainRequestCount);
    assert.throws(() => fixture.verifyInstalledMainTools(endpoint, 'windows', 'x64'));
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
  const { windowsJourneyFailure } = await import("./windows-journey-receipt.mjs");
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

async function receiptFixture(source) {
  const module = require("node:url").pathToFileURL(
    path.join(__dirname, "windows-journey-receipt.mjs"),
  );
  const run = childProcess.spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {createWindowsJourneyReporter} from ${JSON.stringify(module.href)};
      const receipt=createWindowsJourneyReporter();
      ${source}`,
    ],
    { encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(run.signal, null);
  assert.equal(run.error, undefined);
  return run;
}

// This controlled receipt fixture exercises the *protocol*, not Windows/Electron.
const receiptJourney = `
  receipt.enter("windows-supervisor-gate");
  receipt.enter("standard-user-token-whoami-groups");
  receipt.emit("WINDOWS_WITNESS_TOKEN_SHAPE users=true interactive=true medium=true forbidden=false");
  receipt.enter("windows-fixture-config");
  receipt.emit("WINDOWS_WITNESS_FIXTURE preflight=ready");
  receipt.enter("windows-nsis-per-user-install");
  receipt.emit("WINDOWS_WITNESS_NSIS_RESULT outcome=ok status=0 errno=none elapsedMs=78000");
  receipt.enter("windows-nsis-native-payload");
  for(let boot=1;boot<=3;boot++){
    receipt.enter("windows-installed-launch",boot);
    for(const stage of ["windows-installed-launcher-owner","windows-installed-browser-owner","windows-native-host-process","windows-renderer-os-sandbox"]) receipt.enter(stage);
    if(boot===2){
      receipt.enter("windows-first-tool-card");
      receipt.enter("windows-first-model-receipt");
      receipt.enter("windows-first-history-receipt");
    }
    if(boot===3){
      receipt.enter("windows-reopen-tool-card");
      receipt.enter("windows-persisted-reopen");
    }
    for(const stage of ["windows-normal-browser-watch","windows-normal-quit","windows-normal-browser-exit","windows-normal-launcher-exit","windows-owned-host-exit","windows-normal-quit-complete"]) receipt.enter(stage);
    if(boot===1) receipt.enter("windows-seed-unbound-main");
  }
  receipt.enter("windows-fixture-disposal");
`;

test("only a single consistent complete receipt and OS exit admits the installed journey", async () => {
  const { parseWindowsJourneyReceipt, windowsJourneyPass } =
    await import("./windows-journey-receipt.mjs");
  const { stdout, stderr, status } = await receiptFixture(
    receiptJourney +
      `
    receipt.enter("windows-journey-complete");
    receipt.complete(9);
  `,
  );
  assert.equal(status, 0);
  assert.equal(parseWindowsJourneyReceipt(stdout, stderr, status).ok, true);
  for (const [out, err, code] of [
    [stdout, stderr, 1],
    [stdout, stderr, "timeout"],
    [stdout, stderr, "unknown"],
    ["", stderr, 0],
    [stdout + windowsJourneyPass + "\n", stderr, 0],
    [stdout, stderr.replace(/^WINDOWS_WITNESS_COMPLETE.*\n/m, ""), 0],
    [stdout, stderr.replace("fixtureRequests=9", "fixtureRequests=1"), 0],
    [stdout, stderr.replace("windows-first-tool-card", "windows-first-reply"), 0],
    [stdout, stderr.replace("windows-reopen-tool-card", "windows-reopen-bot"), 0],
    [stdout, stderr.replace(/^WINDOWS_WITNESS_EXIT.*\n/m, ""), 0],
    [stdout, stderr + "WINDOWS_WITNESS_EXIT code=0 boot=3 stage=windows-journey-complete\n", 0],
    [
      stdout,
      stderr + "WINDOWS_WITNESS_COMPLETE boot=3 stage=windows-journey-complete fixtureRequests=9\n",
      0,
    ],
    [stdout, stderr.replace("code=0 boot=3", "code=1 boot=3"), 0],
    [
      stdout,
      stderr.replace(
        "boot=2 stage=windows-first-model-receipt",
        "boot=2 stage=windows-open-first-bot",
      ),
      0,
    ],
    [
      stdout,
      stderr.replace("boot=3 stage=windows-fixture-disposal", "boot=3 stage=windows-reopen-bot"),
      0,
    ],
    [
      stdout,
      stderr.replace(
        "boot=1 stage=windows-normal-quit-complete",
        "boot=1 stage=windows-owned-host-exit",
      ),
      0,
    ],
    [stdout, stderr + "NOT_VERIFIED stage=windows-journey-complete fixtureRequests=1\n", 0],
    [stdout, stderr + "WINDOWS_WITNESS_FATAL secret unknown\n", 0],
    [stdout, stderr.replace("forbidden=false", "forbidden=true"), 0],
    [stdout, stderr.replace("outcome=ok status=0", "outcome=exit status=1"), 0],
    [windowsJourneyPass, "", 0],
  ]) {
    const parsed = parseWindowsJourneyReceipt(out, err, code);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.records.some((line) => line.startsWith("WINDOWS_WITNESS_CHILD_RESULT")));
    assert.ok(parsed.records.every((line) => !line.includes("secret unknown")));
  }
});

test("a rejected event callback outside the main await emits the actual fatal stage without recovering", async () => {
  const { parseWindowsJourneyReceipt } = await import("./windows-journey-receipt.mjs");
  const run = await receiptFixture(`
    const {EventEmitter} = await import("node:events");
    const emitter = new EventEmitter();
    receipt.enter("windows-installed-launch",1);
    emitter.on("fatal",async()=>{throw new Error("private stack contents");});
    try {
      emitter.emit("fatal");
      await new Promise((resolve)=>setTimeout(resolve,100));
      receipt.enter("windows-journey-complete");
    } catch (error) {
      receipt.fail(error,0);
    }
  `);
  assert.equal(run.status, 1);
  assert.ok(!run.stderr.includes("NOT_VERIFIED stage=")); // outside main catch
  const parsed = parseWindowsJourneyReceipt(run.stdout, run.stderr, run.status);
  assert.equal(parsed.ok, false);
  assert.ok(
    parsed.records.some((line) =>
      line.startsWith(
        "WINDOWS_WITNESS_FATAL origin=unhandledRejection boot=1 stage=windows-installed-launch",
      ),
    ),
  );
  assert.ok(parsed.records.every((line) => !line.includes("private stack contents")));
});

test("cleanup failure and early process termination never produce verified evidence", async () => {
  const { parseWindowsJourneyReceipt } = await import("./windows-journey-receipt.mjs");
  const cleanup = await receiptFixture(
    receiptJourney +
      `
    try { await Promise.reject(Object.assign(new Error("private cleanup error"),{code:"EIO"})); }
    catch(error){receipt.fail(error,1);}
  `,
  );
  const result = parseWindowsJourneyReceipt(cleanup.stdout, cleanup.stderr, cleanup.status);
  assert.equal(cleanup.status, 1);
  assert.equal(result.ok, false);
  assert.ok(
    result.records.includes("NOT_VERIFIED stage=windows-fixture-disposal fixtureRequests=1"),
  );
  assert.ok(result.records.every((line) => !line.includes("private cleanup error")));
  const exited = await receiptFixture(`
    receipt.enter("windows-installed-launch",1);
    process.exit(9);
  `);
  assert.equal(exited.status, 9);
  const terminated = parseWindowsJourneyReceipt(exited.stdout, exited.stderr, exited.status);
  assert.equal(terminated.ok, false);
  assert.ok(terminated.records.includes("WINDOWS_WITNESS_CHILD_RESULT code=9 outcome=failed"));
  assert.ok(
    terminated.records.includes(
      "NOT_VERIFIED stage=windows-installed-launch fixtureRequests=unknown",
    ),
  );
});

test("the actual receipt CLI rejects contradictory OS status and keeps raw child logs private", async (t) => {
  const { stdout, stderr, status } = await receiptFixture(
    receiptJourney +
      `
    receipt.enter("windows-journey-complete");
    receipt.complete(9);
  `,
  );
  assert.equal(status, 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exodus-receipt-contract-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, "stdout");
  const err = path.join(dir, "stderr");
  fs.writeFileSync(out, stdout);
  fs.writeFileSync(err, stderr + "private diagnostic line\n");
  const parse = (exit) =>
    childProcess.spawnSync(
      process.execPath,
      [path.join(__dirname, "windows-journey-receipt.mjs"), out, err, exit],
      { encoding: "utf8", timeout: 10_000 },
    );
  const success = parse("0");
  assert.equal(success.status, 0);
  assert.match(success.stdout, /WINDOWS_WITNESS_CHILD_RESULT code=0 outcome=verified/);
  const unknown = parse("unknown");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stdout, /WINDOWS_WITNESS_CHILD_RESULT code=unknown outcome=failed/);
  assert.match(unknown.stdout, /WINDOWS_WITNESS_LAST stage=windows-journey-complete/);
  const rejected = parse("-1073741819");
  assert.equal(rejected.status, 1);
  assert.match(rejected.stdout, /WINDOWS_WITNESS_CHILD_RESULT code=-1073741819 outcome=failed/);
  fs.rmSync(err);
  const missing = parse("1");
  assert.equal(missing.status, 2);
  assert.match(missing.stdout, /category=unreadable-receipt/);
  assert.ok(
    [success, rejected, missing].every((r) => !r.stdout.includes("private diagnostic line")),
  );
});

test("missing Windows exit status still yields the safe last-stage evidence without accepting zero", async () => {
  const { parseWindowsJourneyReceipt } = await import("./windows-journey-receipt.mjs");
  const child = await receiptFixture(`
    receipt.enter("windows-supervisor-gate");
    process.exit(0);
  `);
  assert.equal(child.status, 0);
  const result = parseWindowsJourneyReceipt(child.stdout, child.stderr, "unknown");
  assert.equal(result.ok, false);
  assert.ok(
    result.records.some((line) =>
      line.startsWith("WINDOWS_WITNESS_LAST stage=windows-supervisor-gate boot=0"),
    ),
  );
  assert.ok(result.records.includes("WINDOWS_WITNESS_CHILD_RESULT code=unknown outcome=failed"));
  assert.ok(
    result.records.includes(
      "WINDOWS_WITNESS_REASON stage=windows-standard-user-receipt category=exit-unavailable",
    ),
  );
});

test("supervisor probe receipts cannot count as installed acceptance, including exit zero", async () => {
  const { parseWindowsJourneyReceipt } = await import("./windows-journey-receipt.mjs");
  for (const [mode, code, nativeExit] of [
    ["probe-zero", 0, 0],
    ["probe-nonzero", 17, 17],
    ["probe-timeout", 23, "timeout"],
  ]) {
    const child = await receiptFixture(`
      receipt.enter("windows-supervisor-gate");
      receipt.enter("standard-user-token-whoami-groups");
      receipt.emit("WINDOWS_WITNESS_TOKEN_SHAPE users=true interactive=true medium=true forbidden=false");
      receipt.enter("windows-supervisor-probe");
      receipt.emit("WINDOWS_WITNESS_SUPERVISOR_PROBE mode=${mode}");
      process.exit(${code});
    `);
    assert.equal(child.status, code);
    const result = parseWindowsJourneyReceipt(child.stdout, child.stderr, nativeExit);
    assert.equal(result.ok, false);
    assert.ok(
      result.records.some((line) =>
        line.startsWith("WINDOWS_WITNESS_LAST stage=windows-supervisor-probe boot=0"),
      ),
    );
    assert.ok(
      result.records.includes(
        `WINDOWS_WITNESS_CHILD_RESULT code=${nativeExit} outcome=${nativeExit === "timeout" ? "timeout" : "failed"}`,
      ),
    );
  }
});
