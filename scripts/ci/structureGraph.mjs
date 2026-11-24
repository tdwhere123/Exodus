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
const EXPORT_CONDITIONS = ["node", "import", "module", "browser", "default"];
const RUNTIME_EXPORT_CONDITION_SET = new Set(EXPORT_CONDITIONS);
const TYPE_EXPORT_CONDITION_SET = new Set(["types", ...EXPORT_CONDITIONS]);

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
  TESTKIT_BASENAME_RE.test(relPath) ||
  relPath.startsWith("packages/provider-testing/") ||
  relPath.startsWith("packages/source-control-testing/");

export const isTestkitPath = (relPath) =>
  TESTKIT_SUFFIX_RE.test(relPath) ||
  TESTKIT_SEGMENT_RE.test(relPath) ||
  TESTKIT_BASENAME_RE.test(relPath) ||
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

const createTsSourceFile = (filePath, sourceText) =>
  ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(filePath),
  );

const extractDependenciesFromSourceFile = (sourceFile) => {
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
        node.importClause?.isTypeOnly === true ? "type" : "runtime",
      );
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      record(node, node.moduleSpecifier.text, node.isTypeOnly === true ? "type" : "runtime");
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      record(node, node.moduleReference.expression.text, node.isTypeOnly ? "type" : "runtime");
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      record(node, node.argument.literal.text, "type");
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

export const extractModuleDependencies = (filePath, sourceText) =>
  extractDependenciesFromSourceFile(createTsSourceFile(filePath, sourceText));

const isEffectFnCallee = (c) =>
  (ts.isPropertyAccessExpression(c) && (c.name.text === "fn" || c.name.text === "fnUntraced")) ||
  (ts.isIdentifier(c) && (c.text === "fn" || c.text === "fnUntraced"));

const getNamedBindingParent = (expr) => {
  const p = expr.parent;
  if (!p) return null;
  if (ts.isVariableDeclaration(p) && p.initializer === expr && ts.isIdentifier(p.name))
    return p.name.text;
  if (
    ts.isPropertyAssignment(p) &&
    p.initializer === expr &&
    (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))
  )
    return p.name.text;
  return null;
};

const getNamedFunctionName = (node) => {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    return node.name && (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name))
      ? node.name.text
      : null;
  }
  const direct = getNamedBindingParent(node);
  if (direct) return direct;
  const p = node.parent;
  if (!ts.isCallExpression(p) || p.arguments[0] !== node) return null;
  if (
    ts.isCallExpression(p.expression) &&
    isEffectFnCallee(p.expression.expression) &&
    p.expression.arguments[0] &&
    ts.isStringLiteralLike(p.expression.arguments[0])
  )
    return p.expression.arguments[0].text;
  return isEffectFnCallee(p.expression) ? getNamedBindingParent(p) : null;
};

const extractFunctionLengthsFromSourceFile = (sourceFile) => {
  const lengths = new Map();
  const visit = (node) => {
    const isFn =
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node);
    if (isFn && node.body) {
      const name = getNamedFunctionName(node);
      if (name) {
        const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line;
        const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;
        const lines = endLine - startLine + 1;
        lengths.set(name, Math.max(lengths.get(name) ?? 0, lines));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return lengths;
};

export const extractFunctionLengths = (filePath, sourceText) =>
  extractFunctionLengthsFromSourceFile(createTsSourceFile(filePath, sourceText));

const isCjsRequire = (n) =>
  (ts.isCallExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === "require" &&
    n.arguments.length === 1 &&
    ts.isStringLiteralLike(n.arguments[0])) ||
  (ts.isPropertyAccessExpression(n) && isCjsRequire(n.expression));

const addBindingNames = (nameNode, out) => {
  if (ts.isIdentifier(nameNode)) out.add(nameNode.text);
  else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode))
    for (const el of nameNode.elements) if (el?.name) addBindingNames(el.name, out);
};

const isCjsExportsLhs = (n) => {
  if (!ts.isPropertyAccessExpression(n)) return false;
  const e = n.expression;
  if (ts.isIdentifier(e))
    return (e.text === "module" && n.name.text === "exports") || e.text === "exports";
  return (
    ts.isPropertyAccessExpression(e) &&
    ts.isIdentifier(e.expression) &&
    e.expression.text === "module" &&
    e.name.text === "exports"
  );
};

const isCjsReExportRhs = (n, bindings) => {
  if (isCjsRequire(n)) return true;
  if (ts.isIdentifier(n)) return bindings.has(n.text);
  if (ts.isPropertyAccessExpression(n)) return isCjsReExportRhs(n.expression, bindings);
  return (
    ts.isObjectLiteralExpression(n) &&
    n.properties.length > 0 &&
    n.properties.every((p) =>
      ts.isSpreadAssignment(p)
        ? isCjsReExportRhs(p.expression, bindings)
        : ts.isShorthandPropertyAssignment(p)
          ? bindings.has(p.name.text)
          : ts.isPropertyAssignment(p) && isCjsReExportRhs(p.initializer, bindings),
    )
  );
};

