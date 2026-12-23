import {
  PROJECT_TRACKED_FOLDERS_MAX,
  type ProjectTrackedFolder,
} from "@exodus/contracts/workspace";
import { expandHomePath } from "@exodus/provider-core/server/pathExpansion";
import * as HostProcess from "@exodus/shared/HostProcess";
import { canonicalStatePath, isPathWithin, RELEASE_HOME_NAME } from "@exodus/shared/devHome";
import { isWslSharePath } from "@exodus/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { ServerConfig } from "../../../platform/config/ServerConfig.ts";

export interface ProjectWorkspaceAdmissionOptions {
  /**
   * Internal server-only opt-in for ManagedProjectFolders' controlled scratch workspace
   * (`<baseDir>/scratch` or `<home>/<RELEASE_HOME_NAME>/no-project/<scope>`).
   * Never set from external RPC or user input.
   */
  readonly allowManagedScratchRoot?: boolean | undefined;
  /**
   * Internal server-only opt-in for ManagedProjectFolders' controlled named-project
   * creation under <baseDir>/projects/<child>. Never expose this to external RPC callers.
   */
  readonly allowManagedNamedProject?: boolean | undefined;
}

/**
 * Internal server-only fiber opt-in set exclusively by ManagedProjectFolders.createNamedProject
 * when registering its freshly claimed <baseDir>/projects/<child> folder via ProjectService.create.
 */
export class AllowManagedNamedProject extends Context.Reference<boolean>(
  "@exodus/server/workspace/project/store/projectWorkspaceAdmission/AllowManagedNamedProject",
  { defaultValue: () => false },
) {}

const isStrictChildOf = (path: Path.Path, parent: string, candidate: string) =>
  candidate !== parent && isPathWithin(path, parent, candidate);

