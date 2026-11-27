import {
  INDEX_BASENAME_RE,
  collectManifestEntrypoints,
  findStronglyConnectedComponents,
  isTestOrFixturePath,
  stripSpecifierSuffix,
} from "./structureGraph.mjs";
import {
  compileGlob,
  isValidOwnerScope,
  matchesAnyGlob,
  matchesRootSet,
} from "./structureGlobs.mjs";

export const createCollector = (findings, rule) => (severity, file, message, extra) =>
  findings.push({ rule, severity, file, message, ...extra });

const reportStale = (add, allowed, seen, formatMsg, getFile = () => ".", extraFor) => {
  for (const s of allowed) {
    if (!seen.has(s)) {
      const extra = typeof extraFor === "function" ? extraFor(s) : extraFor;
      add("stale-ratchet", getFile(s), formatMsg(s), extra);
    }
  }
};

const checkCyclesInSubtree = (graph, rule, add) => {
  const roots =
    Array.isArray(rule.roots) && rule.roots.length > 0 ? rule.roots : rule.root ? [rule.root] : [];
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

const matchesExternalPrefix = (relPath, prefix) =>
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
    const overlap = buckets.find((bucket, index) => {
      const next = buckets[index + 1];
      return next === bucket || (bucket.endsWith("/") && next?.startsWith(bucket));
    });
    if (overlap !== undefined)
      add("error", rule.root, `Overlapping rank bucket in ${rule.id}: ${overlap}`, {
        ruleId: rule.id,
      });
    evaluateDirectoryRankRule(graph, rule, add);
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
      if (rule.forbidRootExport) {
        const exps = ws.manifest.exports;
        const hasRoot =
          typeof exps === "string" ||
          (exps &&
            typeof exps === "object" &&
            ("." in exps || !Object.keys(exps).some((k) => k.startsWith(".")))) ||
          typeof ws.manifest.main === "string";
        if (hasRoot)
          add("error", ws.manifestPath, `${ws.name} must not expose a root barrel export (".")`, {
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
    const seen = new Set();
    for (const file of graph.files.values()) {
      if (
        !matchesAnyGlob(file.path, rule.from) ||
        (!rule.includeTests && (file.isTest || file.isTestkit)) ||
        (rule.excludeFrom && matchesAnyGlob(file.path, rule.excludeFrom))
      )
        continue;
      for (const edge of file.edges) {
        if (rule.checkTypeEdges === false && edge.kind === "type") continue;
        const targetPath = edge.resolvedFile ?? edge.tentativeTargetPath ?? "";
        const normalizedSpec = normalizedEdgeSpecifier(edge);
        const hit =
          (rule.forbidBuiltins && edge.isBuiltin) ||
          specRegexes.some((re) => re.test(normalizedSpec)) ||
          specGlobs.some((match) => match(normalizedSpec)) ||
          (targetPath !== "" && matchesAnyGlob(targetPath, rule.forbidTargetPaths)) ||
          (edge.targetPackage !== null &&
            matchesAnyGlob(edge.targetPackage, rule.forbidTargetPackages));
        if (
          !hit ||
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

export const normalizeRenameMap = (renamedFiles) => {
  const oldToNew = new Map();
  const newToOld = new Map();
  const raw = !renamedFiles
    ? []
    : renamedFiles instanceof Map || Array.isArray(renamedFiles)
      ? renamedFiles
      : Object.entries(renamedFiles);
  for (const [oldPath, newPath] of raw) {
    if (typeof oldPath === "string" && typeof newPath === "string") {
      oldToNew.set(oldPath, newPath);
      newToOld.set(newPath, oldPath);
    }
  }
  return { oldToNew, newToOld };
};

const extractEdgeSource = (k) => (k.includes(" -> ") ? k.slice(0, k.indexOf(" -> ")) : k);
const stripFnSuffix = (k) => (k.includes("#") ? k.slice(0, k.lastIndexOf("#")) : k);
const matchesOwnerScope = (target, scope) => {
  const clean = scope.replace(/\/+$/, "");
  return (
    matchesRootSet(target, [clean]) ||
    (clean.endsWith("/**") && compileGlob(clean.slice(0, -3))(target))
  );
};
const groupCoversTarget = (group, target) =>
  Array.isArray(group?.scopes) &&
  group.scopes.some((s) => isValidOwnerScope(s) && matchesOwnerScope(target, s));

const selfT = (k) => [k];
const edgeT = (k) => [extractEdgeSource(k)];
const cycleT = (k) => k.split(" <-> ");
const rootOf = (r) => r.root ?? ".";
const dirOf = (r) => r.directory ?? ".";
const cycleRoot = (r) => r.root ?? r.roots?.[0] ?? ".";
const dirTarget = (k, r) => [r?.directory ? `${r.directory.replace(/\/+$/, "")}/${k}` : k];
const CYCLE_FLDS = ["allowedRuntimeCycles", "allowedTypeCycles"];
const RANK_FLDS = ["allowedUpwardEdges", "allowedSameRankEdges", "allowedExternalImports"];
const RATCHET_SPECS = [
  ["map", "sizeBudgets", "maxLines", selfT, "path"],
  ["map", "siblingBudgets", "maxSiblings", selfT, "none"],
  ["map", "functionBudgets", "maxFunctionLines", (k) => [stripFnSuffix(k)], "fn"],
  ["rule", "cycles", CYCLE_FLDS, cycleT, "cycle", cycleRoot],
  ["rule", "directoryRanks", RANK_FLDS, edgeT, "edge", rootOf],
  ["rule", "packageManifestRules", ["allowedPackages"], edgeT, "none"],
  ["rule", "disallowedImports", ["allowedEdges"], edgeT, "edge"],
  ["rule", "rootFileAllowlists", ["legacyAllowedFiles"], dirTarget, "none", dirOf],
  ["list", "testkitIsolation", "allowedImports", edgeT, "edge"],
  ["list", "bannedDirectories", "allowedDirectories", selfT, "none"],
  ["list", "privateBarrels", "allowedBarrels", selfT, "path", true],
];

const collectPolicyRatchetEntries = (policy) => {
  const out = [];
  const push = (section, key, targets, remap) => out.push({ section, key, targets, remap });
  for (const [kind, sec, fld, toTargets, remap] of RATCHET_SPECS) {
    if (kind === "map")
      for (const k of Object.keys(policy[sec]?.[fld] ?? {}))
        push(`${sec}.${fld}`, k, toTargets(k), remap);
    else if (kind === "list")
      for (const k of policy[sec]?.[fld] ?? []) push(`${sec}.${fld}`, k, toTargets(k), remap);
    else
      for (const r of policy[sec] ?? [])
        for (const f of fld)
          for (const k of r[f] ?? []) push(`${sec}.${r.id}.${f}`, k, toTargets(k, r), remap);
  }
  return out;
};

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export const evaluateRatchetOwners = (policy) => {
  const findings = [];
  const add = createCollector(findings, "ratchet-owners");
  const addErr = (file, msg, ruleId) => add("error", file, msg, ruleId ? { ruleId } : undefined);
  const owners = policy?.ratchetOwners;
  if (!isPlainObject(owners)) {
    addErr(
      ".",
      "Policy must define ratchetOwners mapping owner groups to { scopes, ownerCard, retirementGate }",
    );
    return findings;
  }
  const allScopes = [];
  for (const [name, g] of Object.entries(owners)) {
    if (!isPlainObject(g)) {
      addErr(".", `ratchetOwners.${name} must be an object`, name);
      continue;
    }
    const metaValid = ["ownerCard", "retirementGate"].every((f) => {
      const ok = typeof g[f] === "string" && g[f].trim().length > 0;
      if (!ok) addErr(".", `ratchetOwners.${name}.${f} must be a non-empty string`, name);
      return ok;
    });
    if (!Array.isArray(g.scopes) || g.scopes.length === 0) {
      addErr(".", `ratchetOwners.${name}.scopes must be a non-empty array`, name);
      continue;
    }
    for (const s of g.scopes) {
      if (!isValidOwnerScope(s)) {
        const msg = `ratchetOwners.${name}.scopes contains invalid scope pattern "${String(s)}"`;
        addErr(".", msg, name);
      } else if (metaValid) allScopes.push(s);
    }
  }
  for (const e of collectPolicyRatchetEntries(policy)) {
    if (!e.targets.every((t) => allScopes.some((s) => matchesOwnerScope(t, s)))) {
      const msg = `Ratchet entry in ${e.section} has no matching ratchetOwners scope: ${e.key}`;
      addErr(e.key, msg, e.section);
    }
  }
  return findings;
};

const remapByKind = (kind, key, map) => {
  if (kind === "path") return map.get(key) ?? null;
  if (kind === "fn") {
    const sep = key.lastIndexOf("#");
    const mapped = sep === -1 ? undefined : map.get(key.slice(0, sep));
    return mapped !== undefined ? `${mapped}#${key.slice(sep + 1)}` : null;
  }
  if (kind === "cycle")
    return key
      .split(" <-> ")
      .map((p) => map.get(p) ?? p)
      .sort()
      .join(" <-> ");
  if (kind === "edge") {
    const sep = key.indexOf(" -> ");
    return sep === -1
      ? key
      : `${map.get(key.slice(0, sep)) ?? key.slice(0, sep)} -> ${map.get(key.slice(sep + 4)) ?? key.slice(sep + 4)}`;
  }
  return null;
};

const checkRatchetOwnersExpansion = (add, basePolicy, candidatePolicy, newToOld) => {
  const baseOwners = basePolicy.ratchetOwners;
  if (!isPlainObject(baseOwners)) return;
  const candOwners = candidatePolicy.ratchetOwners;
  if (!isPlainObject(candOwners)) {
    add("error", ".", "Ratchet expansion in ratchetOwners: removed ratchetOwners map", {
      details: { label: "ratchetOwners" },
    });
    return;
  }
  const baseEntries = new Map(
    collectPolicyRatchetEntries(basePolicy).map((e) => [`${e.section}\0${e.key}`, e]),
  );
  const reported = new Set();
  for (const entry of collectPolicyRatchetEntries(candidatePolicy)) {
    const direct = baseEntries.get(`${entry.section}\0${entry.key}`);
    const oldKey = direct ? null : remapByKind(entry.remap, entry.key, newToOld);
    const baseEntry = direct ?? (oldKey ? baseEntries.get(`${entry.section}\0${oldKey}`) : null);
    if (!baseEntry) continue;
    const fail = (id, msg, label) => {
      if (reported.has(id)) return;
      reported.add(id);
      add("error", entry.key, msg, { details: { label } });
    };
    const baseTargetSet = entry.remap === "cycle" ? new Set(baseEntry.targets) : null;
    entry.targets.forEach((candTarget, i) => {
      const mapped = baseTargetSet ? newToOld.get(candTarget) : undefined;
      const baseTarget = baseTargetSet
        ? mapped !== undefined && baseTargetSet.has(mapped)
          ? mapped
          : candTarget
        : (baseEntry.targets[i] ?? candTarget);
      for (const [name, baseGroup] of Object.entries(baseOwners)) {
        if (!groupCoversTarget(baseGroup, baseTarget)) continue;
        const candGroup = candOwners[name];
        const msgPrefix = `Ratchet expansion in ratchetOwners`;
        if (!isPlainObject(candGroup)) {
          fail(`rm:${name}`, `${msgPrefix}: removed "${name}" for "${entry.key}"`, "ratchetOwners");
          continue;
        }
        const scopeErr = `${msgPrefix}.${name}: removed scope for "${entry.key}"`;
        if (!groupCoversTarget(candGroup, candTarget))
          fail(`sc:${name}:${candTarget}`, scopeErr, `ratchetOwners.${name}.scopes`);
        for (const f of ["ownerCard", "retirementGate"]) {
          const baseVal = String(baseGroup[f] ?? "").trim();
          const candVal = typeof candGroup[f] === "string" ? candGroup[f].trim() : "";
          if (!candVal || candVal !== baseVal) {
            const msg = `${msgPrefix}.${name}: weakened ${f} for "${entry.key}"`;
            fail(`${f}:${name}`, msg, `ratchetOwners.${name}.${f}`);
          }
        }
      }
    });
  }
};

const containsAll = (values, required) =>
  !required?.length || (Array.isArray(values) && required.every((entry) => values.includes(entry)));
const preservesRoots = (before, after) =>
  !after?.length || (!!before?.length && containsAll(after, before));
const rankAssignments = (rule) =>
  (rule.ranks ?? []).flatMap(({ rank, buckets }) =>
    buckets.map((bucket) => JSON.stringify([rank, bucket])),
  );
const edgeDirections = (rule) =>
  (rule.forbiddenEdges ?? []).map(({ from, to }) => `${from} -> ${to}`);
const trimDirectory = (path = "") => path.replace(/\/+$/, "");

const checkGuardCoverage = (add, basePolicy, candidatePolicy) => {
  const report = (label, file = ".", ruleId) =>
    add(file, `Ratchet weakening in ${label}`, { label }, ruleId);
  const compareRule = (section, compare) => {
    const candidateRules = new Map((candidatePolicy[section] ?? []).map((rule) => [rule.id, rule]));
    for (const before of basePolicy[section] ?? []) {
      const after = candidateRules.get(before.id);
      const label = `${section}.${before.id}`;
      const fail = (field) =>
        report(field ? `${label}.${field}` : label, before.root ?? before.directory, before.id);
      if (after) compare(before, after, fail);
      else fail();
    }
  };
  compareRule("rootFileAllowlists", (before, after, fail) => {
    if (trimDirectory(before.directory) !== trimDirectory(after.directory)) fail("directory");
    if (before.includeTests && !after.includeTests) fail("includeTests");
    const within = (next) =>
      before.allowedPrefixes.some((old) =>
        matchesExternalPrefix(trimDirectory(next), trimDirectory(old)),
      );
    if (before.allowedPrefixes && !after.allowedPrefixes?.every(within)) fail("allowedPrefixes");
    if (!containsAll(before.allowedFiles, after.allowedFiles)) fail("allowedFiles");
  });
  compareRule("directoryRanks", (before, after, fail) => {
    if (trimDirectory(before.root) !== trimDirectory(after.root)) fail("root");
    for (const field of ["includeTests", "requireAllFilesAssigned", "forbidSameRankCrossBucket"])
      if (before[field] && !after[field]) fail(field);
    if (before.checkTypeEdges !== false && after.checkTypeEdges === false) fail("checkTypeEdges");
    if (!containsAll(rankAssignments(after), rankAssignments(before))) fail("ranks");
    if (!containsAll(edgeDirections(after), edgeDirections(before))) fail("forbiddenEdges");
    if (!containsAll(before.excludePaths, after.excludePaths)) fail("excludePaths");
    if (before.externalImports) {
      const previous = before.externalImports;
      const current = after.externalImports ?? {};
      if (trimDirectory(previous.scopeRoot) !== trimDirectory(current.scopeRoot))
        fail("externalImports.scopeRoot");
      if (!containsAll(current.forbidExternalPrefixes, previous.forbidExternalPrefixes))
        fail("externalImports.forbidExternalPrefixes");
      if (
        previous.allowedExternalPrefixes &&
        (!current.allowedExternalPrefixes ||
          !containsAll(previous.allowedExternalPrefixes, current.allowedExternalPrefixes))
      )
        fail("externalImports.allowedExternalPrefixes");
    }
  });
  compareRule("disallowedImports", (before, after, fail) => {
    for (const field of ["includeTests", "forbidBuiltins"])
      if (before[field] && !after[field]) fail(field);
    if (before.checkTypeEdges !== false && after.checkTypeEdges === false) fail("checkTypeEdges");
    for (const field of [
      "from",
      "forbidSpecifiers",
      "forbidPackageSubpathPatterns",
      "forbidTargetPaths",
      "forbidTargetPackages",
    ])
      if (!containsAll(after[field], before[field])) fail(field);
    for (const field of ["excludeFrom", "allowTargetPaths", "excludeTargetPaths"])
      if (!containsAll(before[field], after[field])) fail(field);
  });
  for (const section of ["sizeBudgets", "privateBarrels"]) {
    const before = basePolicy[section];
    if (!before) continue;
    const after = candidatePolicy[section];
    if (!after) {
      report(section);
      continue;
    }
    if (!preservesRoots(before.roots, after.roots)) report(`${section}.roots`);
    if (!containsAll(before.excludePaths, after.excludePaths)) report(`${section}.excludePaths`);
    if (section === "sizeBudgets") {
      const limit = after.hardMaxLines ?? 800;
      if (!Number.isFinite(limit) || limit > (before.hardMaxLines ?? 800))
        report(`${section}.hardMaxLines`);
    }
  }
};

export const evaluateRatchetExpansion = ({ basePolicy, candidatePolicy, renamedFiles } = {}) => {
  if (!basePolicy || !candidatePolicy) return [];
  const findings = [];
  const add = createCollector(findings, "ratchet-expansion");
  const addExp = (file, msg, details, ruleId) =>
    add("error", file, msg, { ...(ruleId ? { ruleId } : {}), details });
  const { oldToNew, newToOld } = normalizeRenameMap(renamedFiles);

  const checkList = (label, baseList, candList, remap, file = ".", ruleId, oneToOne = false) => {
    const allowed = new Set(baseList ?? []);
    const candSet = new Set(candList ?? []);
    const remapped =
      !oneToOne && remap !== "none" && oldToNew.size > 0
        ? new Set((baseList ?? []).map((x) => remapByKind(remap, x, oldToNew)))
        : allowed;
    for (const entry of candList ?? []) {
      if (allowed.has(entry) || remapped.has(entry)) continue;
      const oldEntry = oneToOne && remap !== "none" ? remapByKind(remap, entry, newToOld) : null;
      if (oldEntry !== null && allowed.has(oldEntry) && !candSet.has(oldEntry)) continue;
      addExp(file, `Ratchet expansion in ${label}: new entry "${entry}"`, { label, entry }, ruleId);
    }
  };

  for (const [kind, sec, fld, , remap, extra] of RATCHET_SPECS) {
    if (kind === "map") {
      const baseMap = basePolicy[sec]?.[fld] ?? {};
      const candMap = candidatePolicy[sec]?.[fld] ?? {};
      const label = `${sec}.${fld}`;
      for (const [key, ceiling] of Object.entries(candMap)) {
        const oldKey = remap !== "none" ? remapByKind(remap, key, newToOld) : null;
        const baseCeiling = Object.hasOwn(baseMap, key)
          ? baseMap[key]
          : oldKey !== null && Object.hasOwn(baseMap, oldKey) && !Object.hasOwn(candMap, oldKey)
            ? baseMap[oldKey]
            : undefined;
        if (baseCeiling === undefined) {
          const msg = `Ratchet expansion in ${label}: new entry "${key}" (${ceiling})`;
          addExp(key, msg, { label, key, ceiling });
        } else if (!Number.isFinite(ceiling) || ceiling > baseCeiling) {
          const msg = `Ratchet expansion in ${label}: raised ceiling for "${key}" (${baseCeiling} -> ${ceiling})`;
          addExp(key, msg, { label, key, baseCeiling, ceiling });
        }
      }
    } else if (kind === "list") {
      const bList = basePolicy[sec]?.[fld];
      const cList = candidatePolicy[sec]?.[fld];
      checkList(`${sec}.${fld}`, bList, cList, remap, ".", undefined, extra);
    } else {
      const byId = new Map((basePolicy[sec] ?? []).filter((x) => x?.id).map((x) => [x.id, x]));
      for (const rule of candidatePolicy[sec] ?? []) {
        const baseRule = byId.get(rule.id);
        const file = extra ? extra(rule) : ".";
        for (const f of fld)
          checkList(`${sec}.${rule.id}.${f}`, baseRule?.[f], rule[f], remap, file, rule.id);
      }
    }
  }
  checkGuardCoverage(addExp, basePolicy, candidatePolicy);
  checkRatchetOwnersExpansion(add, basePolicy, candidatePolicy, newToOld);
  return findings;
};
