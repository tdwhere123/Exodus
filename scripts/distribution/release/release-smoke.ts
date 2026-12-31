// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";

import { serializeUpdateManifest } from "../../lib/packaging/update-manifest.ts";

const repoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../..",
);

const workspaceRootFiles = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"] as const;

function posixRelative(from: string, to: string): string {
  return NodePath.relative(from, to).split(NodePath.sep).join("/");
}

function listPnpmWorkspaceProjectPaths(root: string): string[] {
  const output = NodeChildProcess.execFileSync("pnpm", ["list", "-r", "--depth", "-1", "--json"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parsed: unknown = JSON.parse(output);
  if (!Array.isArray(parsed)) {
    throw new Error(`pnpm list -r --depth -1 --json did not return an array from ${root}.`);
  }

  const paths: string[] = [];
  for (const project of parsed) {
    if (project === null || typeof project !== "object" || !("path" in project)) continue;
    if (typeof project.path !== "string") continue;
    paths.push(project.path);
  }
  return paths;
}

export function listReleaseSmokeWorkspaceManifests(root: string): string[] {
  const manifests: string[] = [];
  const seen = new Set<string>();
  for (const projectPath of listPnpmWorkspaceProjectPaths(root)) {
    const relativeDir = posixRelative(root, projectPath);
    if (relativeDir === "" || relativeDir === ".") continue;
    const relativePath = `${relativeDir}/package.json`;
    if (seen.has(relativePath)) continue;
    if (!NodeFS.existsSync(NodePath.join(root, relativePath))) continue;
    seen.add(relativePath);
    manifests.push(relativePath);
  }
  return manifests;
}

export function listReleaseSmokeManifestFiles(root: string): string[] {
  return [...workspaceRootFiles, ...listReleaseSmokeWorkspaceManifests(root)];
}

function copyWorkspaceManifestFixture(targetRoot: string): void {
  for (const relativePath of listReleaseSmokeManifestFiles(repoRoot)) {
    const sourcePath = NodePath.resolve(repoRoot, relativePath);
    const destinationPath = NodePath.resolve(targetRoot, relativePath);
    NodeFS.mkdirSync(NodePath.dirname(destinationPath), { recursive: true });
    NodeFS.cpSync(sourcePath, destinationPath);
  }

  // Fork tarballs that file: dependencies install from.
  const forks = "apps/web/deps";
  const source = NodePath.resolve(repoRoot, forks);
  if (NodeFS.existsSync(source)) {
    NodeFS.cpSync(source, NodePath.resolve(targetRoot, forks), { recursive: true });
  }

  const patchesDirectory = NodePath.resolve(repoRoot, "patches");
  if (NodeFS.existsSync(patchesDirectory)) {
    NodeFS.cpSync(patchesDirectory, NodePath.resolve(targetRoot, "patches"), { recursive: true });
  }
}

function writeFixtureFeed(
  targetRoot: string,
  manifest: string,
  suffixes: readonly string[],
): string {
  const directory = NodePath.join(targetRoot, "release-assets");
  NodeFS.mkdirSync(directory, { recursive: true });
  const version = "9.9.9-smoke.0";
  const files = suffixes.map((suffix) => {
    const url = `Exodus-${version}-${suffix}`;
    const bytes = Buffer.from(`smoke fixture: ${url}`);
    NodeFS.writeFileSync(NodePath.join(directory, url), bytes);
    return {
      url,
      size: bytes.length,
      sha512: NodeCrypto.createHash("sha512").update(bytes).digest("base64"),
    };
  });
  const path = NodePath.join(directory, manifest);
  NodeFS.writeFileSync(
    path,
    serializeUpdateManifest(
      {
        version,
        files,
        extras: { path: files[0]!.url, sha512: files[0]!.sha512 },
        releaseDate: "2026-03-08T10:32:14.587Z",
      },
      { platformLabel: "desktop" },
    ),
  );
  return path;
}

function writeWindowsManifestFixtures(
  targetRoot: string,
  channel: string,
  variant: "native" | "wsl2",
) {
  const suffix = variant === "wsl2" ? "wsl2-" : "";
  return {
    arm64Path: writeFixtureFeed(targetRoot, `${channel}-win-arm64.yml`, [`${suffix}arm64.exe`]),
    x64Path: writeFixtureFeed(targetRoot, `${channel}-win-x64.yml`, [`${suffix}x64.exe`]),
  };
}

function writeWindowsBuilderDebugFixtures(targetRoot: string): {
  arm64Path: string;
  x64Path: string;
} {
  const assetDirectory = NodePath.resolve(targetRoot, "release-assets");
  NodeFS.mkdirSync(assetDirectory, { recursive: true });

  const arm64Path = NodePath.resolve(assetDirectory, "builder-debug-win-arm64.yml");
  const x64Path = NodePath.resolve(assetDirectory, "builder-debug-win-x64.yml");
  const debugFixture = `arm64:
  firstOrDefaultFilePatterns:
    - '**/*'
nsis:
  script: |-
    !include "example.nsh"
`;

  NodeFS.writeFileSync(arm64Path, debugFixture);
  NodeFS.writeFileSync(x64Path, debugFixture);

  return { arm64Path, x64Path };
}
function assertContains(haystack: string, needle: string, message: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(message);
  }
}

function assertExists(path: string, message: string): void {
  if (!NodeFS.existsSync(path)) {
    throw new Error(message);
  }
}

function assertPackageVersion(path: string, version: string): void {
  const packageJson = JSON.parse(NodeFS.readFileSync(path, "utf8")) as {
    readonly version?: unknown;
  };

  if (packageJson.version !== version) {
    throw new Error(`Expected ${path} to have version ${version}.`);
  }
}

function assertMissing(path: string, message: string): void {
  if (NodeFS.existsSync(path)) {
    throw new Error(message);
  }
}

function runReleaseSmoke(): void {
  const tempRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-release-smoke-"));

  try {
    copyWorkspaceManifestFixture(tempRoot);

    NodeChildProcess.execFileSync(
      process.execPath,
      [
        NodePath.resolve(
          repoRoot,
          "scripts/distribution/release/update-release-package-versions.ts",
        ),
        "9.9.9-smoke.0",
        "--root",
        tempRoot,
      ],
      {
        cwd: repoRoot,
        stdio: "inherit",
      },
    );

    NodeChildProcess.execFileSync("vp", ["install", "--lockfile-only", "--ignore-scripts"], {
      cwd: tempRoot,
      stdio: "inherit",
    });

    const lockfile = NodeFS.readFileSync(NodePath.resolve(tempRoot, "pnpm-lock.yaml"), "utf8");
    assertContains(lockfile, "lockfileVersion:", "Expected pnpm-lock.yaml to be regenerated.");

    for (const relativePath of [
      "apps/server/package.json",
      "apps/desktop/package.json",
      "apps/web/package.json",
      "packages/contracts/package.json",
    ]) {
      assertPackageVersion(NodePath.resolve(tempRoot, relativePath), "9.9.9-smoke.0");
    }

    const previewReleaseMetadata = NodeChildProcess.execFileSync(
      process.execPath,
      [
        NodePath.resolve(repoRoot, "scripts/distribution/release/resolve-preview-release.ts"),
        "--date",
        "20260413",
        "--run-number",
        "321",
        "--sha",
        "abcdef1234567890",
        "--root",
        tempRoot,
      ],
      {
        cwd: repoRoot,
        encoding: "utf8",
      },
    );
    assertContains(
      previewReleaseMetadata,
      "version=9.9.10-preview.20260413.321",
      "Expected preview metadata to contain the derived preview version.",
    );
    assertContains(
      previewReleaseMetadata,
      "tag=v9.9.10-preview.20260413.321",
      "Expected preview metadata to contain the derived preview tag.",
    );
    assertContains(
      previewReleaseMetadata,
      "name=Exodus Preview 9.9.10-preview.20260413.321 (abcdef123456)",
      "Expected preview metadata to include the short commit SHA in the release name.",
    );

    const arm64Path = writeFixtureFeed(tempRoot, "latest-mac.yml", ["arm64.zip", "arm64.dmg"]);
    const x64Path = writeFixtureFeed(tempRoot, "latest-mac-x64.yml", ["x64.zip", "x64.dmg"]);
    writeFixtureFeed(tempRoot, "latest-linux.yml", ["x86_64.AppImage", "amd64.deb"]);
    writeFixtureFeed(tempRoot, "latest-linux-arm64.yml", ["arm64.AppImage", "arm64.deb"]);
    const { arm64Path: winArm64Path, x64Path: winX64Path } = writeWindowsManifestFixtures(
      tempRoot,
      "latest",
      "wsl2",
    );
    const mergedWindowsManifestPath = NodePath.resolve(tempRoot, "release-assets/latest.yml");
    const { arm64Path: nativeWinArm64Path, x64Path: nativeWinX64Path } =
      writeWindowsManifestFixtures(tempRoot, "latest-native", "native");
    const mergedNativeWindowsManifestPath = NodePath.resolve(
      tempRoot,
      "release-assets/latest-native.yml",
    );
    const { arm64Path: winDebugArm64Path, x64Path: winDebugX64Path } =
      writeWindowsBuilderDebugFixtures(tempRoot);
    NodeChildProcess.execFileSync(
      process.execPath,
      [
        NodePath.resolve(
          repoRoot,
          "scripts/distribution/release/merge-release-update-manifests.ts",
        ),
        NodePath.resolve(tempRoot, "release-assets"),
        "--version",
        "9.9.9-smoke.0",
      ],
      {
        cwd: repoRoot,
        stdio: "inherit",
      },
    );

    const mergedManifest = NodeFS.readFileSync(arm64Path, "utf8");
    assertContains(
      mergedManifest,
      "Exodus-9.9.9-smoke.0-arm64.zip",
      "Merged manifest is missing the arm64 asset.",
    );
    assertContains(
      mergedManifest,
      "Exodus-9.9.9-smoke.0-x64.zip",
      "Merged manifest is missing the x64 asset.",
    );
    assertMissing(x64Path, "Release smoke unexpectedly kept the x64 macOS updater manifest.");

    const mergedWindowsManifest = NodeFS.readFileSync(mergedWindowsManifestPath, "utf8");
    assertContains(
      mergedWindowsManifest,
      "Exodus-9.9.9-smoke.0-wsl2-arm64.exe",
      "Merged Windows manifest is missing the arm64 asset.",
    );
    assertContains(
      mergedWindowsManifest,
      "Exodus-9.9.9-smoke.0-wsl2-x64.exe",
      "Merged Windows manifest is missing the x64 asset.",
    );
    const mergedNativeWindowsManifest = NodeFS.readFileSync(
      mergedNativeWindowsManifestPath,
      "utf8",
    );
    assertContains(
      mergedNativeWindowsManifest,
      "Exodus-9.9.9-smoke.0-arm64.exe",
      "Merged native Windows manifest is missing the arm64 asset.",
    );
    assertContains(
      mergedNativeWindowsManifest,
      "Exodus-9.9.9-smoke.0-x64.exe",
      "Merged native Windows manifest is missing the x64 asset.",
    );
    if (
      mergedNativeWindowsManifest.includes("-wsl2-") ||
      mergedWindowsManifest.includes("Exodus-9.9.9-smoke.0-arm64.exe") ||
      mergedWindowsManifest.includes("Exodus-9.9.9-smoke.0-x64.exe")
    )
      throw new Error("A Windows updater feed contains another edition.");
    assertMissing(
      winArm64Path,
      "Windows release smoke unexpectedly kept the arm64 updater manifest.",
    );
    assertMissing(winX64Path, "Windows release smoke unexpectedly kept the x64 updater manifest.");
    assertMissing(
      nativeWinArm64Path,
      "Windows release smoke unexpectedly kept the native arm64 updater manifest.",
    );
    assertMissing(
      nativeWinX64Path,
      "Windows release smoke unexpectedly kept the native x64 updater manifest.",
    );
    assertExists(
      winDebugArm64Path,
      "Windows release smoke unexpectedly removed the arm64 builder debug fixture.",
    );
    assertExists(
      winDebugX64Path,
      "Windows release smoke unexpectedly removed the x64 builder debug fixture.",
    );

    Effect.runSync(Console.log("Release smoke checks passed."));
  } finally {
    NodeFS.rmSync(tempRoot, { recursive: true, force: true });
  }
}

const isMain =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMain) {
  runReleaseSmoke();
}
