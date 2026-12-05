// @effect-diagnostics nodeBuiltinImport:off -- path grants are resolved on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { FormatConversionError } from "@exodus/contracts/content";
import * as Schema from "effect/Schema";

const isFormatConversionError = Schema.is(FormatConversionError);

export const PROTECTED_HOME_NAMES = [".t3", ".pi", ".codex", ".claude"] as const;

const PROTECTED_COMPONENT =
  /^(?:\.t3|\.pi|\.codex|\.claude|\.ssh|\.gnupg|\.git|\.env(?:\..*)?)$/i;

export const isWithin = (parent: string, candidate: string) => {
  const relative = NodePath.relative(parent, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative));
};

export const protectedRoots = (homeDir: string) =>
  PROTECTED_HOME_NAMES.map((name) => NodePath.resolve(homeDir, name));

export const protectionReason = (candidate: string, homeDir: string) => {
  const resolved = NodePath.resolve(candidate);
  if (protectedRoots(homeDir).some((root) => isWithin(root, resolved))) {
    return "The path is inside a protected tool home.";
  }
  const base = NodePath.basename(resolved);
  if (base === ".env" || base.startsWith(".env.")) return "The path is an environment file.";
  if (resolved.split(/[\\/]/).some((component) => PROTECTED_COMPONENT.test(component))) {
    return "The path uses a protected directory name.";
  }
  return undefined;
};

const relativeSegments = (relativePath: string) => {
  if (relativePath.includes("\0") || NodePath.isAbsolute(relativePath)) return undefined;
  const segments = relativePath.split(/[\\/]/).filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) {
    return undefined;
  }
  return segments;
};

const denied = (detail: string) => new FormatConversionError({ code: "PATH_DENIED", detail });

const realDirectory = async (candidate: string) => {
  const resolved = await NodeFSP.realpath(NodePath.resolve(candidate));
  const info = await NodeFSP.stat(resolved);
  if (!info.isDirectory()) throw denied("The workspace root is not a directory.");
  return resolved;
};

/** Server project roots, including tracked folders. The request string is not one of these. */
export const authorizedProjectRoots = (
  projects: ReadonlyArray<{
    readonly workspaceRoot: string;
    readonly trackedFolders?: ReadonlyArray<{ readonly path: string }> | undefined;
  }>,
) => [
  ...new Set(
    projects.flatMap((project) => [
      project.workspaceRoot,
      ...(project.trackedFolders ?? []).map((folder) => folder.path),
    ]),
  ),
];

/**
 * Accept a claimed workspace only when its real path is one the server already
 * recorded. The returned root is that recorded path, not the request string.
 */
export const matchAuthorizedRoot = async (input: {
  readonly claimedRoot: string;
  readonly authorizedRoots: ReadonlyArray<string>;
  readonly homeDir: string;
}) => {
  const claimedReason = protectionReason(input.claimedRoot, input.homeDir);
  if (claimedReason !== undefined) throw denied(claimedReason);
  let claimed: string;
  try {
    claimed = await realDirectory(input.claimedRoot);
  } catch (cause) {
    if (isFormatConversionError(cause)) throw cause;
    throw denied("The workspace is not an authorized project.");
  }
  const resolvedClaimReason = protectionReason(claimed, input.homeDir);
  if (resolvedClaimReason !== undefined) throw denied(resolvedClaimReason);
  for (const root of input.authorizedRoots) {
    if (protectionReason(root, input.homeDir) !== undefined) continue;
    try {
      const authorized = await realDirectory(root);
      if (authorized === claimed) return authorized;
    } catch (cause) {
      if (isFormatConversionError(cause) && cause.detail === "The workspace root is not a directory.") {
        continue;
      }
    }
  }
  throw denied("The workspace is not an authorized project.");
};

/** Resolve a relative path inside a root the server has already authorized. */
export const containAuthorizedPath = async (input: {
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly homeDir: string;
}) => {
  const segments = relativeSegments(input.relativePath);
  if (segments === undefined) throw denied("The path escapes the granted workspace.");
  let workspace: string;
  try {
    workspace = await realDirectory(input.workspaceRoot);
  } catch (cause) {
    if (isFormatConversionError(cause)) throw cause;
    throw denied("The workspace root is not available.");
  }
  const workspaceReason = protectionReason(workspace, input.homeDir);
  if (workspaceReason !== undefined) throw denied(workspaceReason);
  const candidate = NodePath.resolve(workspace, ...segments);
  if (!isWithin(workspace, candidate)) throw denied("The path escapes the granted workspace.");
  const reason = protectionReason(candidate, input.homeDir);
  if (reason !== undefined) throw denied(reason);
  return { realTargetPath: candidate, realWorkspaceRoot: workspace };
};
