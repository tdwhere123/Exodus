// @effect-diagnostics nodeBuiltinImport:off - content guards read source files from the repository graph.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  INDEX_BASENAME_RE,
  collectManifestEntrypoints,
  findStronglyConnectedComponents,
  isTestOrFixturePath,
  stripSpecifierSuffix,
} from "./structureGraph.mjs";
import { compileGlob, matchesAnyGlob, matchesRootSet } from "./structureGlobs.mjs";

export const createCollector = (findings, rule) => (severity, file, message, extra) =>
  findings.push({ rule, severity, file, message, ...extra });

export const evaluateBannedDirectoriesAndRetiredPaths = (graph, policy) => {
  const findings = [];
  const dirRule = policy.bannedDirectories;
  if (dirRule) {
    const addDir = createCollector(findings, "banned-directories");
    const exact = new Set((dirRule.bannedExactNames ?? []).map((n) => n.toLowerCase()));
    const patterns = (dirRule.bannedNamePatterns ?? []).map((p) => new RegExp(p, "i"));
    const allowed = new Set(dirRule.allowedDirectories ?? []);
    const seen = new Set();

    for (const dirPath of graph.directories) {
      if (
        !matchesRootSet(dirPath, dirRule.roots) ||
        matchesAnyGlob(dirPath, dirRule.excludeDirectories) ||
        dirPath.startsWith("apps/web/android/app/src/main/java/") // Android Java package dirs mirror app id com.exodus.exodus
      )
        continue;
      const base = NodePath.posix.basename(dirPath);
      if (!exact.has(base.toLowerCase()) && !patterns.some((re) => re.test(base))) continue;
      if (allowed.has(dirPath)) seen.add(dirPath);
      else addDir("error", dirPath, `Banned directory name "${base}" at ${dirPath}`);
    }
    for (const s of allowed)
      if (!seen.has(s))
        addDir("stale-ratchet", s, `Stale banned-directory ratchet (directory removed): ${s}`);
  }

  const addRetired = createCollector(findings, "retired-paths");
  if (policy.retiredPaths !== undefined && !Array.isArray(policy.retiredPaths)) {
    addRetired("error", ".", "policy.retiredPaths must be an array of paths");
  } else {
    for (const retired of policy.retiredPaths ?? []) {
      if (NodeFS.existsSync(NodePath.join(graph.rootDir, retired))) {
        addRetired("error", retired, `Retired path must remain absent: ${retired}`);
      }
    }
  }
  return findings;
};

// Keep safety boundaries and their behavior tests visible to ordinary cleanup work.
export const evaluateProtectedPaths = (graph, policy) => {
  const findings = [];
  const add = createCollector(findings, "protected-paths");
  if (policy.protectedPaths === undefined) return findings;
  if (!Array.isArray(policy.protectedPaths)) {
    add("error", ".", "policy.protectedPaths must be an array of exact repository file paths");
    return findings;
  }
  const seen = new Set();
  for (const path of policy.protectedPaths) {
    if (
      typeof path !== "string" ||
      path.includes("\\") ||
      path.split("/").some((segment) => !segment || segment === "." || segment === "..") ||
      NodePath.posix.isAbsolute(path) ||
      NodePath.win32.isAbsolute(path) ||
      seen.has(path)
    ) {
      add(
        "error",
        ".",
        "policy.protectedPaths must contain distinct normalized relative file paths",
      );
      continue;
    }
    seen.add(path);
    const file = NodePath.join(graph.rootDir, path);
    if (!NodeFS.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      add("error", path, `Protected file must remain present: ${path}`);
    }
  }
  return findings;
};

const reportStale = (add, allowed, seen, formatMsg, getFile = () => ".", extraFor) => {
  for (const s of allowed) {
    if (!seen.has(s)) {
      const extra = typeof extraFor === "function" ? extraFor(s) : extraFor;
      add("stale-ratchet", getFile(s), formatMsg(s), extra);
    }
  }
};

export const cycleRoots = (rule) => rule.roots ?? (rule.root ? [rule.root] : []);

