// Test-only renderer witness, matching .github/scripts/verify-installed-linux-journey.mjs.
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodePerfHooks from "node:perf_hooks";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeURL from "node:url";

const disabledSandbox = [
  "no-sandbox",
  "disable-setuid-sandbox",
  "disable-seccomp-filter-sandbox",
  "disable-namespace-sandbox",
  "disable-gpu-sandbox",
];

async function identity(pid) {
  const raw = await NodeFSP.readFile(`/proc/${pid}/stat`, "utf8");
  const end = raw.lastIndexOf(") ");
  NodeAssert.ok(end >= 0);
  const fields = raw.slice(end + 2).split(" ");
  NodeAssert.match(fields[19] ?? "", /^\d+$/);
  const parent = Number(fields[1]);
  NodeAssert.ok(Number.isSafeInteger(parent) && parent >= 0);
  return { parent, start: fields[19] };
}

async function descendsFrom(pid, root) {
  for (let depth = 0; depth < 32 && pid > 1; depth++) {
    if (pid === root) return true;
    pid = (await identity(pid)).parent;
  }
  return false;
}

function isInstalledApplicationUrl(value) {
  try {
    const url = new NodeURL.URL(value);
    return url.protocol === "exodus:" && url.host === "app" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function waitForInstalledBenchmarkWindow(app, timeoutMs) {
  const { performance } = NodePerfHooks;
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const child = app.process();
    if (child.exitCode !== null || child.signalCode !== null)
      throw Error("Installed Electron exited before a real window");
    // Electron may create a data: connecting splash first. Never time or attest that page.
    const windows = app
      .windows()
      .filter((page) => !page.isClosed() && isInstalledApplicationUrl(page.url()));
    if (windows.length > 1) throw Error("Expected one installed application window");
    if (windows.length === 1) return windows[0];
    const remaining = deadline - performance.now();
    if (remaining > 0) await NodeTimersPromises.setTimeout(Math.min(20, remaining));
  }
  throw Error("Installed application window deadline exceeded");
}

export async function verifyInstalledBenchmarkRenderer({ app, page, executable }) {
  const loaded = page.url();
  NodeAssert.ok(isInstalledApplicationUrl(loaded));
  NodeAssert.ok(!page.isClosed() && app.windows().includes(page));
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });

  const packageState = await app.evaluate(
    ({ app: running }, switches) => ({
      packaged: running.isPackaged,
      executable: process.execPath,
      weakening: switches.some((key) => running.commandLine.hasSwitch(key)),
    }),
    disabledSandbox,
  );
  NodeAssert.deepEqual(packageState, { packaged: true, executable, weakening: false });

  const window = await app.browserWindow(page);
  const renderer = await window.evaluate((win, expected) => {
    const preferences = win.webContents.getLastWebPreferences();
    return {
      pid: win.webContents.getOSProcessId(),
      trusted:
        win.webContents.getURL() === expected &&
        !win.webContents.isCrashed() &&
        preferences.sandbox === true &&
        preferences.contextIsolation === true &&
        preferences.nodeIntegration !== true,
    };
  }, loaded);
  const main = app.process().pid;
  const pid = renderer.pid;
  NodeAssert.ok(renderer.trusted && Number.isSafeInteger(pid) && pid > 1 && pid !== main);
  NodeAssert.ok(Number.isSafeInteger(main) && main > 1);
  const role = await app.evaluate(({ app: running }, pid) => {
    const matches = running.getAppMetrics().filter((metric) => metric.pid === pid);
    return { count: matches.length, tab: matches[0]?.type === "Tab" };
  }, pid);
  NodeAssert.deepEqual(role, { count: 1, tab: true });

  const before = await identity(pid);
  NodeAssert.ok(await descendsFrom(pid, main));
  const argv = (await NodeFSP.readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0").filter(Boolean);
  // Linux zygote may flatten the process title. Electron's exact PID/Tab is the role witness.
  NodeAssert.ok(argv.length > 0);
  const tokens = argv.length === 1 && /\s/.test(argv[0]) ? argv[0].split(/\s+/) : argv;
  NodeAssert.ok(
    !disabledSandbox.some((key) =>
      tokens.some((arg) => arg === `--${key}` || arg.startsWith(`--${key}=`)),
    ),
  );
  const status = await NodeFSP.readFile(`/proc/${pid}/status`, "utf8");
  NodeAssert.match(status, /^NoNewPrivs:[ \t]*1$/m);
  NodeAssert.match(status, /^Seccomp:[ \t]*2$/m);
  NodeAssert.deepEqual(await identity(pid), before);
  NodeAssert.ok(!page.isClosed() && app.windows().includes(page));
  NodeAssert.ok(
    await window.evaluate(
      (win, expected) =>
        win.webContents.getOSProcessId() === expected.pid &&
        win.webContents.getURL() === expected.url &&
        !win.webContents.isCrashed(),
      { pid, url: loaded },
    ),
  );
}
