import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { ErrorCode } from "@exodus/contracts";
import { skillError } from "./errors.js";

/**
 * Resolve candidate under one of the allowed roots.
 * Rejects `..` escape and symlink targets that leave every allowed root.
 */
export function assertPathInsideAllowedRoots(
  candidatePath: string,
  allowedRoots: readonly string[],
): string {
  if (!allowedRoots.length) {
    throw skillError(
      "path_escape",
      ErrorCode.VALIDATION,
      "no allowed skill roots configured",
    );
  }

  const absoluteCandidate = path.resolve(candidatePath);
  const normalizedRoots = allowedRoots.map((r) => path.resolve(r));

  // Lexical containment check before following links (blocks obvious .. escapes).
  const lexicallyInside = normalizedRoots.some(
    (root) =>
      absoluteCandidate === root ||
      absoluteCandidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep),
  );
  if (!lexicallyInside) {
    throw skillError(
      "path_escape",
      ErrorCode.VALIDATION,
      `skill path escapes allowed roots: ${absoluteCandidate}`,
    );
  }

  let realTarget: string;
  try {
    // If path does not exist yet, still enforce lexical root; callers handle missing.
    const st = lstatSync(absoluteCandidate);
    if (st.isSymbolicLink() || st.isDirectory() || st.isFile()) {
      realTarget = realpathSync(absoluteCandidate);
    } else {
      realTarget = absoluteCandidate;
    }
  } catch {
    // Missing path: keep lexical absolute; missing handled by loader.
    return absoluteCandidate;
  }

  const reallyInside = normalizedRoots.some((root) => {
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      realRoot = root;
    }
    return (
      realTarget === realRoot ||
      realTarget.startsWith(realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep)
    );
  });
  if (!reallyInside) {
    throw skillError(
      "path_escape",
      ErrorCode.FORBIDDEN,
      `skill path resolves outside allowed roots (symlink or mount): ${realTarget}`,
    );
  }
  return realTarget;
}
