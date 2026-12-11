// Run only in an isolated, credential-free macOS acceptance job after mounting an unsigned, locally built DMG.
// This checks packaged Electron and its native Persona dependencies; it does NOT test GUI, signing, or Pi inference.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@exodus/shared/HostProcess";

const [bundlePath, expectedArchitecture] = process.argv.slice(2);
NodeAssert.equal(
  HostProcess.Platform.defaultValue(),
  "darwin",
  "This probe requires native macOS.",
);
NodeAssert.ok(
  ["arm64", "x64"].includes(expectedArchitecture),
  "Pass an .app and its expected architecture.",
);
NodeAssert.equal(
  HostProcess.Architecture.defaultValue(),
  expectedArchitecture,
  "Use the native runner for this architecture.",
);
const app = NodeFS.realpathSync(bundlePath);
NodeAssert.ok(app.endsWith(".app"));
const contents = NodePath.join(app, "Contents");
const binary = NodeChildProcess.execFileSync(
  "/usr/libexec/PlistBuddy",
  ["-c", "Print :CFBundleExecutable", NodePath.join(contents, "Info.plist")],
  {
    encoding: "utf8",
    env: {},
  },
).trim();
NodeAssert.ok(binary !== "." && binary !== ".." && !binary.includes("/") && binary.length > 0);
const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-mac-native-probe-"));
const source = String.raw`
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const [archive, arch] = process.argv.slice(1);
assert.equal(process.platform, "darwin");
assert.equal(process.arch, arch);
const fromHost = createRequire(path.join(archive, "apps/server/dist/bin.mjs"));
const target = fromHost.resolve("koffi");
assert.ok(target.startsWith(archive + "/") || target.startsWith(archive + ".unpacked/"), "Koffi was not resolved from the app bundle.");
const ffi = fromHost("koffi");
const native = Object.keys(require.cache).find(key => key.endsWith(".node") && key.includes("/@koromix/koffi-darwin-" + arch + "/"));
assert.ok(native, "The packaged target architecture's Koffi addon was not loaded.");
const unpacked = native.startsWith(archive + "/") ? archive + ".unpacked/" + path.relative(archive, native) : native;
assert.ok(unpacked.startsWith(archive + ".unpacked/") && fs.statSync(unpacked).isFile(), "Loaded Koffi addon must be physically unpacked.");
const libc = ffi.load("/usr/lib/libSystem.B.dylib");
const suffix = arch === "x64" ? "$INODE64" : "";
for (const name of ["openat", "mkdirat", "linkat", "unlinkat", "fdopendir" + suffix, "readdir" + suffix, "closedir"]) libc.symbol(name);
assert.equal(libc.func("int getpid()")(), process.pid);
process.stdout.write("EXODUS_PACKAGED_PERSONA_OK:" + arch);
`;
try {
  const result = NodeChildProcess.execFileSync(
    NodePath.join(contents, "MacOS", binary),
    [
      "--no-global-search-paths",
      "--eval",
      source,
      NodePath.join(contents, "Resources", "app.asar"),
      expectedArchitecture,
    ],
    {
      cwd: home,
      timeout: 30000,
      encoding: "utf8",
      env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1" },
    },
  );
  NodeAssert.equal(result, "EXODUS_PACKAGED_PERSONA_OK:" + expectedArchitecture);
  console.log(result);
} finally {
  NodeFS.rmSync(home, { recursive: true, force: true });
}
