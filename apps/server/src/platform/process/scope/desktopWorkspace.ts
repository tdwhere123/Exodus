// @effect-diagnostics-next-line nodeBuiltinImport:off -- Platform-specific path helpers must honor the target host platform even in cross-platform tests.
import * as NodePath from "node:path";

export const CONTAINER_WORKSPACE_ROOT = "/workspace";
export const DESKTOP_WORKTREES = ".exodus-worktrees";

export const isDesktopManagedPlatform = (platform: NodeJS.Platform): boolean =>
  platform === "win32" || platform === "darwin";

export type WorkspaceMapping<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly detail: string };

const hostPathFor = (platform: NodeJS.Platform) =>
  platform === "win32" ? NodePath.win32 : NodePath.posix;

// Keep Git's absolute forward and back links stable across per-command containers.
// A path match only describes the layout. The engine must verify both links before mounting.
export function desktopCheckout(cwd: string, platform: NodeJS.Platform) {
  const path = hostPathFor(platform);
  const branch = path.basename(cwd);
  const repository = path.dirname(cwd);
  const parent = path.dirname(repository);
  const root = path.dirname(parent);
  if (
    path.basename(parent) !== DESKTOP_WORKTREES ||
    path.basename(repository) !== path.basename(root) ||
    !/-[a-f0-9]{16}(?:-\d+)?$/.test(branch)
  )
    return undefined;
  return {
    root,
    metadata: path.join(root, ".git"),
    directory: [
      CONTAINER_WORKSPACE_ROOT,
      DESKTOP_WORKTREES,
      path.basename(repository),
      branch,
    ].join("/"),
  };
}

export function isHostAbsolutePath(value: string, platform: NodeJS.Platform): boolean {
  if (platform === "win32") {
    return (
      /^[A-Za-z]:[\\/]/.test(value) ||
      value.startsWith("\\\\") ||
      value.startsWith("/") ||
      value.startsWith("\\")
    );
  }
  return value.startsWith("/");
}

export function mapHostPathToContainer(
  targetPath: string,
  hostCwd: string,
  canonicalCwd: string | undefined,
  platform: NodeJS.Platform,
): WorkspaceMapping<string> {
  if (targetPath.length === 0 || targetPath.includes("\0")) {
    return { ok: false, detail: "Invalid path for isolated execution." };
  }
  const pathApi = hostPathFor(platform);
  const primary = pathApi.resolve(hostCwd);
  const canonical = canonicalCwd === undefined ? undefined : pathApi.resolve(canonicalCwd);
  const roots = canonical && canonical !== primary ? [primary, canonical] : [primary];
  const absolute = isHostAbsolutePath(targetPath, platform);
  for (const root of roots) {
    const resolved = absolute ? pathApi.normalize(targetPath) : pathApi.resolve(root, targetPath);
    const checkout = desktopCheckout(root, platform);
    const relative = pathApi.relative(root, resolved);
    const directory = checkout?.directory ?? CONTAINER_WORKSPACE_ROOT;
    if (relative === "") return { ok: true, value: directory };
    if (
      relative !== ".." &&
      !relative.startsWith(`..${pathApi.sep}`) &&
      !pathApi.isAbsolute(relative)
    ) {
      const posixRelative = platform === "win32" ? relative.replaceAll("\\", "/") : relative;
      return { ok: true, value: `${directory}/${posixRelative}` };
    }
    if (checkout) {
      const metadataPath = pathApi.relative(checkout.metadata, resolved);
      if (
        !pathApi.isAbsolute(metadataPath) &&
        metadataPath !== ".." &&
        !metadataPath.startsWith(".." + pathApi.sep)
      )
        return {
          ok: true,
          value: [CONTAINER_WORKSPACE_ROOT, ".git", ...metadataPath.split(pathApi.sep)]
            .join("/")
            .replace(/\/$/, ""),
        };
    }
  }
  return { ok: false, detail: "Path is outside the isolated workspace directory." };
}

export function restoreContainerPath(
  value: string,
  hostRoot: string,
  platform: NodeJS.Platform,
): string {
  const pathApi = hostPathFor(platform);
  const normalizedRoot =
    desktopCheckout(pathApi.resolve(hostRoot), platform)?.root ?? pathApi.resolve(hostRoot);
  if (value === CONTAINER_WORKSPACE_ROOT) return normalizedRoot;
  if (value.startsWith(`${CONTAINER_WORKSPACE_ROOT}/`)) {
    const relative = value.slice(CONTAINER_WORKSPACE_ROOT.length + 1);
    if (relative.length === 0) return normalizedRoot;
    return platform === "win32"
      ? pathApi.join(normalizedRoot, ...relative.split("/"))
      : pathApi.join(normalizedRoot, relative);
  }
  return value;
}
