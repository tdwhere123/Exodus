import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import ts from "typescript-legacy";

export const DEFAULT_IGNORE_DIRS = new Set(
  "node_modules .git dist dist-electron .repos .t3 .exodus .codegraph .worktrees coverage build .alchemy .astro .generated .tanstack vendor".split(
    " ",
  ),
);
export const CODE_EXTENSIONS = new Set(".ts .tsx .mts .cts .js .jsx .mjs .cjs".split(" "));

const TEST_SUFFIX_RE =
  /\.(?:test|spec|testkit|fixture|test-fixtures|bench|testing|test-support)\.[cm]?[jt]sx?$/i;
const TEST_SEGMENT_RE =
  /(?:^|\/)(?:test|tests|testkit|testing|fixtures|testUtils|testFixtures|integration|scenarios|__tests__|__mocks__)\//;
const TESTKIT_SUFFIX_RE = /\.(?:testkit|fixture|test-fixtures)\.[cm]?[jt]sx?$/i;
const TESTKIT_SEGMENT_RE = /(?:^|\/)(?:testkit|testFixtures|fixtures)\//;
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
const EXPORT_CONDITIONS = ["import", "types", "default", "node", "browser", "require"];

export const toPosix = (filePath) => filePath.replaceAll("\\", "/");

export const countFileLines = (text) => {
  if (text.length === 0) return 0;
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  return trimmed.length === 0 ? 1 : trimmed.split(/\r?\n/).length;
};

export const isDeclarationFile = (relPath) =>
  relPath.endsWith(".d.ts") || relPath.endsWith(".d.mts") || relPath.endsWith(".d.cts");

export const isTestOrFixturePath = (relPath) =>
  TEST_SUFFIX_RE.test(relPath) ||
  TEST_SEGMENT_RE.test(relPath) ||
  relPath.startsWith("packages/provider-testing/") ||
  relPath.startsWith("packages/source-control-testing/");

export const isTestkitPath = (relPath) =>
  TESTKIT_SUFFIX_RE.test(relPath) ||
  TESTKIT_SEGMENT_RE.test(relPath) ||
  relPath.startsWith("packages/provider-testing/") ||
  relPath.startsWith("packages/source-control-testing/");

export const isGeneratedCodePath = (relPath) => GENERATED_FILE_RE.test(relPath);

const scriptKindForPath = (filePath) => {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (filePath.endsWith(".js") || filePath.endsWith(".mjs") || filePath.endsWith(".cjs"))
    return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
};

const isImportClauseTypeOnly = (clause) => {
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (!clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
    const elts = clause.namedBindings.elements;
    return elts.length > 0 && elts.every((el) => el.isTypeOnly);
  }
  return false;
};

const isExportClauseTypeOnly = (node) => {
  if (node.isTypeOnly) return true;
  if (node.exportClause && ts.isNamedExports(node.exportClause)) {
    const elts = node.exportClause.elements;
    return elts.length > 0 && elts.every((el) => el.isTypeOnly);
  }
  return false;
};

export const extractModuleDependencies = (filePath, sourceText) => {
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(filePath),
  );
  const edges = [];
  const record = (node, rawSpecifier, kind) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    edges.push({ rawSpecifier, kind, line: line + 1 });
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      record(
        node,
        node.moduleSpecifier.text,
        isImportClauseTypeOnly(node.importClause) ? "type" : "runtime",
      );
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      record(node, node.moduleSpecifier.text, isExportClauseTypeOnly(node) ? "type" : "runtime");
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      record(node, node.moduleReference.expression.text, node.isTypeOnly ? "type" : "runtime");
    } else if (
      ts.isCallExpression(node) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")
      ) {
        record(node, node.arguments[0].text, "runtime");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return edges;
};

