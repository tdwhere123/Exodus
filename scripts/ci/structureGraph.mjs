import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import ts from "typescript-legacy";
import { matchesAnyGlob } from "./structureGlobs.mjs";
import {
  createTsSourceFile,
  extractDependenciesFromSourceFile,
  extractFunctionLengths,
  extractFunctionLengthsFromSourceFile,
  extractModuleDependencies,
  inspectStylesheet,
  isDeclarationFile,
  isPureReExportBarrelSourceFile,
} from "./structureGraphAst.mjs";

export { extractFunctionLengths, extractModuleDependencies, isDeclarationFile };

export const DEFAULT_IGNORE_DIRS = new Set(
  "node_modules .git dist dist-electron .repos .t3 .exodus .codegraph .worktrees coverage build .alchemy .astro .generated .tanstack vendor".split(
    " ",
  ),
);
export const DEFAULT_IGNORE_REL_PATHS = new Set([
  ".do-it/worklog",
  ".do-it/tmp",
  ".do-it/generated",
]);
export const CODE_EXTENSIONS = new Set(".ts .tsx .mts .cts .js .jsx .mjs .cjs".split(" "));

const TEST_SUFFIX_RE =
  /\.(?:test|spec|testkit|fixture|test-fixtures|bench|testing|test-support)\.[cm]?[jt]sx?$/i;
const TEST_SEGMENT_RE =
  /(?:^|\/)(?:test|tests|testkit|testing|fixtures|testUtils|testFixtures|integration|scenarios|__tests__|__mocks__)\//;
const TESTKIT_SUFFIX_RE = /\.(?:testkit|fixture|test-fixtures)\.[cm]?[jt]sx?$/i;
const TESTKIT_SEGMENT_RE = /(?:^|\/)(?:testkit|testFixtures|fixtures)\//;
const TESTKIT_BASENAME_RE = /(?:^|\/)testkit\.[cm]?[jt]sx?$/i;
export const INDEX_BASENAME_RE = /(?:^|\/)index\.(?:[cm]?[jt]sx?)$/i;
const GENERATED_FILE_RE = /\.(?:graphql|gen)\.[cm]?[jt]sx?$/;

const RELATIVE_EXT_FALLBACKS = new Map([
  [".js", [".ts", ".tsx", ".js", ".jsx"]],
  [".jsx", [".tsx", ".jsx"]],
  [".mjs", [".mts", ".mjs"]],
  [".cjs", [".cts", ".cjs"]],
]);

const EXTENSION_CANDIDATES =
  ".ts .tsx .mts .cts .js .jsx .mjs .cjs .native.ts .native.tsx .ios.ts .ios.tsx .android.ts .android.tsx .web.ts .web.tsx".split(
    " ",
  );
const VITE_CONFIG_FILES = ["js", "ts", "mjs", "mts", "cjs", "cts"].map(
  (ext) => `vite.config.${ext}`,
);
const EXPORT_CONDITIONS = ["node", "import", "module", "browser", "default"];
const RUNTIME_EXPORT_CONDITION_SET = new Set(EXPORT_CONDITIONS);
const TYPE_EXPORT_CONDITION_SET = new Set(["types", ...EXPORT_CONDITIONS]);

export const toPosix = (filePath) => filePath.replaceAll("\\", "/");

export const countFileLines = (text) => {
  if (text.length === 0) return 0;
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  return trimmed.length === 0 ? 1 : trimmed.split(/\r?\n/).length;
};

export const isTestOrFixturePath = (relPath) =>
  TEST_SUFFIX_RE.test(relPath) ||
  TEST_SEGMENT_RE.test(relPath) ||
  TESTKIT_BASENAME_RE.test(relPath) ||
  relPath.startsWith("packages/providers/testing/") ||
  relPath.startsWith("packages/source-control/testing/");

export const isTestkitPath = (relPath) =>
  TESTKIT_SUFFIX_RE.test(relPath) ||
  TESTKIT_SEGMENT_RE.test(relPath) ||
  TESTKIT_BASENAME_RE.test(relPath) ||
  relPath.startsWith("packages/providers/testing/") ||
  relPath.startsWith("packages/source-control/testing/");

export const isGeneratedCodePath = (relPath) => GENERATED_FILE_RE.test(relPath);