const checkCyclesInSubtree = (graph, rule, add) => {
  const roots = cycleRoots(rule);
  if (roots.length === 0) return;
  const prefixes = roots.map((r) => `${r.replace(/\/+$/, "")}/`);
  const reportFile = rule.root ?? roots[0];
  const nodes = [...graph.files.values()]
    .filter((f) => prefixes.some((p) => f.path.startsWith(p)) && (rule.includeTests || !f.isTest))
    .map((f) => f.path);
  const nodeSet = new Set(nodes);
  const buildAdj = (includeTypes) => {
    const adj = new Map();
    for (const filePath of nodes) {
      const targets = new Set();
      for (const edge of graph.files.get(filePath).edges) {
        if (
          edge.resolvedFile &&
          nodeSet.has(edge.resolvedFile) &&
          (includeTypes || edge.kind !== "type")
        )
          targets.add(edge.resolvedFile);
      }
      adj.set(filePath, targets);
    }
    return adj;
  };
  const checkKind = (observed, allowedList, kind) => {
    const allowed = new Set(allowedList ?? []);
    for (const key of observed) {
      if (!allowed.has(key))
        add("error", reportFile, `Disallowed ${kind} cycle in ${rule.id}: ${key}`, {
          ruleId: rule.id,
          details: { cycleKey: key, kind },
        });
    }
    reportStale(
      add,
      allowed,
      observed,
      (stale) => `Stale ${kind} cycle ratchet in ${rule.id} (cycle resolved): ${stale}`,
      () => reportFile,
      (stale) => ({ ruleId: rule.id, details: { cycleKey: stale, kind } }),
    );
  };
  const runtimeKeys = new Set(
    rule.checkRuntime !== false
      ? findStronglyConnectedComponents(nodes, buildAdj(false)).map((c) => c.join(" <-> "))
      : [],
  );
  checkKind(runtimeKeys, rule.allowedRuntimeCycles, "runtime");
  if (rule.checkType) {
    const typeKeys = new Set(
      findStronglyConnectedComponents(nodes, buildAdj(true))
        .map((c) => c.join(" <-> "))
        .filter((k) => !runtimeKeys.has(k)),
    );
    checkKind(typeKeys, rule.allowedTypeCycles, "type");
  }
};

export const evaluateCycles = (graph, policy) => {
  const findings = [];
  const add = createCollector(findings, "cycles");
  for (const rule of policy.cycles ?? []) checkCyclesInSubtree(graph, rule, add);
  return findings;
};

const matchRankBucket = (relPath, ranks) => {
  for (const entry of ranks) {
    for (const bucket of entry.buckets) {
      if (bucket.endsWith("/") ? relPath.startsWith(bucket) : relPath === bucket) {
        return { rank: entry.rank, bucket };
      }
    }
  }
  return null;
};

export const matchesExternalPrefix = (relPath, prefix) =>
  prefix.endsWith("/")
    ? relPath.startsWith(prefix)
    : relPath === prefix || relPath.startsWith(`${prefix}/`);

const checkInternalRankEdge = (ctx, file, fromRank, edge) => {
  const { rule, prefix, add, seenUpward, seenSame, allowedUpward, allowedSame } = ctx;
  const toRank = matchRankBucket(edge.resolvedFile.slice(prefix.length), rule.ranks);
  if (!toRank) return;
  const edgeKey = `${file.path} -> ${edge.resolvedFile}`;
  const failEdge = (msg) =>
    add("error", file.path, msg, { ruleId: rule.id, line: edge.line, details: { edgeKey } });
  const explicit = (rule.forbiddenEdges ?? []).find(
    (x) => x.from === fromRank.bucket && x.to === toRank.bucket,
  );
  if (explicit) {
    failEdge(
      `Forbidden rank direction ${fromRank.bucket} -> ${toRank.bucket} (${explicit.reason ?? "disallowed"}): ${edgeKey}`,
    );
    return;
  }
  if (fromRank.rank < toRank.rank) {
    seenUpward.add(edgeKey);
    if (!allowedUpward.has(edgeKey))
      failEdge(
        `Lower rank ${fromRank.rank} (${fromRank.bucket}) imports higher rank ${toRank.rank} (${toRank.bucket}): ${edgeKey}`,
      );
  } else if (
    rule.forbidSameRankCrossBucket &&
    fromRank.rank === toRank.rank &&
    fromRank.bucket !== toRank.bucket
  ) {
    seenSame.add(edgeKey);
    if (!allowedSame.has(edgeKey))
      failEdge(
        `Same-rank cross-bucket import in rank ${fromRank.rank} (${fromRank.bucket} -> ${toRank.bucket}): ${edgeKey}`,
      );
  }
};

