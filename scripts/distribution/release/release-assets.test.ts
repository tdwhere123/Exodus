// @effect-diagnostics nodeBuiltinImport:off - Executes the release inventory CLI against temporary package fixtures.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { desktopReleaseAssets, releaseAssets } from "./release-assets.ts";

describe("release inventory", () => {
  it("selects only declared artifacts through the production inventory command and refuses an incomplete feed", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-release-inventory-"));
    try {
      for (const file of [
        "Exodus-arm64.AppImage",
        "Exodus-1.2.3-arm64.deb",
        "latest-linux-arm64.yml",
        "builder-debug.yml",
        "extra.exe",
        "latest-linux-arm64.yml.old",
      ]) {
        NodeFS.writeFileSync(NodePath.join(root, file), "fixture");
      }
      const args = [
        NodePath.join(import.meta.dirname, "release-assets.ts"),
        root,
        "1.2.3",
        "--desktop",
        "--platform",
        "linux",
        "--arch",
        "arm64",
      ];
      const complete = NodeChildProcess.spawnSync(process.execPath, args, { encoding: "utf8" });
      expect(complete.status, complete.stderr).toBe(0);
      expect(
        complete.stdout
          .trim()
          .split("\n")
          .map((file) => NodePath.basename(file)),
      ).toEqual(["Exodus-arm64.AppImage", "Exodus-1.2.3-arm64.deb", "latest-linux-arm64.yml"]);
      NodeFS.rmSync(NodePath.join(root, "latest-linux-arm64.yml"));
      const incomplete = NodeChildProcess.spawnSync(process.execPath, args, { encoding: "utf8" });
      expect(incomplete.status).not.toBe(0);
      expect(incomplete.stdout + incomplete.stderr).toContain("latest-linux-arm64.yml");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
  it("selects the exact edition through the inventory CLI and never substitutes another feed", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-win-inventory-"));
    try {
      const paths = [
        "Exodus-1.2.3-x64.exe",
        "Exodus-1.2.3-wsl2-x64.exe",
        "latest-native.yml",
        "latest.yml",
      ];
      for (const name of paths) NodeFS.writeFileSync(NodePath.join(root, name), "fixture");
      const args = [
        NodePath.join(import.meta.dirname, "release-assets.ts"),
        root,
        "1.2.3",
        "--desktop",
        "--platform",
        "win",
        "--arch",
        "x64",
      ];
      const run = (variant: "native" | "wsl2") =>
        NodeChildProcess.spawnSync(process.execPath, [...args, "--windows-variant", variant], {
          encoding: "utf8",
        });
      for (const [variant, names] of [
        ["native", [paths[0], paths[2]]],
        ["wsl2", [paths[1], paths[3]]],
      ] as const) {
        const result = run(variant);
        expect(result.status, result.stderr).toBe(0);
        expect(
          result.stdout
            .trim()
            .split("\n")
            .map((file) => NodePath.basename(file)),
        ).toEqual(names);
      }
      NodeFS.rmSync(NodePath.join(root, "latest-native.yml"));
      expect(run("native").status).not.toBe(0);
      expect(run("wsl2").status).toBe(0);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
  it("declares every supported platform and architecture without debug metadata or Intel Mac CLI", () => {
    const assets = releaseAssets("1.2.3", false);
    expect(assets.required).toContain("latest-linux.yml");
    expect(assets.required).toContain("latest-linux-arm64.yml");
    expect(assets.required).toContain("Exodus-x86_64.AppImage");
    expect(assets.required).toContain("Exodus-1.2.3-amd64.deb");
    for (const arch of ["x64", "arm64"] as const) {
      for (const variant of ["native", "wsl2"] as const) {
        const selected = desktopReleaseAssets("1.2.3", "win", arch, false, variant);
        const filename = `Exodus-1.2.3${variant === "wsl2" ? "-wsl2" : ""}-${arch}.exe`;
        expect(selected.installers).toEqual([filename]);
        expect(selected.manifests).toEqual([
          variant === "native" ? "latest-native.yml" : "latest.yml",
        ]);
        expect(assets.required).toContain(filename);
        expect(assets.optional).toContain(filename + ".blockmap");
      }
    }
    expect(assets.required).toContain("latest.yml");
    expect(assets.required).toContain("latest-native.yml");
    expect(assets.required).not.toContain("exodus-1.2.3-darwin-x64.tar.gz");
    expect([...assets.required, ...assets.optional].some((file) => /debug|\*/.test(file))).toBe(
      false,
    );
  });
  it("keeps preview installers versioned and excludes updater files", () => {
    const assets = releaseAssets("1.2.3-preview.20261226.1", true);
    expect(assets.required).toContain("Exodus-1.2.3-preview.20261226.1-x86_64.AppImage");
    for (const arch of ["x64", "arm64"]) {
      expect(assets.required).toContain(`Exodus-1.2.3-preview.20261226.1-${arch}.exe`);
      expect(assets.required).toContain(`Exodus-1.2.3-preview.20261226.1-wsl2-${arch}.exe`);
    }
    expect(assets.required.some((file) => /\.yml$/.test(file))).toBe(false);
    expect(assets.optional).toEqual([]);
    expect(desktopReleaseAssets("1.2.3", "linux", "arm64", false).manifests).toEqual([
      "latest-linux-arm64.yml",
    ]);
  });
});