const parseWorkspaceGlobsFromYaml = (yamlText) => {
  const patterns = [];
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
      if (match?.[1] && !match[1].startsWith("!")) patterns.push(match[1]);
    }
  }
  return patterns;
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
  const patterns = NodeFS.existsSync(yamlPath)
    ? parseWorkspaceGlobsFromYaml(NodeFS.readFileSync(yamlPath, "utf8"))
    : ["apps/*", "packages/*", "infra/*", "evals", "oxlint-plugin-t3code", "scripts"];

  const seen = new Set();
  const workspaces = [];
  for (const pattern of patterns) {
    for (const relDir of expandWorkspacePattern(rootDir, pattern)) {
      if (seen.has(relDir)) continue;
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
        });
      } catch {
        // Ignore malformed fixture manifests when collecting graph metadata.
      }
    }
  }
  return workspaces.sort((a, b) => b.name.length - a.name.length || a.dir.localeCompare(b.dir));
};

const readTsconfigPathsForDir = (rootDir, relDir) => {
  const tsconfigPath = NodePath.join(rootDir, relDir, "tsconfig.json");
  if (!NodeFS.existsSync(tsconfigPath)) return [];
  const parsed = ts.parseConfigFileTextToJson(
    tsconfigPath,
    NodeFS.readFileSync(tsconfigPath, "utf8"),
  );
  const options = parsed.config?.compilerOptions;
  if (!options?.paths || typeof options.paths !== "object") return [];
  const baseUrl = typeof options.baseUrl === "string" ? options.baseUrl : ".";
  const resolvedBase = relDir
    ? NodePath.posix.normalize(NodePath.posix.join(relDir, toPosix(baseUrl)))
    : toPosix(baseUrl);

  return Object.entries(options.paths)
    .filter(([, targets]) => Array.isArray(targets) && targets.length > 0)
    .map(([pattern, targets]) => {
      const star = pattern.indexOf("*");
      return {
        scopeDir: relDir,
        prefix: star === -1 ? pattern : pattern.slice(0, star),
        suffix: star === -1 ? "" : pattern.slice(star + 1),
        hasWildcard: star !== -1,
        targets: targets.map((target) =>
          resolvedBase === "."
            ? NodePath.posix.normalize(toPosix(target))
            : NodePath.posix.normalize(NodePath.posix.join(resolvedBase, toPosix(target))),
        ),
      };
    });
};

export const discoverTsconfigAliases = (rootDir, workspaces) => [
  ...readTsconfigPathsForDir(rootDir, ""),
  ...workspaces.flatMap((ws) => readTsconfigPathsForDir(rootDir, ws.dir)),
];

export const resolveExportConditionTarget = (target) => {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const item of target) {
      const resolved = resolveExportConditionTarget(item);
      if (resolved) return resolved;
    }
    return null;
  }
  if (!target || typeof target !== "object") return null;
  for (const cond of EXPORT_CONDITIONS) {
    if (cond in target) {
      const resolved = resolveExportConditionTarget(target[cond]);
      if (resolved) return resolved;
    }
  }
  for (const value of Object.values(target)) {
    const resolved = resolveExportConditionTarget(value);
    if (resolved) return resolved;
  }
  return null;
};

export const resolveExportsSubpath = (exportsField, subpath) => {
  if (!exportsField) return null;
  if (typeof exportsField === "string") return subpath === "." ? exportsField : null;
  if (typeof exportsField !== "object") return null;

  const keys = Object.keys(exportsField);
  if (keys.length === 0) return null;
  const map = keys.some((key) => key.startsWith(".")) ? exportsField : { ".": exportsField };
  if (subpath in map) return resolveExportConditionTarget(map[subpath]);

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
  const template = resolveExportConditionTarget(best.rawTarget);
  return template ? template.replaceAll("*", best.captured) : null;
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
    for (const template of alias.targets) {
      const candidate = template.replaceAll("*", captured);
      const resolvedFile = resolveFileCandidate(rootDir, candidate);
      if (resolvedFile) return { resolvedFile, tentativeTargetPath: candidate };
    }
  }
  return null;
};