const evaluateDirectoryRankRule = (graph, rule, add) => {
  const prefix = `${rule.root.replace(/\/+$/, "")}/`;
  const allowedUpward = new Set(rule.allowedUpwardEdges ?? []);
  const allowedSame = new Set(rule.allowedSameRankEdges ?? []);
  const allowedExternal = new Set(rule.allowedExternalImports ?? []);
  const seenUpward = new Set();
  const seenSame = new Set();
  const seenExternal = new Set();
  const ctx = { rule, prefix, add, seenUpward, seenSame, allowedUpward, allowedSame };

  const extConfig = rule.externalImports ?? null;
  const extScopeRoot = (extConfig?.scopeRoot ?? "").replace(/\/+$/, "");
  const extScopePrefix = extScopeRoot ? `${extScopeRoot}/` : "";
  const normExt = (list) =>
    (list ?? []).map((p) =>
      extScopePrefix && p.startsWith(extScopePrefix) ? p.slice(extScopePrefix.length) : p,
    );
  const forbidExtPrefixes = normExt(extConfig?.forbidExternalPrefixes);
  const allowedExtPrefixes = extConfig?.allowedExternalPrefixes
    ? normExt(extConfig.allowedExternalPrefixes)
    : null;

  const excluded = (filePath) =>
    (!rule.includeTests && isTestOrFixturePath(filePath)) ||
    matchesAnyGlob(filePath, rule.excludePaths);
  const paths = rule.requireAllFilesAssigned ? graph.allFiles : graph.files.keys();
  for (const filePath of paths) {
    if (!filePath.startsWith(prefix) || excluded(filePath)) continue;
    const relative = filePath.slice(prefix.length);
    const fromRank = matchRankBucket(relative, rule.ranks);
    if (!fromRank && rule.requireAllFilesAssigned)
      add("error", filePath, `Unassigned file outside rank buckets in ${rule.id}: ${relative}`, {
        ruleId: rule.id,
      });
    const file = graph.files.get(filePath);
    if (!file) continue;

    for (const edge of file.edges) {
      if (rule.checkTypeEdges === false && edge.kind === "type") continue;
      if (edge.resolvedFile?.startsWith(prefix)) {
        if (fromRank && !excluded(edge.resolvedFile))
          checkInternalRankEdge(ctx, file, fromRank, edge);
        continue;
      }
      if (!extConfig) continue;
      const targetPath = edge.resolvedFile ?? edge.tentativeTargetPath;
      if (
        !targetPath ||
        targetPath.startsWith(prefix) ||
        (extScopePrefix && !targetPath.startsWith(extScopePrefix))
      )
        continue;
      const target = edge.resolvedFile ? graph.files.get(edge.resolvedFile) : null;
      if (target && !rule.includeTests && target.isTest) continue;
      const targetRel = extScopePrefix ? targetPath.slice(extScopePrefix.length) : targetPath;
      const hitForbidden = forbidExtPrefixes.some((p) => matchesExternalPrefix(targetRel, p));
      const outsideAllowed =
        allowedExtPrefixes !== null &&
        !allowedExtPrefixes.some((p) => matchesExternalPrefix(targetRel, p));
      if (!hitForbidden && !outsideAllowed) continue;

      const edgeKey = `${file.path} -> ${targetPath}`;
      seenExternal.add(edgeKey);
      if (!allowedExternal.has(edgeKey)) {
        const reason = hitForbidden
          ? `Forbidden external import from ${rule.id} into restricted server boundary: ${edgeKey}`
          : `External import from ${rule.id} outside allowedExternalPrefixes: ${edgeKey}`;
        add("error", file.path, reason, {
          ruleId: rule.id,
          line: edge.line,
          details: { edgeKey, targetPath },
        });
      }
    }
  }

  const stale = (label, allowed, seen) =>
    reportStale(
      add,
      allowed,
      seen,
      (s) => `Stale ${label} ratchet in ${rule.id}: ${s}`,
      () => rule.root,
      { ruleId: rule.id },
    );
  stale("upward-edge", allowedUpward, seenUpward);
  stale("same-rank", allowedSame, seenSame);
  stale("external-import", allowedExternal, seenExternal);
};

