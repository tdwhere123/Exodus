// @effect-diagnostics nodeBuiltinImport:off - Native provisioning tests inspect the actual disposable filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@exodus/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import {
  decodePiNativeSearchBundle,
  encodePiNativeSearchBundle,
  PI_NATIVE_SEARCH_DIRECTORY,
  piNativeSearchBundleFilename,
} from "@exodus/shared/piNativeSearchBundle";
import pins from "../../../../../../pins.json" with { type: "json" };
import { provisionMissingPiSearchTools } from "../../../src/server/execution/nativeSearchProvision.ts";

// This is only a synthetic PE header for deterministic identity/atomic-write tests.
// It must never be executed or mistaken for the actual release binary.
const fakePe = (marker: number) => {
  const bytes = Buffer.alloc(128, 0);
  bytes.writeUInt16LE(0x5a4d, 0);
  bytes.writeUInt32LE(64, 0x3c);
  bytes.writeUInt32LE(0x00004550, 64);
  bytes.writeUInt16LE(0x8664, 68);
  bytes.writeUInt16LE(0x20b, 88);
  bytes[127] = marker;
  return bytes;
};
const rg = fakePe(1),
  fd = fakePe(2);
const target = "win32-x64" as const;
const nativePins = pins.pi.nativeSearch;
const input = {
  rg: { bytes: rg, notices: { "LICENSE-MIT": "test notice" } },
  fd: { bytes: fd, notices: { "LICENSE-MIT": "test notice" } },
};
const fixture = async (
  run: (ctx: {
    baseDir: string;
    agentDir: string;
    hostEntry: string;
    bundleFile: string;
  }) => Promise<void>,
) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-native-search-fixture-"));
  try {
    const baseDir = NodePath.join(root, "base");
    const agentDir = NodePath.join(baseDir, "pi", "agent");
    const hostEntry = NodePath.join(root, "bin.mjs");
    const resource = NodePath.join(root, PI_NATIVE_SEARCH_DIRECTORY);
    const bundleFile = NodePath.join(resource, piNativeSearchBundleFilename(target));
    await NodeFSP.mkdir(baseDir);
    await NodeFSP.mkdir(resource);
    await NodeFSP.writeFile(bundleFile, encodePiNativeSearchBundle(target, nativePins, input));
    await run({ baseDir, agentDir, hostEntry, bundleFile });
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
};
const provision = (ctx: { baseDir: string; agentDir: string; hostEntry: string }) =>
  provisionMissingPiSearchTools({ ...ctx, platform: "win32", arch: "x64", pins: nativePins });

it("provisions two missing binaries atomically and preserves an existing regular tool", async () => {
  await fixture(async (ctx) => {
    const bin = NodePath.join(ctx.agentDir, "bin");
    await NodeFSP.mkdir(bin, { recursive: true });
    const old = fakePe(19);
    await NodeFSP.writeFile(NodePath.join(bin, "rg.exe"), old);
    const statuses = await Promise.all([provision(ctx), provision(ctx)]);
    expect(statuses).toEqual(["ready", "ready"]);
    expect(await NodeFSP.readFile(NodePath.join(bin, "rg.exe"))).toEqual(old);
    expect(await NodeFSP.readFile(NodePath.join(bin, "fd.exe"))).toEqual(fd);
    expect((await NodeFSP.readdir(bin)).sort()).toEqual(["fd.exe", "rg.exe"]);
    expect(await provision(ctx)).toBe("ready");
  });
});

it("never provisions a custom agent directory and rejects an invalid bundle before writing either bin", async () => {
  await fixture(async (ctx) => {
    const external = NodePath.join(ctx.baseDir, "external");
    expect(await provision({ ...ctx, agentDir: external })).toBe("custom-agent-dir");
    await expect(NodeFSP.stat(external)).rejects.toMatchObject({ code: "ENOENT" });
    const record = JSON.parse(await NodeFSP.readFile(ctx.bundleFile, "utf8"));
    record.tools.fd.binarySha256 = "0".repeat(64);
    await NodeFSP.writeFile(ctx.bundleFile, JSON.stringify(record));
    await expect(provision(ctx)).rejects.toThrow("SHA-256");
    expect(await NodeFSP.readdir(NodePath.join(ctx.agentDir, "bin"))).toEqual([]);
  });
});

it("checks the resource target and rejects a wrong executable architecture", () => {
  const text = encodePiNativeSearchBundle(target, nativePins, input);
  expect(decodePiNativeSearchBundle(text, target, nativePins).rg.bytes).toEqual(rg);
  expect(() => decodePiNativeSearchBundle(text, "linux-x64", nativePins)).toThrow("target");
  expect(() => encodePiNativeSearchBundle("linux-x64", nativePins, input)).toThrow(
    "protected target",
  );
});

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "does not follow a redirected default bin directory",
  async () => {
    await fixture(async (ctx) => {
      const outside = NodePath.join(ctx.baseDir, "outside");
      await NodeFSP.mkdir(outside);
      await NodeFSP.mkdir(ctx.agentDir, { recursive: true });
      await NodeFSP.symlink(outside, NodePath.join(ctx.agentDir, "bin"), "dir");
      await expect(provision(ctx)).rejects.toThrow("owned regular directory");
      expect(await NodeFSP.readdir(outside)).toEqual([]);
    });
  },
);
