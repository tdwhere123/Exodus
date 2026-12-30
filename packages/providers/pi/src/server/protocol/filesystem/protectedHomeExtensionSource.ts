import { hasInvalidWindowsPathSyntax } from "@exodus/shared/path";
import { DESKTOP_DIRECTORY_POLICY, PROTECTED_STATE_DIR_NAMES } from "@exodus/shared/devHome";

// Installed with the Pi extension, which cannot import Exodus packages.
export const PROTECTED_HOME_EXTENSION_SOURCE =
  `const PROTECTED_STATE_DIR_NAMES = ${JSON.stringify(PROTECTED_STATE_DIR_NAMES)};\n` +
  `const DIRECTORY_POLICY = ${JSON.stringify(DESKTOP_DIRECTORY_POLICY)};\n` +
  String.raw`
const UNICODE_SPACE_REPLACE = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const HAS_UNICODE_SPACE = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/;

const hasInvalidWindowsPathSyntax = ${hasInvalidWindowsPathSyntax.toString()};

function normalizeRealPath(resolved: string): string {
  if (process.platform === "win32" && /^\\\\\?\\[a-zA-Z]:\\/.test(resolved)) {
    return resolved.slice(4);
  }
  return resolved;
}

function nativeRealPath(path: string): string {
  const realpath = NodeFS.realpathSync.native ?? NodeFS.realpathSync;
  return normalizeRealPath(realpath(path));
}

function tryRealPathBestEffort(path: string): string | undefined {
  if (process.platform === "win32" && hasInvalidWindowsPathSyntax(path)) return undefined;
  try {
    const real = nativeRealPath(path);
    if (process.platform === "win32" && hasInvalidWindowsPathSyntax(real)) return undefined;
    return real;
  } catch {
    return undefined;
  }
}

function protectedHomeRoots(...extra: Array<string | undefined>): Set<string> {
  const roots = new Set<string>();
  const windowsHome = process.platform === "win32"
    ? [
        process.env.USERPROFILE,
        process.env.HOMEDRIVE && process.env.HOMEPATH
          ? process.env.HOMEDRIVE + process.env.HOMEPATH
          : undefined,
      ]
    : [];
  for (const raw of [NodeOS.homedir(), process.env.HOME, ...windowsHome, ...extra]) {
    if (!raw || !NodePath.isAbsolute(raw)) continue;
    if (process.platform === "win32" && hasInvalidWindowsPathSyntax(raw)) continue;
    const root = NodePath.resolve(raw);
    roots.add(root);
    const real = tryRealPathBestEffort(root);
    if (real !== undefined) roots.add(real);
  }
  return roots;
}

function tryRealPath(path: string): string | undefined {
  if (process.platform === "win32" && hasInvalidWindowsPathSyntax(path)) {
    throw new Error("Protected host paths are unavailable to Pi tools.");
  }
  try {
    const real = nativeRealPath(path);
    if (process.platform === "win32" && hasInvalidWindowsPathSyntax(real)) {
      throw new Error("Protected host paths are unavailable to Pi tools.");
    }
    return real;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

function canonicalToolPath(path: string): string {
  if (process.platform === "win32" && hasInvalidWindowsPathSyntax(path)) {
    throw new Error("Protected host paths are unavailable to Pi tools.");
  }
  const real = tryRealPath(path);
  if (real !== undefined) return real;
  const parent = NodePath.dirname(path);
  // A missing leaf can inherit its parent's location; an unresolved link cannot.
  if (parent === path || NodeFS.lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    throw new Error("Could not resolve tool path.");
  }
  return NodePath.join(canonicalToolPath(parent), NodePath.basename(path));
}

function normalizePathForCompare(path: string, foldCase: boolean): string {
  let value = NodePath.resolve(path);
  if (process.platform === "win32") {
    value = value.replaceAll("/", NodePath.sep);
    return foldCase ? value.toLowerCase() : value;
  }
  if (process.platform === "darwin") {
    value = value.normalize("NFC");
    return foldCase ? value.toLowerCase() : value;
  }
  return value;
}

function isWithinNormalized(directory: string, path: string, foldCase: boolean): boolean {
  const base = normalizePathForCompare(directory, foldCase);
  const target = normalizePathForCompare(path, foldCase);
  const relative = NodePath.relative(base, target);
  return relative !== ".." && !relative.startsWith(".." + NodePath.sep) &&
    !NodePath.isAbsolute(relative);
}

function isWithin(directory: string, path: string): boolean {
  return isWithinNormalized(directory, path, process.platform === "win32");
}

function isWithinProtected(directory: string, path: string): boolean {
  return isWithinNormalized(
    directory,
    path,
    process.platform === "win32" || process.platform === "darwin",
  );
}

function pathsEqual(left: string, right: string): boolean {
  const fold = process.platform === "win32";
  return normalizePathForCompare(left, fold) === normalizePathForCompare(right, fold);
}

function pathsEqualProtected(left: string, right: string): boolean {
  const fold = process.platform === "win32" || process.platform === "darwin";
  return normalizePathForCompare(left, fold) === normalizePathForCompare(right, fold);
}

function isHomeEnvName(name: string): boolean {
  const key = process.platform === "win32" || process.platform === "darwin"
    ? name.normalize("NFC").toLowerCase()
    : name;
  return key === ".env" || key.startsWith(".env.");
}

function homeEnvPaths(home: string): string[] {
  try {
    return NodeFS.readdirSync(home).filter(isHomeEnvName).sort().map((name) => NodePath.join(home, name));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "EACCES" && code !== "EPERM") throw error;
    return [];
  }
}

function protectedSystemRoots(candidate: string): string[] {
  if (process.platform === "darwin") return [...DIRECTORY_POLICY.posix, ...DIRECTORY_POLICY.macOS];
  if (process.platform !== "win32") return [];
  const drive = NodePath.parse(candidate).root;
  const roots = DIRECTORY_POLICY.windows.map(name => NodePath.join(drive, name));
  for (const [key, value] of Object.entries(process.env)) {
    if (DIRECTORY_POLICY.windowsEnvironment.includes(key.toLowerCase()) &&
        value && NodePath.isAbsolute(value) && !hasInvalidWindowsPathSyntax(value)) {
      roots.push(NodePath.resolve(value));
    }
  }
  return roots;
}

function normalizeNativeInput(raw: string, cwd: string, replaceUnicodeSpaces: boolean): string {
  let path = (replaceUnicodeSpaces ? raw.replace(UNICODE_SPACE_REPLACE, " ") : raw).replace(/^@/, "");
  if (path.startsWith("file://")) path = fileURLToPath(path);
  if (process.platform === "win32") {
    const drive = path.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
    if (drive && !path.includes("\\")) {
      path = drive[1].toUpperCase() + ":\\" + (drive[2] ?? "").replaceAll("/", "\\");
    }
    if (hasInvalidWindowsPathSyntax(path)) {
      throw new Error("Protected host paths are unavailable to Pi tools.");
    }
  }
  if (path === "~") return NodeOS.homedir();
  if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"))) {
    return NodePath.join(NodeOS.homedir(), path.slice(2));
  }
  return NodePath.resolve(cwd, path);
}

function resolveNativeInput(raw: string, cwd: string): string {
  // Match the pinned Pi tool path normalization while preserving literal Unicode spaces on disk.
  const asWritten = normalizeNativeInput(raw, cwd, false);
  if (!HAS_UNICODE_SPACE.test(raw)) return asWritten;
  try {
    if (NodeFS.lstatSync(asWritten, { throwIfNoEntry: false }) !== undefined) return asWritten;
  } catch {
    // Fall through to plain-space normalization.
  }
  return normalizeNativeInput(raw, cwd, true);
}

// Share only within one synchronous directory or search result pass, never across awaits.
function protectedPathRoots(cwd: string) {
  const workspace = canonicalToolPath(cwd);
  const homes = protectedHomeRoots();
  const protectedRoots = new Set<string>();
  const addProtectedRoot = (root: string) => {
    if (!NodePath.isAbsolute(root)) return;
    const resolvedRoot = NodePath.resolve(root);
    if (protectedRoots.has(resolvedRoot)) return;
    protectedRoots.add(resolvedRoot);
    const real = tryRealPathBestEffort(resolvedRoot);
    if (real !== undefined) protectedRoots.add(real);
  };
  for (const home of homes) {
    for (const name of [...PROTECTED_STATE_DIR_NAMES, ...DIRECTORY_POLICY.home]) {
      addProtectedRoot(NodePath.join(home, name));
    }
    if (process.platform === "darwin") {
      addProtectedRoot(NodePath.join(home, "Library", "Keychains"));
    }
    if (process.platform === "win32") {
      addProtectedRoot(NodePath.join(home, "AppData", "Roaming", "Microsoft", "Protect"));
      addProtectedRoot(NodePath.join(home, "AppData", "Roaming", "Microsoft", "Credentials"));
      addProtectedRoot(NodePath.join(home, "AppData", "Local", "Microsoft", "Credentials"));
    }
    for (const envPath of [NodePath.join(home, ".env"), ...homeEnvPaths(home)]) {
      protectedRoots.add(envPath);
      const real = tryRealPathBestEffort(envPath);
      if (real !== undefined && !isWithin(workspace, real)) protectedRoots.add(real);
    }
  }
  if (process.platform === "win32") {
    if (process.env.APPDATA && NodePath.isAbsolute(process.env.APPDATA) && !hasInvalidWindowsPathSyntax(process.env.APPDATA)) {
      addProtectedRoot(NodePath.join(process.env.APPDATA, "Microsoft", "Protect"));
      addProtectedRoot(NodePath.join(process.env.APPDATA, "Microsoft", "Credentials"));
    }
    if (process.env.LOCALAPPDATA && NodePath.isAbsolute(process.env.LOCALAPPDATA) && !hasInvalidWindowsPathSyntax(process.env.LOCALAPPDATA)) {
      addProtectedRoot(NodePath.join(process.env.LOCALAPPDATA, "Microsoft", "Credentials"));
    }
  }
  return { homes, protectedRoots, addProtectedRoot };
}

function isProtectedNativePath(path: string, cwd: string, tool: string, canonical?: string, roots?: ReturnType<typeof protectedPathRoots>): boolean {
  if (
    process.platform === "win32" &&
    (hasInvalidWindowsPathSyntax(path) ||
      (canonical !== undefined && hasInvalidWindowsPathSyntax(canonical)))
  ) {
    return true;
  }
  const recursive = tool === "grep" || tool === "find";
  const protects = (root: string, candidate: string) =>
    isWithinProtected(root, candidate) || (recursive && isWithinProtected(candidate, root));
  const { homes, protectedRoots, addProtectedRoot } = roots ?? protectedPathRoots(cwd);
  for (const systemRoot of protectedSystemRoots(path)) {
    addProtectedRoot(systemRoot);
  }
  const protectedPath = (candidate: string) =>
    [...homes].some((home) =>
      pathsEqualProtected(home, NodePath.dirname(candidate)) &&
      isHomeEnvName(NodePath.basename(candidate)),
    ) || [...protectedRoots].some((root) => protects(root, candidate));
  if (protectedPath(path)) return true;
  const resolvedCanonical = canonical ?? canonicalToolPath(path);
  for (const systemRoot of protectedSystemRoots(resolvedCanonical)) {
    addProtectedRoot(systemRoot);
  }
  if (protectedPath(resolvedCanonical)) return true;
  if ((tool !== "read" && tool !== "ls") || NodeFS.existsSync(path)) return false;
  const plainSpacePath = path.replace(UNICODE_SPACE_REPLACE, " ");
  const screenshotPath = path.replace(/ (AM|PM)\./gi, "\u202F$1.");
  const readPath = [
    screenshotPath,
    path.normalize("NFD"),
    path.replace(/'/g, "\u2019"),
    screenshotPath.normalize("NFD").replace(/'/g, "\u2019"),
    plainSpacePath,
    plainSpacePath.replace(/ (AM|PM)\./gi, "\u202F$1."),
    plainSpacePath.normalize("NFD"),
  ].find((candidate) => candidate !== path && NodeFS.existsSync(candidate));
  return readPath !== undefined &&
    (protectedPath(readPath) || protectedPath(canonicalToolPath(readPath)));
}

function assertNotProtectedHostPath(path: string, cwd: string, tool: string, roots?: ReturnType<typeof protectedPathRoots>): string {
  if (isProtectedNativePath(path, cwd, tool, undefined, roots)) {
    throw new Error("Protected host paths are unavailable to Pi tools.");
  }
  return canonicalToolPath(path);
}

function allowedSkillReadRoots(
  cwd: string,
  allowedSkills: ReadonlyArray<{ readonly path?: unknown }> | undefined,
): ReadonlyArray<string> {
  if (!Array.isArray(allowedSkills) || allowedSkills.length === 0) return [];
  const roots = new Set<string>();
  for (const entry of allowedSkills) {
    if (typeof entry?.path !== "string" || entry.path.trim().length === 0) continue;
    try {
      const resolved = resolveNativeInput(entry.path, cwd);
      const canonical = canonicalToolPath(resolved);
      if (isProtectedNativePath(resolved, cwd, "read", canonical)) continue;
      const stat = NodeFS.statSync(canonical, { throwIfNoEntry: false });
      const root = stat?.isDirectory() ? canonical : NodePath.dirname(canonical);
      if (!isProtectedNativePath(root, cwd, "read", root)) roots.add(root);
    } catch {
      // Ignore invalid/missing skill paths.
    }
  }
  return [...roots];
}

type ProjectOperation = { id: string; path: string; tool: string; summary?:string; requestId?: string };
type ProjectPermit = { operation: ProjectOperation; root: string; verifyFile?: ReturnType<typeof captureFileApproval> };
const AsyncStorage = process.getBuiltinModule?.("node:async_hooks").AsyncLocalStorage;
const projectScope = AsyncStorage && new AsyncStorage<ProjectPermit>();
const pendingScopes = new Map<string, ProjectPermit>();

// Freeze metadata only. The project card or Pi confirmation can outlive a rename.
// For a new path pin the closest existing directory and its first missing child.
function captureFileApproval(target: string) {
  const stat = (path: string) => NodeFS.lstatSync(path, { bigint: true, throwIfNoEntry: false });
  let child = target;
  let parent = NodePath.dirname(child);
  let directory = stat(parent);
  while (!directory && parent !== child) {
    child = parent;
    parent = NodePath.dirname(child);
    directory = stat(parent);
  }
  if (!directory?.isDirectory()) throw new Error("Invalid project approval.");
  const anchor = directory;
  const original = stat(child);
  return (created: ReadonlyArray<CreatedDirectory> = []) => {
    const linux = process.platform === "linux";
    const current = stat(parent);
    if (!current || !sameEntryIdentity(anchor, current, linux)) {
      throw new Error("File or directory changed during approval.");
    }
    let expected = child;
    for (const dir of created) {
      const entry = stat(expected);
      if (!pathsEqual(dir.canonical, expected) || !entry || !sameEntryIdentity(dir.stat, entry, linux))
        throw new Error("File or directory changed during approval.");
      expected = NodePath.join(expected, NodePath.relative(expected, target).split(NodePath.sep)[0]);
    }
    const entry = stat(expected);
    if (original ? !entry || !sameEntryIdentity(original, entry, linux) : entry !== undefined)
      throw new Error("File or directory changed during approval.");
  };
}

// Preserve Pi's original invocation and isolate concurrent calls. Drop the permission
// before starting the invocation so a second execute cannot consume the same decision.
function registerNative(pi: ExtensionAPI, tool: Parameters<ExtensionAPI["registerTool"]>[0]) {
  pi.registerTool({ ...tool, async execute(...args) {
    const scope = pendingScopes.get(args[0]);
    pendingScopes.delete(args[0]);
    if (!canInvokeBridgeTool(tool.name)) throw new Error(CAPABILITY_NOTE);
    if (!scope) {
      if (FILE_CHANGE_TOOLS.has(tool.name)) throw new Error("Missing project approval for file change.");
      return tool.execute(...args);
    }
    if (!projectScope || scope.operation.tool !== tool.name || (scope.operation.summary && scope.operation.summary!==toolInputSummary(args[1]))) throw new Error("Invalid project approval.");
    scope.verifyFile?.();
    return projectScope.run(scope, async () => {
      if (!READ_ONLY_TOOLS.has(tool.name)) return tool.execute(...args);
      // The project grant can change while Pi queues a call or runs a search.
      // Revalidate the original operation without requesting another decision.
      const verify = () => guard!.resource({
        action: "filesystem", tool: tool.name, path: scope.operation.path, operation: scope.operation,
      }, args[2]);
      await verify();
      const result = await tool.execute(...args);
      await verify();
      return result;
    });
  } });
}

const WORKSPACE_OUTSIDE_DENIAL =
  "Access outside the current workspace is denied. Call mcp__exodus__exodus_request_project_access to request user approval for another local folder.";

function isOutsideWorkspaceNativePath(
  path: string,
  cwd: string,
  tool: string,
  allowedSkills?: ReadonlyArray<{ readonly path?: unknown }>,
  canonical?: string,
): boolean {
  const resolved = canonical ?? canonicalToolPath(path);
  const workspace = canonicalToolPath(cwd);
  const scope = projectScope?.getStore();
  if (scope && scope.operation.tool === tool) {
    return !(isWithin(scope.root, resolved) &&
      (pathsEqual(scope.operation.path, resolved) ||
       (tool === "ls" && pathsEqual(NodePath.dirname(resolved), scope.operation.path)) ||
       ((tool === "write" || tool === "edit") && isWithin(resolved, scope.operation.path))));
  }
  if (isWithin(workspace, resolved)) return false;
  if (tool === "write" || tool === "edit") return true;
  const skillRoots = allowedSkillReadRoots(cwd, allowedSkills);
  return !skillRoots.some((root) => isWithin(root, resolved));
}

function assertAllowedNativePath(
  path: string,
  cwd: string,
  tool: string,
  allowedSkills?: ReadonlyArray<{ readonly path?: unknown }>,
  roots?: ReturnType<typeof protectedPathRoots>,
): string {
  const canonical = assertNotProtectedHostPath(path, cwd, tool, roots);
  if (isOutsideWorkspaceNativePath(path, cwd, tool, allowedSkills, canonical)) {
    throw new Error(WORKSPACE_OUTSIDE_DENIAL);
  }
  return canonical;
}

function protectedNativeToolCall(
  input: Record<string, unknown>,
  cwd: string,
  tool: string,
  allowedSkills?: ReadonlyArray<{ readonly path?: unknown }>,
) {
  try {
    const paths = [input.path, input.file_path].filter(
      (value): value is string => typeof value === "string",
    );
    if (paths.length === 0 ||
      (typeof input.path !== "string" && (tool === "grep" || tool === "find" || tool === "ls"))) {
      paths.push(".");
    }
    for (const raw of paths) {
      const resolved = resolveNativeInput(raw, cwd);
      if (isProtectedNativePath(resolved, cwd, tool)) {
        return { block: true, reason: "Protected host paths are unavailable to Pi tools." };
      }
      const canonical = canonicalToolPath(resolved);
      if (isOutsideWorkspaceNativePath(resolved, cwd, tool, allowedSkills, canonical)) {
        return { block: true, reason: WORKSPACE_OUTSIDE_DENIAL };
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === "Protected host paths are unavailable to Pi tools.") {
      return { block: true, reason: error.message };
    }
    return { block: true, reason: "Pi could not verify the filesystem path." };
  }
}

function buildProtectedHomeMaskArgs(childHome: string | undefined): string[] {
  const masked = new Set<string>();
  const args: string[] = [];
  const mask = (target: string, directory: boolean) => {
    if (NodePath.dirname(target) === target || masked.has(target)) return;
    masked.add(target);
    if (directory) args.push("--perms", "0000", "--tmpfs", target);
    else args.push("--ro-bind", "/dev/null", target);
  };
  for (const home of protectedHomeRoots(childHome)) {
    if (!NodeFS.statSync(home, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const name of PROTECTED_STATE_DIR_NAMES) {
      const candidate = NodePath.join(home, name);
      const entry = NodeFS.lstatSync(candidate, { throwIfNoEntry: false });
      if (entry === undefined) {
        mask(candidate, true);
        continue;
      }
      const real = tryRealPath(candidate);
      if (real !== undefined) {
        mask(real, entry.isSymbolicLink() ? NodeFS.statSync(real).isDirectory() : entry.isDirectory());
      }
    }
    for (const path of homeEnvPaths(home)) {
      const real = tryRealPath(path);
      if (real !== undefined && !NodeFS.statSync(real).isDirectory()) mask(real, false);
    }
  }
  return args;
}
`;