export const resolveImportEdge = (rootDir, fromFile, edge, workspaces, aliases) => {
  const cleanSpec = edge.rawSpecifier.split(/[?#]/, 1)[0] ?? edge.rawSpecifier;
  const base = {
    fromFile,
    rawSpecifier: edge.rawSpecifier,
    kind: edge.kind,
    line: edge.line,
    resolvedFile: null,
    tentativeTargetPath: null,
    targetPackage: null,
    isBuiltin: NodeModule.isBuiltin(cleanSpec),
  };
  if (base.isBuiltin) return base;

  if (
    cleanSpec.startsWith("./") ||
    cleanSpec.startsWith("../") ||
    cleanSpec === "." ||
    cleanSpec === ".."
  ) {
    const tentative = NodePath.posix.normalize(
      NodePath.posix.join(NodePath.posix.dirname(fromFile), cleanSpec),
    );
    return {
      ...base,
      tentativeTargetPath: tentative,
      resolvedFile: resolveFileCandidate(rootDir, tentative),
    };
  }

  const aliasMatch = resolveAliasTarget(rootDir, fromFile, cleanSpec, aliases);
  if (aliasMatch) return { ...base, ...aliasMatch };

  for (const ws of workspaces) {
    if (cleanSpec === ws.name || cleanSpec.startsWith(`${ws.name}/`)) {
      const subpath = cleanSpec === ws.name ? "." : `./${cleanSpec.slice(ws.name.length + 1)}`;
      let exportRel = resolveExportsSubpath(ws.manifest.exports, subpath);
      if (!exportRel && subpath === ".")
        exportRel = ws.manifest.types ?? ws.manifest.module ?? ws.manifest.main ?? null;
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

const walkDirectoryTree = (rootDir, startRel, ignoreDirs, outFiles, outDirs) => {
  const absStart = NodePath.join(rootDir, startRel);
  if (!NodeFS.existsSync(absStart)) return;
  outDirs.push(startRel);
  const entries = NodeFS.readdirSync(absStart, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (ignoreDirs.has(entry.name)) continue;
    const relPath = startRel ? `${startRel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walkDirectoryTree(rootDir, relPath, ignoreDirs, outFiles, outDirs);
    else if (entry.isFile()) outFiles.push(relPath);
  }
};

export const collectRepositoryGraph = (rootDir, options = {}) => {
  const sourceRoots = options.sourceRoots ?? ["apps", "packages", "scripts"];
  const ignoreDirs = new Set([...DEFAULT_IGNORE_DIRS, ...(options.ignoreDirectories ?? [])]);
  const workspaces = discoverWorkspaces(rootDir);
  const aliases = discoverTsconfigAliases(rootDir, workspaces);

  const allFiles = [];
  const allDirs = [];
  for (const root of sourceRoots)
    walkDirectoryTree(rootDir, toPosix(root), ignoreDirs, allFiles, allDirs);

  const files = new Map();
  for (const relPath of allFiles) {
    const ext = NodePath.posix.extname(relPath);
    if (!CODE_EXTENSIONS.has(ext) || isDeclarationFile(relPath)) continue;
    const text = NodeFS.readFileSync(NodePath.join(rootDir, relPath), "utf8");
    const edges = extractModuleDependencies(relPath, text).map((edge) =>
      resolveImportEdge(rootDir, relPath, edge, workspaces, aliases),
    );
    files.set(relPath, {
      path: relPath,
      dir: NodePath.posix.dirname(relPath),
      ext,
      lines: countFileLines(text),
      isTest: isTestOrFixturePath(relPath),
      isTestkit: isTestkitPath(relPath),
      isGenerated: isGeneratedCodePath(relPath),
      edges,
    });
  }

  return { rootDir, workspaces, aliases, allFiles, directories: allDirs.sort(), files };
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
