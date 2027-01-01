// @effect-diagnostics nodeBuiltinImport:off - Effect's realPath keeps the requested letter case.
import * as NodeFSP from "node:fs/promises";

import {
  PROJECT_TRACKED_FOLDERS_MAX,
  type ProjectTrackedFolder,
} from "@exodus/contracts/workspace";
import { expandHomePath } from "@exodus/provider-core/server/pathExpansion";
import * as HostProcess from "@exodus/shared/HostProcess";
import {
  canonicalStatePath,
  DESKTOP_DIRECTORY_POLICY,
  desktopCredentialRoots,
  isPathWithin,
  protectedStateRoots,
  RELEASE_HOME_NAME,
} from "@exodus/shared/devHome";
import { isWslSharePath } from "@exodus/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../../platform/config/ServerConfig.ts";
import { isUnsafeProjectPath } from "../../../platform/filesystem/projectDirectory.ts";
import { isWithinRoot } from "../../../platform/filesystem/rootPath.ts";
import { allowDecision, denyDecision } from "./decision.ts";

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
  "@exodus/server/access/policy/internal/workspaceBoundary/AllowManagedNamedProject",
  { defaultValue: () => false },
) {}

const BLOCKED_LEGACY = "Select a workspace outside the legacy T3 data directory.";
const BLOCKED_EXODUS = "Select a workspace outside Exodus data directories.";
const BLOCKED_PROTECTED_HOST = "Select a workspace outside protected host directories.";

const isStrictChildOf = (path: Path.Path, parent: string, candidate: string) =>
  candidate !== parent && isPathWithin(path, parent, candidate);

const pathsOverlap = (path: Path.Path, protectedRoot: string, candidate: string) =>
  isPathWithin(path, protectedRoot, candidate) || isPathWithin(path, candidate, protectedRoot);

// Case folding is only for exclusions. Never use it to extend a grant.
const normalizeForExclusion = (path: Path.Path, platform: NodeJS.Platform, value: string) => {
  if (platform === "darwin") return value.normalize("NFC").toLowerCase();
  if (platform === "win32") return value.replaceAll("/", path.sep).toLowerCase();
  return value;
};

type ServerConfigShape = Pick<
  ServerConfig["Service"],
  "baseDir" | "stateDir" | "secretsDir" | "workflowsDir"
>;

/** Single source of truth for protected Exodus server-internal directories. */
function resolveSensitiveExodusRoots(path: Path.Path, config: ServerConfigShape) {
  return {
    stateDir: path.resolve(config.stateDir),
    secretsDir: path.resolve(config.secretsDir),
    workflowsDir: path.resolve(config.workflowsDir),
    piAgentDir: path.resolve(config.baseDir, "pi", "agent"),
    legacyPiAgentDir: path.resolve(config.baseDir, "pi-agent"),
    piAgentAuthPath: path.join(config.baseDir, "pi", "agent", "auth.json"),
    legacyPiAgentAuthPath: path.join(config.baseDir, "pi-agent", "auth.json"),
  };
}

const resolveManagedRootOptIns = Effect.fn("PolicyEngine.resolveManagedRootOptIns")(function* (
  path: Path.Path,
  home: string,
  target: string,
  config: ServerConfigShape | undefined,
  options: ProjectWorkspaceAdmissionOptions | undefined,
) {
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

  return {
    canonicalManagedProjectsRoot,
    canonicalManagedScratchRoot,
    canonicalPrivateNoProjectRoot,
    matchesManagedNamedProjectInput,
    matchesManagedScratchInput,
    matchesManagedWorkspaceInput: matchesManagedScratchInput || matchesManagedNamedProjectInput,
  };
});