/** Intake only: existing project records are not rescanned or removed by this policy. */
export const projectWorkspaceRejection = Effect.fn("ProjectWorkspaceAdmission.check")(function* (
  workspaceRoot: string,
  options?: ProjectWorkspaceAdmissionOptions,
) {
  const input = workspaceRoot.trim();
  // Git for Windows can't trust the distro's index. Reject before statting that share.
  if (isWslSharePath(input) && (yield* HostProcess.isWindows)) {
    return `${input} is inside WSL. Add it to the WSL backend instead of the Windows one.`;
  }

  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const legacy = path.resolve(home, ".t3");
  const target = path.resolve(expandHomePath(input, home));
  const blockedLegacy = "Select a workspace outside the legacy T3 data directory.";
  const blockedExodus = "Select a workspace outside Exodus data directories.";

  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const containerExodusRoots = [
    path.resolve(home, ".exodus"),
    path.resolve(home, RELEASE_HOME_NAME),
    ...(config === undefined ? [] : [path.resolve(config.baseDir)]),
  ];
  const sensitiveExodusRoots =
    config === undefined
      ? []
      : [
          path.resolve(config.stateDir),
          path.resolve(config.secretsDir),
          path.resolve(config.workflowsDir),
          path.resolve(config.baseDir, "pi", "agent"),
          path.resolve(config.baseDir, "pi-agent"),
        ];
  const exodusRoots = [...containerExodusRoots, ...sensitiveExodusRoots];

  const overlaps = (protectedRoot: string, candidate: string) =>
    isPathWithin(path, protectedRoot, candidate) || isPathWithin(path, candidate, protectedRoot);

  const managedProjectsRoot =
    options?.allowManagedNamedProject === true && config !== undefined
      ? path.resolve(config.baseDir, "projects")
      : undefined;
  const canonicalManagedProjectsRoot =
    managedProjectsRoot === undefined
      ? undefined
      : yield* canonicalStatePath(managedProjectsRoot).pipe(
          Effect.orElseSucceed(() => managedProjectsRoot),
        );
  const matchesManagedNamedProjectInput =
    managedProjectsRoot !== undefined && isStrictChildOf(path, managedProjectsRoot, target);

  const managedScratchRoot =
    options?.allowManagedScratchRoot === true && config !== undefined
      ? path.resolve(config.baseDir, "scratch")
      : undefined;
  const canonicalManagedScratchRoot =
    managedScratchRoot === undefined
      ? undefined
      : yield* canonicalStatePath(managedScratchRoot).pipe(
          Effect.orElseSucceed(() => managedScratchRoot),
        );
  const privateNoProjectRoot =
    options?.allowManagedScratchRoot === true
      ? path.resolve(home, RELEASE_HOME_NAME, "no-project")
      : undefined;
  const canonicalPrivateNoProjectRoot =
    privateNoProjectRoot === undefined
      ? undefined
      : yield* canonicalStatePath(privateNoProjectRoot).pipe(
          Effect.orElseSucceed(() => privateNoProjectRoot),
        );
  const matchesManagedScratchInput =
    (managedScratchRoot !== undefined &&
      (target === managedScratchRoot || target === canonicalManagedScratchRoot)) ||
    (privateNoProjectRoot !== undefined &&
      path.dirname(target) === privateNoProjectRoot &&
      path.basename(target).length > 0);
  const matchesManagedWorkspaceInput =
    matchesManagedScratchInput || matchesManagedNamedProjectInput;

  if (isPathWithin(path, legacy, target)) return blockedLegacy;
  if (matchesManagedWorkspaceInput) {
    if (sensitiveExodusRoots.some((root) => overlaps(root, target))) return blockedExodus;
  } else {
    if (exodusRoots.some((root) => overlaps(root, target))) return blockedExodus;
  }
  if (isPathWithin(path, target, legacy)) return blockedLegacy;

  // Resolve existing ancestors as well: createIfMissing may follow an alias before a project exists.
  const canonicalTarget = yield* canonicalStatePath(target).pipe(Effect.option);
  if (Option.isNone(canonicalTarget)) {
    return "Could not verify that this workspace is outside protected data directories.";
  }
  const canonicalLegacy = yield* canonicalStatePath(legacy).pipe(
    Effect.orElseSucceed(() => legacy),
  );
  if (isPathWithin(path, canonicalLegacy, canonicalTarget.value)) return blockedLegacy;

  const canonicalSensitiveRoots = yield* Effect.forEach(sensitiveExodusRoots, (root) =>
    canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
  );
  if (canonicalSensitiveRoots.some((root) => overlaps(root, canonicalTarget.value))) {
    return blockedExodus;
  }

  const canonicalContainerRoots = yield* Effect.forEach(containerExodusRoots, (root) =>
    canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
  );
  const allowedAsManagedScratch =
    matchesManagedScratchInput &&
    !canonicalContainerRoots.some((root) => canonicalTarget.value === root) &&
    ((canonicalManagedScratchRoot !== undefined &&
      canonicalTarget.value === canonicalManagedScratchRoot) ||
      (canonicalPrivateNoProjectRoot !== undefined &&
        path.dirname(canonicalTarget.value) === canonicalPrivateNoProjectRoot &&
        path.basename(canonicalTarget.value).length > 0));
  const allowedAsManagedNamedProject =
    matchesManagedNamedProjectInput &&
    canonicalManagedProjectsRoot !== undefined &&
    isStrictChildOf(path, canonicalManagedProjectsRoot, canonicalTarget.value);

  if (
    !allowedAsManagedScratch &&
    !allowedAsManagedNamedProject &&
    canonicalContainerRoots.some((root) => overlaps(root, canonicalTarget.value))
  ) {
    return blockedExodus;
  }
  return isPathWithin(path, canonicalTarget.value, canonicalLegacy) ? blockedLegacy : undefined;
});

const isWithinRoot = (path: Path.Path, target: string, root: string) => {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

export const validateTrackedFolderEntries = (
  path: Path.Path,
  workspaceRoot: string,
  folders: ReadonlyArray<ProjectTrackedFolder>,
):
  | { readonly ok: true; readonly normalized: Array<ProjectTrackedFolder> }
  | { readonly ok: false; readonly detail: string } => {
  const normalized: Array<ProjectTrackedFolder> = [];
  // The server finds the repositories inside the project folder itself; callers add the rest.
  for (const folder of folders.filter((entry) => entry.discovered !== true)) {
    if (!path.isAbsolute(folder.path)) {
      return { ok: false, detail: `Tracked folder '${folder.path}' must be an absolute path.` };
    }
    const folderPath = path.resolve(folder.path);
    if (isWithinRoot(path, workspaceRoot, folderPath)) {
      return {
        ok: false,
        detail:
          folderPath === workspaceRoot
            ? "The project's own folder is always part of it; track other folders."
            : `Tracked folder '${folderPath}' contains the project's own folder.`,
      };
    }
    if (normalized.some((existing) => existing.path === folderPath)) {
      return { ok: false, detail: `Tracked folder '${folderPath}' is listed twice.` };
    }
    normalized.push({ path: folderPath, name: folder.name });
  }
  if (normalized.length > PROJECT_TRACKED_FOLDERS_MAX) {
    return {
      ok: false,
      detail: `A project tracks at most ${PROJECT_TRACKED_FOLDERS_MAX} added folders; ${normalized.length} were given.`,
    };
  }
  return { ok: true, normalized };
};
