// @effect-diagnostics nodeBuiltinImport:off -- local filesystem checks for archived project paths.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  BackupError,
  type BackupPathRemap,
  type BackupVerifyResult,
  type MissingProjectPath,
} from "@exodus/contracts/host";
import { isNetworkPath } from "@exodus/shared/path";
import { makeProtectedPathPolicy } from "../../filesystem/protectedPath.ts";
import {
  applyPathRemaps,
  archivedDirectoryIdentity,
  canonicalArchiveDirectory,
  integrityOk,
  isAbsoluteArchivedPath,
  readProjectPaths,
} from "./snapshot.ts";

const { isWithin, protectionReason } = makeProtectedPathPolicy(NodePath);

export const rejectProtected = (candidate: string, homeDir: string) => {
  const reason = protectionReason(candidate, homeDir);
  if (reason !== undefined) throw new BackupError({ code: "PROTECTED_PATH", detail: reason });
};

export const missingProjects = async (
  databasePath: string,
  homeDir: string,
): Promise<MissingProjectPath[]> => {
  let projects: ReturnType<typeof readProjectPaths> = [];
  try {
    await NodeFSP.stat(databasePath);
    projects = readProjectPaths(databasePath);
  } catch {
    return [];
  }
  const missing: MissingProjectPath[] = [];
  for (const project of projects) {
    if (
      !NodePath.isAbsolute(project.workspaceRoot) ||
      protectionReason(project.workspaceRoot, homeDir) !== undefined
    ) {
      missing.push(project);
      continue;
    }
    try {
      if (!(await NodeFSP.stat(project.workspaceRoot)).isDirectory()) missing.push(project);
    } catch {
      missing.push(project);
    }
  }
  return missing;
};

export const validatePathRemaps = (remaps: ReadonlyArray<BackupPathRemap>, homeDir: string) => {
  for (const remap of remaps) {
    rejectProtected(remap.from, homeDir);
    rejectProtected(remap.to, homeDir);
    if (!isAbsoluteArchivedPath(remap.from) || !NodePath.isAbsolute(remap.to)) {
      throw new BackupError({
        code: "RESTORE_FAILED",
        detail: "Path remaps must be absolute paths.",
      });
    }
  }
};

const MAX_PREVIEW_PROJECTS = 500;
type RestorePreview = NonNullable<BackupVerifyResult["restorePreview"]>;
type ProjectFolder = RestorePreview["projects"][number];

const localProjectFolder = (
  path: string,
  homeDir: string,
  protectedBases: readonly string[],
  platform: NodeJS.Platform,
) => {
  const protectedPath = (candidate: string) =>
    protectionReason(candidate, homeDir) !== undefined ||
    protectedBases.some((base) => isWithin(base, candidate));
  if (
    !NodePath.isAbsolute(path) ||
    isNetworkPath(path) ||
    (platform === "win32" && !/^[a-z]:[\\/]/iu.test(path)) ||
    protectedPath(path)
  )
    return { status: "unavailable" } as const;
  const resolved = canonicalArchiveDirectory(path);
  if (resolved === null || isNetworkPath(resolved.path) || protectedPath(resolved.path))
    return { status: "unavailable" } as const;
  return { status: resolved.present ? "present" : "missing", real: resolved.path } as const;
};

export const previewProjectPaths = async (
  database: string,
  homeDir: string,
  remaps: ReadonlyArray<BackupPathRemap>,
  protectedBases: readonly string[],
  platform: NodeJS.Platform,
): Promise<RestorePreview> => {
  validatePathRemaps(remaps, homeDir);
  if (!integrityOk(database)) {
    throw new BackupError({
      code: "ARCHIVE_INVALID",
      detail: "The archived database failed its integrity check.",
    });
  }
  const archived = readProjectPaths(database);
  // Use the same remapper as offline restore, including longest-prefix precedence.
  // This database belongs to the verifier's private staging directory, not the running host.
  const missingReferences = new Map<
    string,
    NonNullable<RestorePreview["missingReferences"]>[number]
  >();
  applyPathRemaps(
    database,
    remaps,
    (value) => rejectProtected(value, homeDir),
    (kind, originalPath, targetPath, unresolved) => {
      if (!isAbsoluteArchivedPath(originalPath)) return;
      if (
        unresolved ||
        localProjectFolder(targetPath, homeDir, protectedBases, platform).status !== "present"
      )
        missingReferences.set(JSON.stringify([kind, targetPath]), {
          kind,
          originalPath,
          targetPath,
        });
    },
    (target) => localProjectFolder(target, homeDir, protectedBases, platform).status === "present",
  );
  const mapped = new Map(
    readProjectPaths(database).map((project) => [project.projectId, project.workspaceRoot]),
  );
  const rows: Array<ProjectFolder & { readonly targetKey: string }> = [];
  const originalsByTarget = new Map<string, Set<string>>();
  for (const project of archived) {
    const originalPath = project.workspaceRoot;
    const targetPath = mapped.get(project.projectId) ?? originalPath;
    const folder = localProjectFolder(targetPath, homeDir, protectedBases, platform);
    const identity = "real" in folder ? folder.real : NodePath.normalize(targetPath);
    const targetKey = platform === "win32" ? identity.toLowerCase() : identity;
    const originals = originalsByTarget.get(targetKey) ?? new Set<string>();
    originals.add(archivedDirectoryIdentity(originalPath));
    originalsByTarget.set(targetKey, originals);
    rows.push({
      projectId: project.projectId,
      originalPath,
      targetPath,
      status: folder.status,
      targetKey,
    });
  }
  const checked: ProjectFolder[] = rows.map(({ targetKey, ...project }) => ({
    ...project,
    status:
      project.status !== "unavailable" && (originalsByTarget.get(targetKey)?.size ?? 0) > 1
        ? "conflict"
        : project.status,
  }));
  // Show any installation blocker before normal rows, even past the presentation budget.
  const blocks = (row: ProjectFolder) =>
    row.status === "conflict" ||
    (row.status === "unavailable" && row.targetPath !== row.originalPath);
  checked.sort((a, b) => Number(blocks(b)) - Number(blocks(a)));
  return {
    databasePresent: true,
    missingReferences: [...missingReferences.values()].slice(0, MAX_PREVIEW_PROJECTS),
    truncated: checked.length > MAX_PREVIEW_PROJECTS,
    projects: checked.slice(0, MAX_PREVIEW_PROJECTS),
  };
};