const checkCanonicalWorkspaceBoundary = Effect.fn("PolicyEngine.checkCanonicalWorkspaceBoundary")(
  function* (input: {
    readonly path: Path.Path;
    readonly platform: NodeJS.Platform;
    readonly target: string;
    readonly legacy: string;
    readonly containerExodusRoots: ReadonlyArray<string>;
    readonly sensitiveExodusRoots: ReadonlyArray<string>;
    readonly credentialRoots: ReadonlyArray<string>;
    readonly managed: {
      readonly canonicalManagedProjectsRoot: string | undefined;
      readonly canonicalManagedScratchRoot: string | undefined;
      readonly canonicalPrivateNoProjectRoot: string | undefined;
      readonly matchesManagedNamedProjectInput: boolean;
      readonly matchesManagedScratchInput: boolean;
    };
  }) {
    const {
      path,
      platform,
      target,
      legacy,
      containerExodusRoots,
      sensitiveExodusRoots,
      credentialRoots,
      managed,
    } = input;
    // Resolve existing ancestors as well: createIfMissing may follow an alias before a project exists.
    const canonicalTarget = yield* canonicalStatePath(target).pipe(Effect.option);
    if (Option.isNone(canonicalTarget)) {
      return "Could not verify that this workspace is outside protected data directories.";
    }
    const canonicalLegacy = yield* canonicalStatePath(legacy).pipe(
      Effect.orElseSucceed(() => legacy),
    );
    if (isPathWithin(path, canonicalLegacy, canonicalTarget.value)) return BLOCKED_LEGACY;

    const canonicalSensitiveRoots = yield* Effect.forEach(sensitiveExodusRoots, (root) =>
      canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
    );
    if (canonicalSensitiveRoots.some((root) => pathsOverlap(path, root, canonicalTarget.value))) {
      return BLOCKED_EXODUS;
    }

    const canonicalCredentialRoots = yield* Effect.forEach(credentialRoots, (root) =>
      canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
    );
    const overlapsExcluded = (root: string) =>
      pathsOverlap(
        path,
        normalizeForExclusion(path, platform, root),
        normalizeForExclusion(path, platform, canonicalTarget.value),
      );
    if (credentialRoots.some(overlapsExcluded) || canonicalCredentialRoots.some(overlapsExcluded)) {
      return BLOCKED_PROTECTED_HOST;
    }

    const canonicalContainerRoots = yield* Effect.forEach(containerExodusRoots, (root) =>
      canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
    );
    const allowedAsManagedScratch =
      managed.matchesManagedScratchInput &&
      !canonicalContainerRoots.some((root) => canonicalTarget.value === root) &&
      ((managed.canonicalManagedScratchRoot !== undefined &&
        canonicalTarget.value === managed.canonicalManagedScratchRoot) ||
        (managed.canonicalPrivateNoProjectRoot !== undefined &&
          path.dirname(canonicalTarget.value) === managed.canonicalPrivateNoProjectRoot &&
          path.basename(canonicalTarget.value).length > 0));
    const allowedAsManagedNamedProject =
      managed.matchesManagedNamedProjectInput &&
      managed.canonicalManagedProjectsRoot !== undefined &&
      isStrictChildOf(path, managed.canonicalManagedProjectsRoot, canonicalTarget.value);

    if (
      !allowedAsManagedScratch &&
      !allowedAsManagedNamedProject &&
      canonicalContainerRoots.some((root) => pathsOverlap(path, root, canonicalTarget.value))
    ) {
      return BLOCKED_EXODUS;
    }
    return isPathWithin(path, canonicalTarget.value, canonicalLegacy) ? BLOCKED_LEGACY : undefined;
  },
);

/** Intake only: existing project records are not rescanned or removed by this policy. */
export const projectWorkspaceRejection = Effect.fn("PolicyEngine.projectWorkspaceRejection")(
  function* (workspaceRoot: string, options?: ProjectWorkspaceAdmissionOptions) {
    const input = workspaceRoot.trim();
    const platform = yield* HostProcess.Platform;
    // Git for Windows can't trust the distro's index. Reject before statting that share.
    if (isWslSharePath(input) && platform === "win32") {
      return `${input} is inside WSL. Add it to the WSL backend instead of the Windows one.`;
    }

    const path = yield* Path.Path;
    const home = yield* HostProcess.HomeDirectory;
    const env = yield* HostProcess.Environment;
    const legacy = path.resolve(home, ".t3");
    const target = path.resolve(expandHomePath(input, home));

    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
    const containerExodusRoots = [
      path.resolve(home, ".exodus"),
      path.resolve(home, RELEASE_HOME_NAME),
      ...(config === undefined ? [] : [path.resolve(config.baseDir)]),
    ];
    const sensitive = config === undefined ? undefined : resolveSensitiveExodusRoots(path, config);
    const sensitiveExodusRoots =
      sensitive === undefined
        ? []
        : [
            sensitive.stateDir,
            sensitive.secretsDir,
            sensitive.workflowsDir,
            sensitive.piAgentDir,
            sensitive.legacyPiAgentDir,
          ];
    const exodusRoots = [...containerExodusRoots, ...sensitiveExodusRoots];
    const credentialRoots = desktopCredentialRoots(path, platform, home, env);
    const managed = yield* resolveManagedRootOptIns(path, home, target, config, options);
    const overlapsCredential = (root: string) =>
      pathsOverlap(
        path,
        normalizeForExclusion(path, platform, root),
        normalizeForExclusion(path, platform, target),
      );

    if (isPathWithin(path, legacy, target)) return BLOCKED_LEGACY;
    if (managed.matchesManagedWorkspaceInput) {
      if (sensitiveExodusRoots.some((root) => pathsOverlap(path, root, target))) {
        return BLOCKED_EXODUS;
      }
    } else if (exodusRoots.some((root) => pathsOverlap(path, root, target))) {
      return BLOCKED_EXODUS;
    }
    if (isPathWithin(path, target, legacy)) return BLOCKED_LEGACY;
    if (credentialRoots.some(overlapsCredential)) return BLOCKED_PROTECTED_HOST;

    return yield* checkCanonicalWorkspaceBoundary({
      path,
      platform,
      target,
      legacy,
      containerExodusRoots,
      sensitiveExodusRoots,
      credentialRoots,
      managed,
    });
  },
);

