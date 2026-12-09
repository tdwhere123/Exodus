import { isPathWithin, protectedStateRoots, RELEASE_HOME_NAME } from "@exodus/shared/devHome";
import * as Option from "effect/Option";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- State paths are selected before Electron is ready.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- State paths are selected before Electron is ready.
import * as NodePath from "node:path";

export type JoinPath = (first: string, ...segments: string[]) => string;

function canonicalStatePathSync(target: string): string {
  try {
    return NodeFS.realpathSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = NodePath.dirname(target);
    // Match canonicalStatePath: missing paths inherit their parent's location, but dangling links fail.
    if (parent === target || NodeFS.lstatSync(target, { throwIfNoEntry: false })) throw error;
    return NodePath.join(canonicalStatePathSync(parent), NodePath.basename(target));
  }
}

function isProtectedStatePathSync(target: string, home: string, retired = false): boolean {
  const roots = protectedStateRoots(NodePath, home, retired);
  if (roots.some((root) => isPathWithin(NodePath, root, target))) return true;
  try {
    const canonicalTarget = canonicalStatePathSync(target);
    const canonicalRoots = roots.map((root) => {
      try {
        return canonicalStatePathSync(root);
      } catch {
        return root;
      }
    });
    return [...roots, ...canonicalRoots].some((root) =>
      isPathWithin(NodePath, root, canonicalTarget),
    );
  } catch {
    return true;
  }
}

export function resolveDesktopStatePaths(input: {
  readonly homeDirectory: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly configuredHome: Option.Option<string>;
}): { readonly baseDir: string; readonly stateDir: string } {
  const { homeDirectory, isDevelopment, joinPath } = input;
  const configured = Option.getOrUndefined(input.configuredHome)?.trim();
  if (configured) {
    const baseDir =
      configured === "~"
        ? homeDirectory
        : configured.startsWith("~/") || configured.startsWith("~\\")
          ? joinPath(homeDirectory, configured.slice(2))
          : NodePath.resolve(configured);
    const stateDir = joinPath(baseDir, "userdata");
    if (
      !isProtectedStatePathSync(baseDir, homeDirectory) &&
      !isProtectedStatePathSync(stateDir, homeDirectory)
    ) {
      return { baseDir, stateDir };
    }
  }
  const baseDir = joinPath(homeDirectory, RELEASE_HOME_NAME);
  const stateDir = joinPath(baseDir, isDevelopment ? "dev" : "userdata");
  if (
    isProtectedStatePathSync(baseDir, homeDirectory, true) ||
    isProtectedStatePathSync(stateDir, homeDirectory, true)
  ) {
    throw new Error("The default Exodus home is unsafe. Select an isolated EXODUS_HOME.");
  }
  return { baseDir, stateDir };
}
