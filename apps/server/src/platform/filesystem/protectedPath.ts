import type * as Path from "effect/Path";

import { isWithinRoot } from "./rootPath.ts";

export const PROTECTED_HOME_NAMES = [".t3", ".pi", ".codex", ".claude"] as const;

const PROTECTED_COMPONENT =
  /^(?:\.t3|\.pi|\.codex|\.claude|\.ssh|\.gnupg|\.git|\.env(?:\..*)?)$/i;

export const makeProtectedPathPolicy = (
  path: Pick<Path.Path, "relative" | "sep" | "isAbsolute" | "resolve" | "basename">,
) => {
  const isWithin = (parent: string, candidate: string) => isWithinRoot(path, candidate, parent);
  const protectedRoots = (homeDir: string) =>
    PROTECTED_HOME_NAMES.map((name) => path.resolve(homeDir, name));
  const protectionReason = (candidate: string, homeDir: string) => {
    const resolved = path.resolve(candidate);
    if (protectedRoots(homeDir).some((root) => isWithin(root, resolved))) {
      return "The path is inside a protected tool home.";
    }
    const base = path.basename(resolved);
    if (base === ".env" || base.startsWith(".env.")) return "The path is an environment file.";
    if (resolved.split(/[\\/]/).some((component) => PROTECTED_COMPONENT.test(component))) {
      return "The path uses a protected directory name.";
    }
    return undefined;
  };
  return { isWithin, protectionReason };
};
