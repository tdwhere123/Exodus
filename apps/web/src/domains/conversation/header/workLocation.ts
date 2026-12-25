import type { ClientSettings } from "@exodus/contracts/host";

function parts(path: string) {
  return path.split(/[/\\]+/u).filter(Boolean);
}

/** Disambiguate only against locations supplied by this host. Keep the original path for copy. */
export function workLocationLabel(
  cwd: string,
  projectRoot: string | null,
  roots: readonly string[],
  mode: ClientSettings["workLocationDisplay"],
) {
  if (mode === "full") return cwd;
  const suffix = (path: string) => {
    const segments = parts(path);
    if (!segments.length) return path;
    let count = 1;
    for (const other of roots) {
      if (other.replace(/[/\\]+$/u, "") === path.replace(/[/\\]+$/u, "")) continue;
      const candidate = parts(other);
      let shared = 0;
      while (shared < segments.length && segments.at(-shared - 1) === candidate.at(-shared - 1))
        shared++;
      count = Math.max(count, shared + 1);
    }
    return count > segments.length ? path : segments.slice(-count).join("/");
  };
  if (mode === "relative") {
    if (!projectRoot) return cwd;
    const root = projectRoot.replace(/[/\\]+$/u, "");
    if (cwd === projectRoot || cwd === root) return suffix(projectRoot) + " · ./";
    if (cwd.startsWith(root + "/") || cwd.startsWith(root + "\\"))
      return suffix(projectRoot) + " · ./" + cwd.slice(root.length + 1);
    return cwd;
  }
  return suffix(cwd);
}
