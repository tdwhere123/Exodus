// @effect-diagnostics nodeBuiltinImport:off -- path grants are resolved on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { FormatConversionError } from "@exodus/contracts/content";
import * as Schema from "effect/Schema";

import { makeProtectedPathPolicy } from "../../platform/filesystem/protectedPath.ts";

const { protectionReason } = makeProtectedPathPolicy(NodePath);

const isFormatConversionError = Schema.is(FormatConversionError);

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
      if (
        isFormatConversionError(cause) &&
        cause.detail === "The workspace root is not a directory."
      ) {
        continue;
      }
    }
  }
  throw denied("The workspace is not an authorized project.");
};