export const evaluateDirectoryRanks = (graph, policy) => {
  const findings = [];
  const add = createCollector(findings, "directory-ranks");
  for (const rule of policy.directoryRanks ?? []) {
    const buckets = rule.ranks.flatMap((entry) => entry.buckets).sort();
    const previousCount = findings.length;
    for (const [index, bucket] of buckets.entries()) {
      for (let nextIndex = index + 1; nextIndex < buckets.length; nextIndex += 1) {
        const next = buckets[nextIndex];
        if (bucket !== next && !(bucket.endsWith("/") && next.startsWith(bucket))) break;
        add(
          "error",
          rule.root,
          `Overlapping rank buckets in ${rule.id}: "${bucket}" and "${next}"`,
          {
            ruleId: rule.id,
          },
        );
      }
    }
    if (findings.length === previousCount) evaluateDirectoryRankRule(graph, rule, add);
  }
  return findings;
};

const normalizedEdgeSpecifier = (edge) =>
  edge.normalizedSpecifier ?? stripSpecifierSuffix(edge.rawSpecifier);

const isTestkitSpecifier = (specifier) =>
  /(?:^|[/#])testkit(?:\.[cm]?[jt]sx?)?(?:\/|$)/.test(specifier) ||
  /\.testkit(?:\.[cm]?[jt]sx?)?$/.test(specifier);

export const evaluateTestkitIsolation = (graph, policy) => {
  const config = policy.testkitIsolation;
  if (!config) return [];
  const findings = [];
  const add = createCollector(findings, "testkit-isolation");
  const allowed = new Set(config.allowedImports ?? []);
  const seen = new Set();
  const prodMatchers = (config.productionRoots ?? ["apps/*/src", "packages/*/src"]).map((r) =>
    compileGlob(r.endsWith("/**") ? r : `${r}/**`),
  );
  const testkitMatchers = (config.testkitMatchers ?? []).map(compileGlob);
  for (const file of graph.files.values()) {
    if (file.isTest || file.isTestkit || !prodMatchers.some((match) => match(file.path))) continue;
    for (const edge of file.edges) {
      const targetPath = edge.resolvedFile ?? edge.tentativeTargetPath ?? "";
      const target = edge.resolvedFile ? graph.files.get(edge.resolvedFile) : null;
      const normalizedSpec = normalizedEdgeSpecifier(edge);
      const isKit =
        target?.isTestkit ||
        target?.isTest ||
        (targetPath !== "" && testkitMatchers.some((match) => match(targetPath))) ||
        isTestkitSpecifier(normalizedSpec);
      if (!isKit) continue;
      const edgeKey = `${file.path} -> ${edge.resolvedFile ?? edge.rawSpecifier}`;
      seen.add(edgeKey);
      if (!allowed.has(edgeKey)) {
        add("error", file.path, `Production module imports testkit/test helper: ${edgeKey}`, {
          line: edge.line,
          details: { edgeKey },
        });
      }
    }
  }
  reportStale(add, allowed, seen, (s) => `Stale testkit isolation ratchet entry: ${s}`);
  return findings;
};

export const evaluatePackageManifests = (graph, policy) => {
  const findings = [];
  const add = createCollector(findings, "package-manifests");
  for (const rule of policy.packageManifestRules ?? []) {
    const matched = graph.workspaces.filter(
      (ws) => matchesAnyGlob(ws.dir, rule.packages) || matchesAnyGlob(ws.name, rule.packages),
    );
    const allowed = new Set(rule.allowedPackages ?? []);
    const seen = new Set();
    for (const ws of matched) {
      const exports = ws.manifest.exports;
      if (rule.forbidRootExport) {
        const hasRoot =
          typeof exports === "string" ||
          (exports &&
            typeof exports === "object" &&
            ("." in exports || !Object.keys(exports).some((k) => k.startsWith(".")))) ||
          typeof ws.manifest.main === "string";
        if (hasRoot)
          add("error", ws.manifestPath, `${ws.name} must not expose a root barrel export (".")`, {
            ruleId: rule.id,
          });
      }
      if (
        rule.forbidWildcardExports &&
        exports &&
        typeof exports === "object" &&
        Object.keys(exports).some((key) => key.includes("*"))
      ) {
        add("error", ws.manifestPath, `${ws.name} must not expose wildcard subpath exports`, {
          ruleId: rule.id,
        });
      }
      if (rule.forbiddenDependencies?.length) {
        const deps = [
          ...Object.keys(ws.manifest.dependencies ?? {}),
          ...Object.keys(ws.manifest.peerDependencies ?? {}),
          ...(rule.includeDevDependencies ? Object.keys(ws.manifest.devDependencies ?? {}) : []),
        ];
        for (const dep of deps) {
          if (!matchesAnyGlob(dep, rule.forbiddenDependencies)) continue;
          const entryKey = `${ws.dir} -> ${dep}`;
          seen.add(entryKey);
          if (allowed.has(ws.dir)) seen.add(ws.dir);
          else if (!allowed.has(entryKey)) {
            add(
              "error",
              ws.manifestPath,
              `${ws.name} declares forbidden manifest dependency "${dep}" (${rule.description ?? rule.id})`,
              { ruleId: rule.id, details: { entryKey } },
            );
          }
        }
      }
    }
    reportStale(
      add,
      allowed,
      seen,
      (s) => `Stale package manifest dependency ratchet in ${rule.id}: ${s}`,
      (s) => s,
      { ruleId: rule.id },
    );
  }
  return findings;
};

const siblingUnder = (path, root) => {
  const prefix = `${root}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length).split("/", 1)[0] : undefined;
};

export const evaluateStylesheetColors = (graph, policy) => {
  const findings = [];
  const rule = policy.cssColorTokenGuard;
  if (!rule) return findings;
  const add = createCollector(findings, "css-color-tokens");
  for (const file of graph.files.values()) {
    if (file.ext !== ".css" || !matchesAnyGlob(file.path, rule.paths)) continue;
    if (file.syntaxError)
      add("error", file.path, file.syntaxError.message, { line: file.syntaxError.line });
    if ((rule.tokenFiles ?? []).includes(file.path)) continue;
    for (const { literal, line } of file.colorLiterals)
      add("error", file.path, `Use a semantic --ex-* token for this color: ${literal}`, { line });
  }
  return findings;
};

export const evaluateDisallowedImports = (graph, policy) => {
  const findings = [];
  const add = createCollector(findings, "disallowed-imports");
  for (const rule of policy.disallowedImports ?? []) {
    const specRegexes = (rule.forbidSpecifiers ?? []).map((p) => new RegExp(p));
    const specGlobs = (rule.forbidPackageSubpathPatterns ?? []).map(compileGlob);
    const excludedTargetPaths = [
      ...(rule.allowTargetPaths ?? []),
      ...(rule.excludeTargetPaths ?? []),
    ];
    const allowed = new Set(rule.allowedEdges ?? []);
    const publicEntries = new Set(rule.publicEntries ?? []);
    const seen = new Set();
    const workspaces =
      rule.allowSamePackageSelfImport === true
        ? [...graph.workspaces].sort((a, b) => b.dir.length - a.dir.length)
        : [];
    for (const file of graph.files.values()) {
      if (
        !matchesAnyGlob(file.path, rule.from) ||
        (!rule.includeTests && (file.isTest || file.isTestkit)) ||
        (rule.excludeFrom && matchesAnyGlob(file.path, rule.excludeFrom))
      )
        continue;
      const sourceWorkspace = workspaces.find((ws) => file.path.startsWith(`${ws.dir}/`));
      const sourceSibling =
        rule.forbidCrossSiblingUnder && siblingUnder(file.path, rule.forbidCrossSiblingUnder);
      for (const edge of file.edges) {
        if (rule.checkTypeEdges === false && edge.kind === "type") continue;
        const targetPath = edge.resolvedFile ?? edge.tentativeTargetPath ?? "";
        const normalizedSpec = normalizedEdgeSpecifier(edge);
        const targetSibling =
          rule.forbidCrossSiblingUnder &&
          (sourceSibling || rule.publicEntries !== undefined) &&
          siblingUnder(targetPath, rule.forbidCrossSiblingUnder);
        const hit =
          (targetSibling && sourceSibling !== targetSibling && !publicEntries.has(targetPath)) ||
          (rule.forbidBuiltins && edge.isBuiltin) ||
          specRegexes.some((re) => re.test(normalizedSpec)) ||
          specGlobs.some((match) => match(normalizedSpec)) ||
          (targetPath !== "" && matchesAnyGlob(targetPath, rule.forbidTargetPaths)) ||
          (edge.targetPackage !== null &&
            matchesAnyGlob(edge.targetPackage, rule.forbidTargetPackages));
        if (
          !hit ||
          (sourceWorkspace &&
            (edge.targetPackage === sourceWorkspace.name ||
              targetPath.startsWith(`${sourceWorkspace.dir}/`))) ||
          (excludedTargetPaths.length > 0 &&
            targetPath !== "" &&
            matchesAnyGlob(targetPath, excludedTargetPaths))
        )
          continue;
        const specKey = `${file.path} -> ${edge.rawSpecifier}`;
        const targetKey = targetPath ? `${file.path} -> ${targetPath}` : specKey;
        const allowKey = allowed.has(specKey) ? specKey : allowed.has(targetKey) ? targetKey : null;
        if (allowKey) seen.add(allowKey);
        else
          add("error", file.path, `${rule.description ?? rule.id}: ${specKey}`, {
            ruleId: rule.id,
            line: edge.line,
            details: { edgeKey: specKey, targetPath: targetPath || null, kind: edge.kind },
          });
      }
    }
    reportStale(
      add,
      allowed,
      seen,
      (s) => `Stale disallowed-imports ratchet in ${rule.id}: ${s}`,
      () => ".",
      { ruleId: rule.id },
    );
  }
  return findings;
};

export const evaluatePrivateBarrels = (graph, policy) => {
  const config = policy.privateBarrels;
  if (!config) return [];
  const findings = [];
  const add = createCollector(findings, "private-barrels");
  const entrypoints = graph.packageEntryFiles instanceof Set ? graph.packageEntryFiles : new Set();
  if (!(graph.packageEntryFiles instanceof Set)) {
    for (const ws of graph.workspaces ?? [])
      collectManifestEntrypoints(ws.manifest, ws.dir, entrypoints);
  }
  const allowed = new Set(config.allowedBarrels ?? []);
  const seen = new Set();
  for (const file of graph.files.values()) {
    if (
      !matchesRootSet(file.path, config.roots) ||
      file.isTest ||
      file.isTestkit ||
      file.isGenerated ||
      matchesAnyGlob(file.path, config.excludePaths) ||
      !INDEX_BASENAME_RE.test(file.path) ||
      entrypoints.has(file.path) ||
      !file.isPureBarrel
    )
      continue;
    seen.add(file.path);
    if (!allowed.has(file.path))
      add("error", file.path, `Disallowed private re-export barrel: ${file.path}`);
  }
  reportStale(
    add,
    allowed,
    seen,
    (s) => `Stale private-barrel ratchet (removed or no longer a pure barrel): ${s}`,
    (s) => s,
  );
  return findings;
};

export const evaluateContentGuards = (graph, policy) => {
  const findings = [];
  const add = createCollector(findings, "content-guards");
  for (const rule of policy.contentGuards ?? []) {
    const regex = new RegExp(rule.pattern, rule.flags ?? "");
    const allowed = new Set(rule.allowedFiles ?? []);
    const seen = new Set();
    for (const file of graph.files.values()) {
      if (
        !matchesAnyGlob(file.path, rule.paths ?? []) ||
        (!rule.includeTests && (file.isTest || file.isTestkit)) ||
        (rule.excludePaths && matchesAnyGlob(file.path, rule.excludePaths))
      )
        continue;
      const text = NodeFS.readFileSync(NodePath.join(graph.rootDir, file.path), "utf8");
      regex.lastIndex = 0;
      if (!regex.test(text)) continue;
      if (allowed.has(file.path)) seen.add(file.path);
      else
        add(
          "error",
          file.path,
          `${rule.description ?? rule.id}: forbidden content in ${file.path}`,
          {
            ruleId: rule.id,
          },
        );
    }
    reportStale(
      add,
      allowed,
      seen,
      (s) => `Stale content-guard ratchet in ${rule.id}: ${s}`,
      (s) => s,
      { ruleId: rule.id },
    );
  }
  return findings;
};
