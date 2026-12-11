// Run only in an isolated, credential-free macOS acceptance job after mounting an unsigned, locally built DMG.
// This checks packaged Electron and its native Persona dependencies; it does NOT test GUI, signing, or Pi inference.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [bundlePath, expectedArchitecture] = process.argv.slice(2);
assert.equal(process.platform, "darwin", "This probe requires native macOS.");
assert.ok(
  ["arm64", "x64"].includes(expectedArchitecture),
  "Pass an .app and its expected architecture.",
);
assert.equal(process.arch, expectedArchitecture, "Use the native runner for this architecture.");
const app = realpathSync(bundlePath);
assert.ok(app.endsWith(".app"));
const contents = path.join(app, "Contents");
const binary = execFileSync(
  "/usr/libexec/PlistBuddy",
  ["-c", "Print :CFBundleExecutable", path.join(contents, "Info.plist")],
  {
    encoding: "utf8",
    env: {},
  },
).trim();
assert.ok(binary !== "." && binary !== ".." && !binary.includes("/") && binary.length > 0);
const home = mkdtempSync(path.join(tmpdir(), "exodus-mac-native-probe-"));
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
  const result = execFileSync(
    path.join(contents, "MacOS", binary),
    [
      "--no-global-search-paths",
      "--eval",
      source,
      path.join(contents, "Resources", "app.asar"),
      expectedArchitecture,
    ],
    {
      cwd: home,
      timeout: 30000,
      encoding: "utf8",
      env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1" },
    },
  );
  assert.equal(result, "EXODUS_PACKAGED_PERSONA_OK:" + expectedArchitecture);
  console.log(result);
} finally {
  rmSync(home, { recursive: true, force: true });
}
