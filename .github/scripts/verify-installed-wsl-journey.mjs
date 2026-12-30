// Drives the installed Windows desktop through the WSL2 release phases and asks
// verify-installed-wsl-backend.ps1 for an independent receipt after each phase.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

// The locked Playwright dependency belongs to the server workspace, not the checkout root.
const fromServer = NodeModule.createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
);
const { _electron } = fromServer("playwright-core");
NodeAssert.equal(typeof _electron?.launch, "function", "Playwright Electron driver unavailable");
if (process.argv.length === 3 && process.argv[2] === "--check-dependencies") {
  console.log(
    `WSL driver ready: playwright-core@${fromServer("playwright-core/package.json").version}`,
  );
  process.exit(0);
}

const { values } = NodeUtil.parseArgs({
  options: Object.fromEntries(
    [
      "candidate-installer",
      "candidate-installer-sha",
      "candidate-archive-sha",
      "replacement-installer",
      "replacement-installer-sha",
      "replacement-archive-sha",
      "product",
      "distro",
      "fixture-home",
      "work",
      "receipts",
      "witness",
    ].map((name) => [name, { type: "string" }]),
  ),
});
const v = (name) => {
  NodeAssert.ok(values[name], `missing --${name}`);
  return values[name];
};

const work = v("work");
const install = NodePath.join(work, "installed");
const executable = NodePath.join(install, "Exodus.exe");
const exodusHome = NodePath.join(work, "exodus-home");
const userData = NodePath.join(exodusHome, "userdata");
const receipts = v("receipts");
const limit = 180_000;
let stage = "wsl-journey-setup";

const sha256 = (file) =>
  NodeModule.createRequire(import.meta.url)("node:crypto")
    .createHash("sha256")
    .update(NodeFS.readFileSync(file))
    .digest("hex");

function installPackage(installer, installerSha, archiveSha) {
  NodeAssert.equal(sha256(installer), installerSha);
  const result = NodeChildProcess.spawnSync(installer, ["/S", `/D=${install}`], {
    stdio: "ignore",
    windowsVerbatimArguments: true,
    timeout: 180_000,
  });
  NodeAssert.equal(result.status, 0, "NSIS install failed");
  NodeAssert.ok(NodeFS.statSync(executable).isFile());
  const resources = NodePath.join(install, "resources");
  // The installed package must carry the WSL archive this candidate recorded.
  NodeAssert.equal(sha256(NodePath.join(resources, "wsl-runtime.tar.gz")), archiveSha);
}

function wsl(args) {
  return NodeChildProcess.spawnSync(
    NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "wsl.exe"),
    ["--distribution", v("distro"), "--exec", ...args],
    { encoding: "utf8" },
  );
}

async function waitForHost(previousPid) {
  const record = `${v("fixture-home")}/userdata/server-runtime.json`;
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    const read = wsl(["cat", record]);
    if (read.status === 0) {
      try {
        const pid = JSON.parse(read.stdout).pid;
        const alive = Number.isInteger(pid) && wsl(["test", "-e", `/proc/${pid}/exe`]).status === 0;
        if (alive && pid !== previousPid) return pid;
      } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("WSL Host did not become live");
}

function witness(phase, installerSha, archiveSha, previous) {
  const receipt = NodePath.join(receipts, `wsl-${phase}.json`);
  const args = [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-File",
    v("witness"),
    "-InstallDirectory",
    install,
    "-Distro",
    v("distro"),
    "-FixtureHome",
    v("fixture-home"),
    "-ExpectedArchiveSha",
    archiveSha,
    "-InstallerSha",
    installerSha,
    "-ProductSha",
    v("product"),
    "-Phase",
    phase,
    "-ReceiptPath",
    receipt,
  ];
  if (previous) args.push("-PreviousReceiptPath", previous);
  const result = NodeChildProcess.spawnSync("pwsh", args, { stdio: "inherit" });
  NodeAssert.equal(result.status, 0, `WSL witness failed for ${phase}`);
  return receipt;
}

async function launchAndQuit(phase, installerSha, archiveSha, previous, previousPid) {
  stage = `wsl-${phase}-launch`;
  const env = {
    ...process.env,
    EXODUS_HOME: exodusHome,
    EXODUS_TELEMETRY_ENABLED: "false",
    EXODUS_DISABLE_AUTO_UPDATE: "true",
    EXODUS_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const desktop = await _electron.launch({
    chromiumSandbox: true,
    executablePath: executable,
    cwd: work,
    env,
    timeout: limit,
  });
  let pid;
  try {
    const bundled = await desktop.evaluate(async ({ app }) => {
      await app.whenReady();
      const fs = process.getBuiltinModule("node:fs");
      const path = process.getBuiltinModule("node:path");
      return JSON.parse(fs.readFileSync(path.join(app.getAppPath(), "package.json"), "utf8"))
        .exodusWindowsWslBundled;
    });
    NodeAssert.equal(bundled, true, "installed package does not bundle the WSL runtime");
    stage = `wsl-${phase}-host`;
    pid = await waitForHost(previousPid);
    stage = `wsl-${phase}-witness`;
    witness(phase, installerSha, archiveSha, previous);
  } finally {
    await desktop.close().catch(() => {});
  }
  // The next phase must observe a fresh Host, not the previous process.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && wsl(["test", "-e", `/proc/${pid}/exe`]).status === 0) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  NodeAssert.notEqual(
    wsl(["test", "-e", `/proc/${pid}/exe`]).status,
    0,
    "WSL Host survived app quit",
  );
  return { receipt: NodePath.join(receipts, `wsl-${phase}.json`), pid };
}

try {
  NodeFS.mkdirSync(userData, { recursive: true });
  NodeFS.mkdirSync(receipts, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(userData, "desktop-settings.json"),
    JSON.stringify({ windowsBackendMode: "wsl2", wslDistro: v("distro") }),
  );

  stage = "wsl-cold-install";
  installPackage(
    v("candidate-installer"),
    v("candidate-installer-sha"),
    v("candidate-archive-sha"),
  );
  const cold = await launchAndQuit(
    "cold-install",
    v("candidate-installer-sha"),
    v("candidate-archive-sha"),
  );
  const restart = await launchAndQuit(
    "restart",
    v("candidate-installer-sha"),
    v("candidate-archive-sha"),
    cold.receipt,
    cold.pid,
  );
  stage = "wsl-same-version-replacement-install";
  NodeAssert.notEqual(v("replacement-archive-sha"), v("candidate-archive-sha"));
  installPackage(
    v("replacement-installer"),
    v("replacement-installer-sha"),
    v("replacement-archive-sha"),
  );
  await launchAndQuit(
    "same-version-replacement",
    v("replacement-installer-sha"),
    v("replacement-archive-sha"),
    restart.receipt,
    restart.pid,
  );
  console.log("PASS: WSL2 cold install, restart and same-version replacement witnessed.");
} catch (error) {
  console.error(`NOT_VERIFIED stage=${stage}`);
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
