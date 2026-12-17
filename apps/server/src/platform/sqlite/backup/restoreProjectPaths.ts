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
import { isEnoent } from "./restoreInstall.ts";
import {
  applyPathRemaps,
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

const localProjectFolder = async (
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
  ) {
    return { status: "unavailable" } as const;
  }
  try {
    const real = await NodeFSP.realpath(path);
    if (isNetworkPath(real) || protectedPath(real)) {
      return { status: "unavailable" } as const;
    }
    return (await NodeFSP.stat(real)).isDirectory()
      ? ({ status: "present", real } as const)
      : ({ status: "unavailable" } as const);
  } catch (cause) {
    return isEnoent(cause)
      ? ({ status: "missing" } as const)
      : ({ status: "unavailable" } as const);
  }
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
  applyPathRemaps(database, remaps, (value) => rejectProtected(value, homeDir));
  const mapped = new Map(
    readProjectPaths(database).map((project) => [project.projectId, project.workspaceRoot]),
  );
  const rows: Array<ProjectFolder & { readonly targetKey: string }> = [];
  const originalsByTarget = new Map<string, Set<string>>();
  for (const project of archived.slice(0, MAX_PREVIEW_PROJECTS)) {
    const originalPath = project.workspaceRoot;
    const targetPath = mapped.get(project.projectId) ?? originalPath;
    const folder = await localProjectFolder(targetPath, homeDir, protectedBases, platform);
    const identity = "real" in folder ? folder.real : NodePath.normalize(targetPath);
    const targetKey = platform === "win32" ? identity.toLowerCase() : identity;
    const originals = originalsByTarget.get(targetKey) ?? new Set<string>();
    originals.add(originalPath);
    originalsByTarget.set(targetKey, originals);
    rows.push({
      projectId: project.projectId,
      originalPath,
      targetPath,
      status: folder.status,
      targetKey,
    });
  }
  return {
    databasePresent: true,
    truncated: archived.length > rows.length,
    projects: rows.map(({ targetKey, ...project }) => ({
      ...project,
      status:
        project.status !== "unavailable" && (originalsByTarget.get(targetKey)?.size ?? 0) > 1
          ? "conflict"
          : project.status,
    })),
  };
};
