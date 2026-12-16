// @effect-diagnostics nodeBuiltinImport:off -- backup selection walks the Exodus home directly.
import { sessionSigningKeyName } from "../../identity/ServerEnvironmentTag.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { BackupError } from "@exodus/contracts/host";

import { PROTECTED_HOME_NAMES, makeProtectedPathPolicy } from "../../filesystem/protectedPath.ts";
import { isEnoent } from "./restoreInstall.ts";

const { isWithin, protectionReason } = makeProtectedPathPolicy(NodePath);

export interface BackupExclusionRecord {
  readonly pattern: string;
  readonly reason: string;
}

export interface PlannedFile {
  readonly relativePath: string;
  readonly sourcePath: string;
}

const ALWAYS_EXCLUSIONS: ReadonlyArray<BackupExclusionRecord> = [
  { pattern: `userdata/secrets/${sessionSigningKeyName}.bin`, reason: "host-session-signing-key" },
  { pattern: "userdata/secrets/*.bin", reason: "default-excluded-secret" },
  { pattern: "pi/agent/auth.json", reason: "default-excluded-credential" },
  { pattern: "userdata/logs/**", reason: "runtime-log" },
  { pattern: "userdata/server-runtime.json", reason: "runtime-lock" },
  { pattern: "userdata/server-owner.sqlite", reason: "runtime-lock" },
  { pattern: "caches/**", reason: "cache" },
  { pattern: "worktrees/**", reason: "checkout" },
  { pattern: "runtime/**", reason: "restore-working-state" },
  { pattern: ".env", reason: "environment-secret" },
];

const includeDirectories = (includePiAgent: boolean) => [
  "documents",
  "userdata/persona",
  "userdata/attachments",
  "userdata/avatars",
  "userdata/themes",
  "workflows",
  ...(includePiAgent ? ["pi/agent/sessions"] : []),
];

const includeFiles = (includePiAgent: boolean) => [
  "userdata/settings.json",
  "userdata/keybindings.json",
  ...(includePiAgent ? ["pi/agent/models.json"] : []),
];

const isEnvFile = (name: string) => name === ".env" || name.startsWith(".env.");

const isSecretBin = (relativePath: string) =>
  relativePath.startsWith("userdata/secrets/") && relativePath.endsWith(".bin");

const isAuthJson = (relativePath: string) => relativePath === "pi/agent/auth.json";

export const assertHomeIsSafe = (baseDir: string, homeDir: string) => {
  const resolved = NodePath.resolve(baseDir);
  const reason = protectionReason(resolved, homeDir);
  if (reason !== undefined) return reason;
  if (PROTECTED_HOME_NAMES.some((name) => NodePath.basename(resolved) === name)) {
    return "The Exodus home uses a protected directory name.";
  }
  return undefined;
};

const walk = async (
  directory: string,
  relativeDirectory: string,
  files: PlannedFile[],
  exclusions: BackupExclusionRecord[],
  homeDir: string,
  baseDir: string,
) => {
  const entries = await NodeFSP.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const relativePath = `${relativeDirectory}/${entry.name}`;
    const sourcePath = NodePath.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      exclusions.push({ pattern: relativePath, reason: "symlink" });
      continue;
    }
    if (isEnvFile(entry.name) || isSecretBin(relativePath) || isAuthJson(relativePath)) {
      exclusions.push({
        pattern: relativePath,
        reason: isEnvFile(entry.name) ? "environment-secret" : "default-excluded-secret",
      });
      continue;
    }
    if (
      protectionReason(sourcePath, homeDir) !== undefined ||
      !isWithin(baseDir, NodePath.resolve(sourcePath))
    ) {
      exclusions.push({ pattern: relativePath, reason: "protected-path" });
      continue;
    }
    if (entry.isDirectory()) {
      await walk(sourcePath, relativePath, files, exclusions, homeDir, baseDir);
      continue;
    }
    if (entry.isFile()) files.push({ relativePath, sourcePath });
  }
};

export const planBackupFiles = async (input: {
  readonly baseDir: string;
  readonly homeDir: string;
  readonly includePiAgent: boolean;
  readonly includeSecrets: boolean;
}) => {
  const files: PlannedFile[] = [];
  const secrets: PlannedFile[] = [];
  const exclusions: BackupExclusionRecord[] = [...ALWAYS_EXCLUSIONS];
  if (!input.includePiAgent) {
    exclusions.push({ pattern: "pi/agent/sessions/**", reason: "optional-pi-agent" });
    exclusions.push({ pattern: "pi/agent/models.json", reason: "optional-pi-agent" });
  }
  for (const relativePath of includeFiles(input.includePiAgent)) {
    const sourcePath = NodePath.join(input.baseDir, relativePath);
    try {
      const info = await NodeFSP.lstat(sourcePath);
      if (info.isSymbolicLink()) {
        exclusions.push({ pattern: relativePath, reason: "symlink" });
        continue;
      }
      if (info.isFile()) files.push({ relativePath, sourcePath });
    } catch {
      // Optional files are absent on a new home.
    }
  }
  for (const relativeDirectory of includeDirectories(input.includePiAgent)) {
    const directory = NodePath.join(input.baseDir, relativeDirectory);
    // A root may not exist until the first save. Once present, never silently omit its files.
    let info;
    try {
      info = await NodeFSP.lstat(directory);
    } catch (cause) {
      if (isEnoent(cause)) continue;
      throw cause;
    }
    if (info.isSymbolicLink()) {
      throw new BackupError({
        code: "PROTECTED_PATH",
        detail: `The backup directory ${relativeDirectory} is a symlink.`,
      });
    }
    await walk(
      directory,
      relativeDirectory,
      files,
      exclusions,
      input.homeDir,
      NodePath.resolve(input.baseDir),
    );
  }
  const secretDirectory = NodePath.join(input.baseDir, "userdata", "secrets");
  try {
    const entries = await NodeFSP.readdir(secretDirectory, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith(".bin")) continue;
      if (entry.name === `${sessionSigningKeyName}.bin`) continue;
      secrets.push({
        relativePath: `userdata/secrets/${entry.name}`,
        sourcePath: NodePath.join(secretDirectory, entry.name),
      });
    }
  } catch {
    // No secrets directory.
  }
  const authPath = NodePath.join(input.baseDir, "pi", "agent", "auth.json");
  try {
    const info = await NodeFSP.lstat(authPath);
    if (info.isFile() && !info.isSymbolicLink()) {
      secrets.push({ relativePath: "pi/agent/auth.json", sourcePath: authPath });
    }
  } catch {
    // auth.json is absent.
  }
  if (input.includeSecrets) {
    for (const secret of secrets) {
      const index = exclusions.findIndex(
        (item) =>
          item.pattern === secret.relativePath ||
          (item.pattern.endsWith("*.bin") && secret.relativePath.endsWith(".bin")),
      );
      if (index >= 0 && exclusions[index]?.reason === "default-excluded-secret") {
        exclusions[index] = {
          pattern: exclusions[index]!.pattern,
          reason: "encrypted-credential-package",
        };
      }
    }
  }
  return { files, secrets, exclusions };
};