export const checkProjectWorkspaceAdmission = Effect.fn(
  "PolicyEngine.checkProjectWorkspaceAdmission",
)(function* (workspaceRoot: string, options?: ProjectWorkspaceAdmissionOptions) {
  const rejection = yield* projectWorkspaceRejection(workspaceRoot, options);
  return rejection === undefined ? allowDecision() : denyDecision(rejection);
});

function systemDirectories(
  path: Path.Path,
  platform: NodeJS.Platform,
  target: string,
  env: NodeJS.ProcessEnv,
) {
  const policy = DESKTOP_DIRECTORY_POLICY;
  if (platform !== "win32") {
    return [
      ...policy.posix,
      ...(platform === "darwin" ? policy.macOS : ["/proc", "/sys", "/boot"]),
    ];
  }
  const drive = path.parse(target).root;
  return [
    ...policy.windows.map((name) => path.join(drive, name)),
    ...Object.entries(env).flatMap(([name, value]) =>
      policy.windowsEnvironment.some((key) => key === name.toLowerCase()) &&
      value &&
      !isUnsafeProjectPath(value, true)
        ? [value]
        : [],
    ),
  ];
}

export const checkProjectAccessDirectory = Effect.fn("PolicyEngine.checkProjectAccessDirectory")(
  function* (candidatePath: string) {
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const invalid = (value: string) =>
      isUnsafeProjectPath(value, platform === "win32") || !path.isAbsolute(value);
    if (invalid(candidatePath)) return denyDecision("Provide an absolute local directory path.");
    const admission = yield* checkProjectWorkspaceAdmission(candidatePath);
    if (admission.effect === "deny") return admission;
    const home = yield* HostProcess.HomeDirectory;
    const canonical = yield* canonicalStatePath(candidatePath).pipe(Effect.option);
    if (Option.isNone(canonical) || invalid(canonical.value)) {
      return denyDecision("Could not verify the local directory.");
    }
    const env = yield* HostProcess.Environment;
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
    const protectedRoots = [
      ...protectedStateRoots(path, home, true),
      path.resolve(home, RELEASE_HOME_NAME),
      ...(config ? [config.baseDir] : []),
      ...DESKTOP_DIRECTORY_POLICY.home.map((name) => path.resolve(home, name)),
      ...desktopCredentialRoots(path, platform, home, env),
    ];
    const canonicalRoots = yield* Effect.forEach(protectedRoots, (root) =>
      canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
    );
    for (const target of new Set([candidatePath, canonical.value])) {
      const overlaps = (root: string) =>
        pathsOverlap(
          path,
          normalizeForExclusion(path, platform, root),
          normalizeForExclusion(path, platform, target),
        );
      if (
        path.dirname(target) === target ||
        systemDirectories(path, platform, target, env).some(overlaps)
      )
        return denyDecision("System directories cannot be requested.");
      if (protectedRoots.some(overlaps) || canonicalRoots.some(overlaps))
        return denyDecision("Protected host state directories cannot be requested.");
    }
    return allowDecision();
  },
);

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

class PathIdentityError extends Schema.TaggedError<PathIdentityError>()("PathIdentityError", {
  cause: Schema.Unknown,
}) {}

/** Builds a check for the server's own state files, which client file reads and writes do not serve. */
export const makeIsServerInternalPath = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const sensitive = resolveSensitiveExodusRoots(path, config);
  // Match canonicalStatePath's missing-path contract, using native realpath for on-disk
  // letter case. Only absent components inherit an ancestor; unresolved links/errors deny.
  const canonicalNativePath = async (value: string): Promise<string> => {
    try {
      return await NodeFSP.realpath(value);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        await NodeFSP.lstat(value);
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
        const parent = path.dirname(value);
        if (parent !== value) {
          return path.join(await canonicalNativePath(parent), path.basename(value));
        }
      }
      throw error;
    }
  };
  const realPath = (value: string) =>
    Effect.tryPromise({
      try: () => canonicalNativePath(path.resolve(value)),
      catch: (cause) => new PathIdentityError({ cause }),
    });
  return Effect.fn("PolicyEngine.isServerInternalPath")(
    function* (filePath: string) {
      const [file, stateDir, secretsDir, workflowsDir, piAuth, legacyPiAuth] = yield* Effect.all(
        [
          realPath(filePath),
          realPath(sensitive.stateDir),
          realPath(sensitive.secretsDir),
          realPath(sensitive.workflowsDir),
          realPath(sensitive.piAgentAuthPath),
          realPath(sensitive.legacyPiAgentAuthPath),
        ],
        { concurrency: "unbounded" },
      );
      return (
        isWithinRoot(path, file, secretsDir) ||
        isWithinRoot(path, file, workflowsDir) ||
        isWithinRoot(path, file, piAuth) ||
        isWithinRoot(path, file, legacyPiAuth) ||
        (path.dirname(file) === stateDir && path.basename(file).includes(".sqlite")) ||
        // macOS does not resolve `/dev/fd/N` to the open file's path.
        isWithinRoot(path, file, "/dev/fd")
      );
    },
    (effect) => effect.pipe(Effect.orElseSucceed(() => true)),
  );
});