const parseWorkspaceGlobsFromYaml = (yamlText) => {
  const patterns = [];
  const excluded = [];
  let inPackages = false;
  for (const line of yamlText.split(/\r?\n/)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (/^packages\s*:/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages) {
      if (/^[^\s#]/.test(line)) break;
      const match = /^\s*-\s*["']?([^"'\s#]+)["']?/.exec(line);
      if (!match?.[1]) continue;
      // Honor pnpm "!" exclusions so isolated packages (P0-3: apps/mobile, infra/relay)
      // are not treated as workspaces by the structure check.
      if (match[1].startsWith("!")) excluded.push(match[1].slice(1));
      else patterns.push(match[1]);
    }
  }
  return { patterns, excluded };
};

const expandWorkspacePattern = (rootDir, pattern) => {
  const clean = toPosix(pattern).replace(/\/+$/, "");
  if (!clean.endsWith("/*")) return [clean];
  const baseDir = clean.slice(0, -2);
  const absBase = NodePath.join(rootDir, baseDir);
  if (!NodeFS.existsSync(absBase)) return [];
  return NodeFS.readdirSync(absBase, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !DEFAULT_IGNORE_DIRS.has(entry.name))
    .map((entry) => `${baseDir}/${entry.name}`);
};

export const discoverWorkspaces = (rootDir) => {
  const yamlPath = NodePath.join(rootDir, "pnpm-workspace.yaml");
  const { patterns, excluded } = NodeFS.existsSync(yamlPath)
    ? parseWorkspaceGlobsFromYaml(NodeFS.readFileSync(yamlPath, "utf8"))
    : {
        patterns: ["apps/*", "packages/*", "infra/*", "evals", "oxlint-plugin-exodus", "scripts"],
        excluded: [],
      };

  const seen = new Set();
  const workspaces = [];
  for (const pattern of patterns) {
    for (const relDir of expandWorkspacePattern(rootDir, pattern)) {
      if (seen.has(relDir) || matchesAnyGlob(relDir, excluded)) continue;
      const manifestFile = NodePath.join(rootDir, relDir, "package.json");
      if (!NodeFS.existsSync(manifestFile)) continue;
      seen.add(relDir);
      try {
        const manifest = JSON.parse(NodeFS.readFileSync(manifestFile, "utf8"));
        workspaces.push({
          name: typeof manifest.name === "string" ? manifest.name : relDir,
          dir: relDir,
          manifestPath: `${relDir}/package.json`,
          manifest,
          usesVite: VITE_CONFIG_FILES.some((file) => isExistingFile(rootDir, `${relDir}/${file}`)),
        });
      } catch {
        // Ignore malformed fixture manifests when collecting graph metadata.
      }
    }
  }
  return workspaces.sort((a, b) => b.name.length - a.name.length || a.dir.localeCompare(b.dir));
};

const isExistingFileAbs = (absPath) => {
  try {
    return NodeFS.statSync(absPath).isFile();
  } catch {
    return false;
  }
};

const TS_PARSE_CONFIG_HOST = {
  useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
  readDirectory: () => [],
  fileExists: isExistingFileAbs,
  readFile: (absPath) => {
    try {
      return NodeFS.readFileSync(absPath, "utf8");
    } catch {
      return undefined;
    }
  },
};

const resolveTargetRelativeToRoot = (rootDir, baseAbs, target) => {
  const absTarget = NodePath.resolve(baseAbs, toPosix(target));
  const rel = toPosix(NodePath.relative(NodePath.resolve(rootDir), absTarget));
  return rel === "" || rel === "." ? "." : rel;
};

const readTsconfigPathsForDir = (rootDir, relDir) => {
  const tsconfigPath = NodePath.join(rootDir, relDir, "tsconfig.json");
  if (!isExistingFileAbs(tsconfigPath)) return [];
  const raw = ts.readConfigFile(tsconfigPath, TS_PARSE_CONFIG_HOST.readFile);
  if (raw.error || !raw.config || typeof raw.config !== "object") return [];
  const parsed = ts.parseJsonConfigFileContent(
    raw.config,
    TS_PARSE_CONFIG_HOST,
    NodePath.dirname(tsconfigPath),
    undefined,
    tsconfigPath,
  );
  const paths = parsed.options?.paths;
  if (!paths || typeof paths !== "object") return [];
  const baseAbs =
    parsed.options.baseUrl ?? parsed.options.pathsBasePath ?? NodePath.dirname(tsconfigPath);

  return Object.entries(paths)
    .filter(([, targets]) => Array.isArray(targets) && targets.length > 0)
    .map(([pattern, targets]) => {
      const star = pattern.indexOf("*");
      return {
        scopeDir: relDir,
        prefix: star === -1 ? pattern : pattern.slice(0, star),
        suffix: star === -1 ? "" : pattern.slice(star + 1),
        hasWildcard: star !== -1,
        targets: targets
          .filter((target) => typeof target === "string")
          .map((target) => resolveTargetRelativeToRoot(rootDir, baseAbs, target)),
      };
    })
    .filter((entry) => entry.targets.length > 0);
};

export const discoverTsconfigAliases = (rootDir, workspaces) => {
  const dirs = new Set(["", ...workspaces.map((ws) => ws.dir)]);
  const aliases = [...dirs].flatMap((dir) => readTsconfigPathsForDir(rootDir, dir));
  return aliases.sort((a, b) => {
    if (b.scopeDir.length !== a.scopeDir.length) return b.scopeDir.length - a.scopeDir.length;
    const scopeCmp = a.scopeDir.localeCompare(b.scopeDir);
    if (scopeCmp !== 0) return scopeCmp;
    if (a.hasWildcard !== b.hasWildcard) return a.hasWildcard ? 1 : -1;
    return b.prefix.length + b.suffix.length - (a.prefix.length + a.suffix.length);
  });
};

export const resolveExportConditionTarget = (target, kind = "runtime") => {
  const isRuntime = kind !== "type";
  if (typeof target === "string") {
    return isRuntime && isDeclarationFile(target) ? null : target;
  }
  if (Array.isArray(target)) {
    for (const item of target) {
      const resolved = resolveExportConditionTarget(item, kind);
      if (resolved) return resolved;
    }
    return null;
  }
  if (!target || typeof target !== "object") return null;
  if (!isRuntime && Object.hasOwn(target, "types")) {
    const resolvedTypes = resolveExportConditionTarget(target.types, kind);
    if (resolvedTypes) return resolvedTypes;
  }
  const allowed = isRuntime ? RUNTIME_EXPORT_CONDITION_SET : TYPE_EXPORT_CONDITION_SET;
  for (const [cond, value] of Object.entries(target)) {
    if (isRuntime && cond === "types") continue;
    if (!allowed.has(cond)) continue;
    const resolved = resolveExportConditionTarget(value, kind);
    if (resolved) return resolved;
  }
  return null;
};

export const resolveExportsSubpath = (exportsField, subpath, kind = "runtime") => {
  if (!exportsField) return null;
  if (typeof exportsField === "string") {
    if (subpath !== ".") return null;
    return kind !== "type" && isDeclarationFile(exportsField) ? null : exportsField;
  }
  if (typeof exportsField !== "object") return null;

  const keys = Object.keys(exportsField);
  if (keys.length === 0) return null;
  const map = keys.some((key) => key.startsWith(".")) ? exportsField : { ".": exportsField };
  if (subpath in map) return resolveExportConditionTarget(map[subpath], kind);

  let best = null;
  for (const key of Object.keys(map)) {
    const star = key.indexOf("*");
    if (star === -1) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (
      subpath.length >= prefix.length + suffix.length &&
      subpath.startsWith(prefix) &&
      subpath.endsWith(suffix)
    ) {
      if (!best || prefix.length > best.prefixLen) {
        best = {
          prefixLen: prefix.length,
          rawTarget: map[key],
          captured: subpath.slice(prefix.length, subpath.length - suffix.length),
        };
      }
    }
  }
  if (!best) return null;
  const template = resolveExportConditionTarget(best.rawTarget, kind);
  if (!template) return null;
  const resolved = template.replaceAll("*", best.captured);
  return kind !== "type" && isDeclarationFile(resolved) ? null : resolved;
};

const isExistingFile = (rootDir, relPath) => {
  try {
    return NodeFS.statSync(NodePath.join(rootDir, relPath)).isFile();
  } catch {
    return false;
  }
};

export const resolveFileCandidate = (rootDir, relBase) => {
  const normalized = NodePath.posix.normalize(toPosix(relBase));
  if (normalized === ".." || normalized.startsWith("../")) return null;
  if (isExistingFile(rootDir, normalized)) return normalized;

  const candidates = [];
  for (const [ext, replacements] of RELATIVE_EXT_FALLBACKS) {
    if (normalized.endsWith(ext)) {
      const stem = normalized.slice(0, -ext.length);
      for (const replacement of replacements) candidates.push(`${stem}${replacement}`);
    }
  }
  for (const ext of EXTENSION_CANDIDATES) candidates.push(`${normalized}${ext}`);
  for (const ext of EXTENSION_CANDIDATES) candidates.push(`${normalized}/index${ext}`);
  return candidates.find((candidate) => isExistingFile(rootDir, candidate)) ?? null;
};

const resolveAliasTarget = (rootDir, fromFile, cleanSpec, aliases) => {
  for (const alias of aliases) {
    if (alias.scopeDir && !fromFile.startsWith(`${alias.scopeDir}/`)) continue;
    let captured = null;
    if (alias.hasWildcard) {
      if (
        cleanSpec.length >= alias.prefix.length + alias.suffix.length &&
        cleanSpec.startsWith(alias.prefix) &&
        cleanSpec.endsWith(alias.suffix)
      ) {
        captured = cleanSpec.slice(alias.prefix.length, cleanSpec.length - alias.suffix.length);
      }
    } else if (cleanSpec === alias.prefix) {
      captured = "";
    }
    if (captured === null) continue;
    let firstTentative = null;
    for (const template of alias.targets) {
      const candidate = NodePath.posix.normalize(template.replaceAll("*", captured));
      if (firstTentative === null) firstTentative = candidate;
      const resolvedFile = resolveFileCandidate(rootDir, candidate);
      if (resolvedFile) return { resolvedFile, tentativeTargetPath: candidate };
    }
    return { resolvedFile: null, tentativeTargetPath: firstTentative };
  }
  return null;
};

export const stripSpecifierSuffix = (specifier) => {
  const start = specifier.startsWith("#") ? 1 : 0;
  const queryIdx = specifier.indexOf("?", start);
  const hashIdx = specifier.indexOf("#", start);
  const cut = queryIdx === -1 ? hashIdx : hashIdx === -1 ? queryIdx : Math.min(queryIdx, hashIdx);
  return cut === -1 ? specifier : specifier.slice(0, cut);
};

export const resolveImportEdge = (rootDir, fromFile, edge, workspaces, aliases) => {
  const cleanSpec = stripSpecifierSuffix(edge.rawSpecifier);
  const base = {
    fromFile,
    rawSpecifier: edge.rawSpecifier,
    normalizedSpecifier: cleanSpec,
    kind: edge.kind,
    line: edge.line,
    resolvedFile: null,
    tentativeTargetPath: null,
    targetPackage: null,
    isBuiltin: NodeModule.isBuiltin(cleanSpec),
  };
  if (base.isBuiltin) return base;

  const viteWorkspace = cleanSpec.startsWith("/src/")
    ? workspaces.find((ws) => ws.usesVite && fromFile.startsWith(`${ws.dir}/`))
    : null;
  if (
    viteWorkspace ||
    cleanSpec.startsWith("./") ||
    cleanSpec.startsWith("../") ||
    cleanSpec === "." ||
    cleanSpec === ".."
  ) {
    const tentative = NodePath.posix.normalize(
      NodePath.posix.join(viteWorkspace?.dir ?? NodePath.posix.dirname(fromFile), cleanSpec),
    );
    return {
      ...base,
      tentativeTargetPath: tentative,
      resolvedFile: resolveFileCandidate(rootDir, tentative),
    };
  }

  const aliasMatch = resolveAliasTarget(rootDir, fromFile, cleanSpec, aliases);
  if (aliasMatch) return { ...base, ...aliasMatch };

  if (fromFile.endsWith(".css") && !/^(?:[a-z]+:|[/#])/i.test(cleanSpec)) {
    const tentative = NodePath.posix.join(NodePath.posix.dirname(fromFile), cleanSpec);
    const resolvedFile = resolveFileCandidate(rootDir, tentative);
    if (resolvedFile) return { ...base, resolvedFile, tentativeTargetPath: tentative };
  }

  for (const ws of workspaces) {
    if (cleanSpec === ws.name || cleanSpec.startsWith(`${ws.name}/`)) {
      const subpath = cleanSpec === ws.name ? "." : `./${cleanSpec.slice(ws.name.length + 1)}`;
      let exportRel = resolveExportsSubpath(ws.manifest.exports, subpath, edge.kind);
      if (!exportRel && subpath === ".") {
        const fallback =
          edge.kind === "type"
            ? (ws.manifest.types ?? ws.manifest.module ?? ws.manifest.main ?? null)
            : (ws.manifest.module ?? ws.manifest.main ?? null);
        exportRel =
          edge.kind !== "type" && typeof fallback === "string" && isDeclarationFile(fallback)
            ? null
            : fallback;
      }
      const tentative =
        typeof exportRel === "string"
          ? NodePath.posix.normalize(NodePath.posix.join(ws.dir, toPosix(exportRel)))
          : null;
      return {
        ...base,
        targetPackage: ws.name,
        tentativeTargetPath: tentative,
        resolvedFile: tentative ? resolveFileCandidate(rootDir, tentative) : null,
      };
    }
  }
  return base;
};

export const collectManifestEntrypoints = (manifest, baseDir, out) => {
  const addTarget = (v) => {
    if (typeof v === "string")
      out.add(NodePath.posix.normalize(NodePath.posix.join(baseDir, toPosix(v))));
    else if (Array.isArray(v)) v.forEach(addTarget);
    else if (v && typeof v === "object") Object.values(v).forEach(addTarget);
  };
  addTarget(manifest?.exports);
  addTarget(manifest?.main);
  addTarget(manifest?.module);
};

const collectPackageEntryFiles = (rootDir, workspaces, allFiles) => {
  const out = new Set();
  for (const ws of workspaces) collectManifestEntrypoints(ws.manifest, ws.dir, out);
  for (const relPath of allFiles) {
    if (relPath !== "package.json" && !relPath.endsWith("/package.json")) continue;
    const baseDir = NodePath.posix.dirname(relPath);
    try {
      collectManifestEntrypoints(
        JSON.parse(NodeFS.readFileSync(NodePath.join(rootDir, relPath), "utf8")),
        baseDir === "." ? "" : baseDir,
        out,
      );
    } catch {
      /* Ignore malformed fixture manifests. */
    }
  }
  return out;
};

const walkDirectoryTree = (rootDir, startRel, ignoreDirs, ignoreRelPaths, outFiles, outDirs) => {
  if (ignoreRelPaths.has(startRel)) return;
  const absStart = NodePath.join(rootDir, startRel);
  if (!NodeFS.existsSync(absStart)) return;
  outDirs.push(startRel);
  const entries = NodeFS.readdirSync(absStart, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (ignoreDirs.has(entry.name)) continue;
    const relPath = startRel ? `${startRel}/${entry.name}` : entry.name;
    if (ignoreRelPaths.has(relPath)) continue;
    if (entry.isDirectory())
      walkDirectoryTree(rootDir, relPath, ignoreDirs, ignoreRelPaths, outFiles, outDirs);
    else if (entry.isFile()) outFiles.push(relPath);
  }
};

const filterGitIgnoredPaths = (rootDir, relPaths) => {
  if (relPaths.length === 0) return relPaths;
  let realRoot;
  try {
    realRoot = NodeFS.realpathSync(rootDir);
  } catch {
    return relPaths;
  }
  const top = NodeChildProcess.spawnSync("git", ["-C", rootDir, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  });
  if (top.status !== 0) return relPaths;
  let realTop;
  try {
    realTop = NodeFS.realpathSync(top.stdout.trim());
  } catch {
    return relPaths;
  }
  if (realTop !== realRoot) return relPaths;
  const check = NodeChildProcess.spawnSync(
    "git",
    ["-C", rootDir, "check-ignore", "-z", "--stdin"],
    {
      input: `${relPaths.join("\0")}\0`,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (check.status !== 0 && check.status !== 1) return relPaths;
  if (!check.stdout) return relPaths;
  const ignored = new Set();
  for (const entry of check.stdout.split("\0")) {
    if (entry) ignored.add(toPosix(entry));
  }
  return ignored.size === 0 ? relPaths : relPaths.filter((rel) => !ignored.has(rel));
};

const DEFAULT_SOURCE_ROOTS = [
  "apps",
  "packages",
  "scripts",
  "evals",
  "infra",
  "oxlint-plugin-exodus",
  ".github",
  ".agents",
  ".devcontainer",
];

const DEFAULT_ROOT_FILES = [
  ".env.example",
  ".pnpmfile.cjs",
  "AGENTS.md",
  "README.md",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "tsconfig.json",
  "vite.config.ts",
  "knip.jsonc",
  "exodus.json",
];

export const collectRepositoryGraph = (rootDir, options = {}) => {
  const sourceRoots = options.sourceRoots ?? DEFAULT_SOURCE_ROOTS;
  const rootFiles = options.rootFiles ?? DEFAULT_ROOT_FILES;
  const ignoreDirs = new Set([...DEFAULT_IGNORE_DIRS, ...(options.ignoreDirectories ?? [])]);
  const ignoreRelPaths = new Set([
    ...DEFAULT_IGNORE_REL_PATHS,
    ...(options.ignoreRelativePaths ?? []),
  ]);
  const workspaces = discoverWorkspaces(rootDir);
  const aliases = discoverTsconfigAliases(rootDir, workspaces);

  const walkedFiles = [];
  const walkedDirs = [];
  for (const root of sourceRoots)
    walkDirectoryTree(rootDir, toPosix(root), ignoreDirs, ignoreRelPaths, walkedFiles, walkedDirs);
  for (const file of rootFiles) {
    const rel = toPosix(file);
    if (ignoreRelPaths.has(rel) || walkedFiles.includes(rel)) continue;
    const abs = NodePath.join(rootDir, file);
    if (NodeFS.existsSync(abs) && NodeFS.statSync(abs).isFile()) walkedFiles.push(rel);
  }
  const allFiles = filterGitIgnoredPaths(rootDir, walkedFiles);
  const allDirs = filterGitIgnoredPaths(rootDir, walkedDirs);

  const packageEntryFiles = collectPackageEntryFiles(rootDir, workspaces, allFiles);
  const files = new Map();
  for (const relPath of allFiles) {
    const ext = NodePath.posix.extname(relPath);
    if (ext === ".css") {
      const { dependencies, colorLiterals, syntaxError } = inspectStylesheet(
        relPath,
        NodeFS.readFileSync(NodePath.join(rootDir, relPath), "utf8"),
      );
      files.set(relPath, {
        path: relPath,
        dir: NodePath.posix.dirname(relPath),
        ext,
        colorLiterals,
        syntaxError,
        edges: dependencies.map((edge) =>
          resolveImportEdge(rootDir, relPath, edge, workspaces, aliases),
        ),
      });
      continue;
    }
    if (!CODE_EXTENSIONS.has(ext) || isDeclarationFile(relPath)) continue;
    const text = NodeFS.readFileSync(NodePath.join(rootDir, relPath), "utf8");
    const sourceFile = createTsSourceFile(relPath, text);
    const isTest = isTestOrFixturePath(relPath);
    const isTestkit = isTestkitPath(relPath);
    const isGenerated = isGeneratedCodePath(relPath);
    const edges = extractDependenciesFromSourceFile(sourceFile).map((edge) =>
      resolveImportEdge(rootDir, relPath, edge, workspaces, aliases),
    );
    const functions =
      !isTest && !isTestkit && !isGenerated
        ? extractFunctionLengthsFromSourceFile(sourceFile)
        : new Map();
    const isPureBarrel = INDEX_BASENAME_RE.test(relPath)
      ? isPureReExportBarrelSourceFile(sourceFile)
      : false;
    files.set(relPath, {
      path: relPath,
      dir: NodePath.posix.dirname(relPath),
      ext,
      lines: countFileLines(text),
      isTest,
      isTestkit,
      isGenerated,
      isPureBarrel,
      functions,
      edges,
    });
  }

  return {
    rootDir,
    workspaces,
    aliases,
    packageEntryFiles,
    allFiles,
    directories: allDirs.sort(),
    files,
  };
};

export const findStronglyConnectedComponents = (nodes, adjacency) => {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const components = [];

  const visit = (node) => {
    indices.set(node, index);
    lowlink.set(node, index++);
    stack.push(node);
    onStack.add(node);
    for (const neighbor of adjacency.get(node) ?? []) {
      if (!indices.has(neighbor)) {
        visit(neighbor);
        lowlink.set(node, Math.min(lowlink.get(node), lowlink.get(neighbor)));
      } else if (onStack.has(neighbor)) {
        lowlink.set(node, Math.min(lowlink.get(node), indices.get(neighbor)));
      }
    }
    if (lowlink.get(node) === indices.get(node)) {
      const comp = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        comp.push(member);
      } while (member !== node);
      if (comp.length > 1 || (adjacency.get(node)?.has(node) ?? false))
        components.push(comp.sort());
    }
  };

  for (const node of [...nodes].sort()) if (!indices.has(node)) visit(node);
  return components.sort((a, b) => a[0].localeCompare(b[0]));
};