const isPureReExportBarrelSourceFile = (sourceFile) => {
  if (sourceFile.statements.length === 0) return false;
  const bindings = new Set();
  let hasExport = false;
  for (const st of sourceFile.statements) {
    if (ts.isExportDeclaration(st)) hasExport = true;
    else if (
      (ts.isImportDeclaration(st) && Boolean(st.importClause)) ||
      (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression))
    )
      continue;
    else if (ts.isVariableStatement(st)) {
      if (
        !st.declarationList.declarations.every(
          (d) =>
            d.initializer &&
            isCjsRequire(d.initializer) &&
            (addBindingNames(d.name, bindings), true),
        )
      )
        return false;
    } else if (
      ts.isExpressionStatement(st) &&
      ts.isBinaryExpression(st.expression) &&
      st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isCjsExportsLhs(st.expression.left) &&
      isCjsReExportRhs(st.expression.right, bindings)
    )
      hasExport = true;
    else return false;
  }
  return hasExport;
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

const normalizeRelJoin = (baseRel, subRel) => {
  const cleanSub = toPosix(subRel);
  const joined = baseRel ? NodePath.posix.join(baseRel, cleanSub) : cleanSub;
  const normalized = NodePath.posix.normalize(joined);
  return normalized === "." ? "" : normalized;
};

const relDirFromAbs = (rootDir, absDir) => {
  const rel = toPosix(NodePath.relative(NodePath.resolve(rootDir), NodePath.resolve(absDir)));
  return rel === "" || rel === "." ? "" : rel;
};

const resolveExtendsTsconfig = (fromTsconfigAbs, extSpec) => {
  if (typeof extSpec !== "string" || extSpec.length === 0) return null;
  if (extSpec.startsWith("./") || extSpec.startsWith("../") || NodePath.isAbsolute(extSpec)) {
    const base = NodePath.isAbsolute(extSpec)
      ? extSpec
      : NodePath.resolve(NodePath.dirname(fromTsconfigAbs), extSpec);
    for (const candidate of [base, `${base}.json`, NodePath.join(base, "tsconfig.json")]) {
      try {
        if (NodeFS.statSync(candidate).isFile()) return candidate;
      } catch {
        // Ignore missing extends candidate.
      }
    }
    return null;
  }
  const req = NodeModule.createRequire(fromTsconfigAbs);
  const candidates = extSpec.endsWith(".json")
    ? [extSpec]
    : [extSpec, `${extSpec}.json`, `${extSpec}/tsconfig.json`];
  for (const candidate of candidates) {
    try {
      const resolved = req.resolve(candidate);
      if (NodeFS.statSync(resolved).isFile()) return resolved;
    } catch {
      // Ignore unresolvable package extends candidate.
    }
  }
  return null;
};

const readMergedTsconfigOptions = (rootDir, absTsconfigPath, visited = new Set()) => {
  const realKey = NodePath.resolve(absTsconfigPath);
  const empty = { baseUrlDir: null, paths: null, pathsDir: null };
  if (visited.has(realKey) || !NodeFS.existsSync(absTsconfigPath)) return empty;
  const nextVisited = new Set(visited);
  nextVisited.add(realKey);

  const parsed = ts.parseConfigFileTextToJson(
    absTsconfigPath,
    NodeFS.readFileSync(absTsconfigPath, "utf8"),
  );
  const config = parsed.config;
  if (!config || typeof config !== "object") return empty;

  const merged = { ...empty };
  const extendsList = Array.isArray(config.extends)
    ? config.extends
    : typeof config.extends === "string"
      ? [config.extends]
      : [];
  for (const extSpec of extendsList) {
    const baseAbs = resolveExtendsTsconfig(absTsconfigPath, extSpec);
    if (!baseAbs) continue;
    const base = readMergedTsconfigOptions(rootDir, baseAbs, nextVisited);
    if (base.baseUrlDir !== null) merged.baseUrlDir = base.baseUrlDir;
    if (base.paths !== null) {
      merged.paths = base.paths;
      merged.pathsDir = base.pathsDir;
    }
  }

  const tsconfigRelDir = relDirFromAbs(rootDir, NodePath.dirname(absTsconfigPath));
  const options = config.compilerOptions;
  if (options && typeof options === "object") {
    if (typeof options.baseUrl === "string") {
      merged.baseUrlDir = normalizeRelJoin(tsconfigRelDir, options.baseUrl);
    }
    if (options.paths && typeof options.paths === "object") {
      merged.paths = options.paths;
      merged.pathsDir = tsconfigRelDir;
    }
  }
  return merged;
};

const readTsconfigPathsForDir = (rootDir, relDir) => {
  const tsconfigPath = NodePath.join(rootDir, relDir, "tsconfig.json");
  if (!NodeFS.existsSync(tsconfigPath)) return [];
  const merged = readMergedTsconfigOptions(rootDir, tsconfigPath);
  if (!merged.paths || typeof merged.paths !== "object") return [];
  const resolvedBase = merged.baseUrlDir ?? merged.pathsDir ?? relDir;

  return Object.entries(merged.paths)
    .filter(([, targets]) => Array.isArray(targets) && targets.length > 0)
    .map(([pattern, targets]) => {
      const star = pattern.indexOf("*");
      return {
        scopeDir: relDir,
        prefix: star === -1 ? pattern : pattern.slice(0, star),
        suffix: star === -1 ? "" : pattern.slice(star + 1),
        hasWildcard: star !== -1,
        targets: targets.map((target) => normalizeRelJoin(resolvedBase, target) || "."),
      };
    });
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

  const packageEntryFiles = collectPackageEntryFiles(rootDir, workspaces, allFiles);
  const files = new Map();
  for (const relPath of allFiles) {
    const ext = NodePath.posix.extname(relPath);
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
