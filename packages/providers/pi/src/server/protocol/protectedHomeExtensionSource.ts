import { PROTECTED_STATE_DIR_NAMES } from "@exodus/shared/devHome";

// Installed with the Pi extension, which cannot import Exodus packages.
export const PROTECTED_HOME_EXTENSION_SOURCE =
  `const PROTECTED_STATE_DIR_NAMES = ${JSON.stringify(PROTECTED_STATE_DIR_NAMES)};\n` +
  String.raw`
function protectedHomeRoots(...extra: Array<string | undefined>): Set<string> {
  const roots = new Set<string>();
  for (const raw of [NodeOS.homedir(), process.env.HOME, ...extra]) {
    if (!raw || !NodePath.isAbsolute(raw)) continue;
    const root = NodePath.resolve(raw);
    roots.add(root);
    const real = tryRealPath(root);
    if (real !== undefined) roots.add(real);
  }
  return roots;
}

function tryRealPath(path: string): string | undefined {
  try {
    return NodeFS.realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

function canonicalToolPath(path: string): string {
  const real = tryRealPath(path);
  if (real !== undefined) return real;
  const parent = NodePath.dirname(path);
  // A missing leaf can inherit its parent's location; an unresolved link cannot.
  if (parent === path || NodeFS.lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    throw new Error("Could not resolve tool path.");
  }
  return NodePath.join(canonicalToolPath(parent), NodePath.basename(path));
}

function isWithin(directory: string, path: string): boolean {
  const relative = NodePath.relative(directory, path);
  return relative !== ".." && !relative.startsWith(".." + NodePath.sep) &&
    !NodePath.isAbsolute(relative);
}

function isHomeEnvName(name: string): boolean {
  const key = process.platform === "win32" ? name.toLowerCase() : name;
  return key === ".env" || key.startsWith(".env.");
}

function homeEnvPaths(home: string): string[] {
  try {
    return NodeFS.readdirSync(home).filter(isHomeEnvName).sort().map((name) => NodePath.join(home, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return [];
  }
}

function resolveNativeInput(raw: string, cwd: string): string {
  // Match the pinned Pi tool path normalization before checking the filesystem.
  let path = raw.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ").replace(/^@/, "");
  if (process.platform === "win32") {
    const drive = path.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
    if (drive && !path.includes("\\")) {
      path = drive[1].toUpperCase() + ":\\" + (drive[2] ?? "").replaceAll("/", "\\");
    }
  }
  if (path === "~") return NodeOS.homedir();
  if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"))) {
    return NodePath.join(NodeOS.homedir(), path.slice(2));
  }
  if (path.startsWith("file://")) path = fileURLToPath(path);
  return NodePath.resolve(cwd, path);
}

function isProtectedNativePath(path: string, cwd: string, tool: string, canonical?: string): boolean {
  const recursive = tool === "grep" || tool === "find";
  const protects = (root: string, candidate: string) =>
    isWithin(root, candidate) || (recursive && isWithin(candidate, root));
  const workspace = canonicalToolPath(cwd);
  const homes = protectedHomeRoots();
  const protectedRoots = new Set<string>();
  for (const home of homes) {
    for (const name of PROTECTED_STATE_DIR_NAMES) {
      const root = NodePath.join(home, name);
      protectedRoots.add(root);
      const real = tryRealPath(root);
      if (real !== undefined) protectedRoots.add(real);
    }
    for (const envPath of [NodePath.join(home, ".env"), ...homeEnvPaths(home)]) {
      protectedRoots.add(envPath);
      const real = tryRealPath(envPath);
      if (real !== undefined && !isWithin(workspace, real)) protectedRoots.add(real);
    }
  }
  const protectedPath = (candidate: string) =>
    [...homes].some((home) =>
      NodePath.relative(home, NodePath.dirname(candidate)) === "" &&
      isHomeEnvName(NodePath.basename(candidate)),
    ) || [...protectedRoots].some((root) => protects(root, candidate));
  if (protectedPath(path) || protectedPath(canonical ?? canonicalToolPath(path))) return true;
  if (tool !== "read" || NodeFS.existsSync(path)) return false;
  const screenshotPath = path.replace(/ (AM|PM)\./gi, "\u202F$1.");
  const readPath = [
    screenshotPath,
    path.normalize("NFD"),
    path.replace(/'/g, "\u2019"),
    screenshotPath.normalize("NFD").replace(/'/g, "\u2019"),
  ].find(NodeFS.existsSync);
  return readPath !== undefined &&
    (protectedPath(readPath) || protectedPath(canonicalToolPath(readPath)));
}

function assertNotProtectedHostPath(path: string, cwd: string, tool: string): string {
  const canonical = canonicalToolPath(path);
  if (isProtectedNativePath(path, cwd, tool, canonical)) {
    throw new Error("Protected host paths are unavailable to Pi tools.");
  }
  return canonical;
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
type ProjectPermit = { operation: ProjectOperation; root: string };
const AsyncStorage = process.getBuiltinModule?.("node:async_hooks").AsyncLocalStorage;
const projectScope = AsyncStorage && new AsyncStorage<ProjectPermit>();
const pendingScopes = new Map<string, ProjectPermit>();

// Preserve Pi's original invocation and isolate concurrent calls. Drop the permission
// before starting the invocation so a second execute cannot consume the same decision.
function registerNative(pi: ExtensionAPI, tool: Parameters<ExtensionAPI["registerTool"]>[0]) {
  pi.registerTool({ ...tool, async execute(...args) {
    const scope = pendingScopes.get(args[0]);
    pendingScopes.delete(args[0]);
    if (!canInvokeBridgeTool(tool.name)) throw new Error(CAPABILITY_NOTE);
    if (!scope) return tool.execute(...args);
    if (!projectScope || scope.operation.tool !== tool.name || (scope.operation.summary && scope.operation.summary!==toolInputSummary(args[1]))) throw new Error("Invalid project approval.");
    return projectScope.run(scope, () => tool.execute(...args));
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
      (scope.operation.path === resolved ||
       (tool === "ls" && NodePath.dirname(resolved) === scope.operation.path) ||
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
): string {
  const canonical = assertNotProtectedHostPath(path, cwd, tool);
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
      const canonical = canonicalToolPath(resolved);
      if (isProtectedNativePath(resolved, cwd, tool, canonical)) {
        return { block: true, reason: "Protected host paths are unavailable to Pi tools." };
      }
      if (isOutsideWorkspaceNativePath(resolved, cwd, tool, allowedSkills, canonical)) {
        return { block: true, reason: WORKSPACE_OUTSIDE_DENIAL };
      }
    }
  } catch {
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
