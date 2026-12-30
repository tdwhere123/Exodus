// @effect-diagnostics-next-line nodeBuiltinImport:off -- Platform-specific path helpers must honor the target host platform even in cross-platform tests.
import * as NodePath from "node:path";

export const CONTAINER_WORKSPACE_ROOT = "/workspace";

export const isDesktopManagedPlatform = (platform: NodeJS.Platform): boolean =>
  platform === "win32" || platform === "darwin";

export type WorkspaceMapping<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly detail: string };

const hostPathFor = (platform: NodeJS.Platform) =>
  platform === "win32" ? NodePath.win32 : NodePath.posix;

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
    const relative = pathApi.relative(root, resolved);
    if (relative === "") return { ok: true, value: CONTAINER_WORKSPACE_ROOT };
    if (
      relative !== ".." &&
      !relative.startsWith(`..${pathApi.sep}`) &&
      !pathApi.isAbsolute(relative)
    ) {
      const posixRelative = platform === "win32" ? relative.replaceAll("\\", "/") : relative;
      return { ok: true, value: `${CONTAINER_WORKSPACE_ROOT}/${posixRelative}` };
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
  const normalizedRoot = pathApi.resolve(hostRoot);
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
