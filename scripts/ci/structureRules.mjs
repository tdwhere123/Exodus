import * as NodePath from "node:path";
import { findStronglyConnectedComponents, toPosix } from "./structureGraph.mjs";

const globCache = new Map();

const expandBraces = (pattern) => {
  const start = pattern.indexOf("{");
  if (start === -1) return [pattern];
  let end = -1;
  for (let i = start, depth = 0; i < pattern.length; i += 1) {
    if (pattern[i] === "{") depth += 1;
    else if (pattern[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  if (end === -1) return [pattern];
  const body = pattern.slice(start + 1, end);
  const parts = [];
  let partStart = 0;
  for (let i = 0, inner = 0; i < body.length; i += 1) {
    if (body[i] === "{") inner += 1;
    else if (body[i] === "}") inner -= 1;
    else if (body[i] === "," && inner === 0) {
      parts.push(body.slice(partStart, i));
      partStart = i + 1;
    }
  }
  parts.push(body.slice(partStart));
  return parts.flatMap((part) =>
    expandBraces(`${pattern.slice(0, start)}${part}${pattern.slice(end + 1)}`),
  );
};

const singleGlobToRegex = (glob) => {
  let regex = "^";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*" && glob[i + 2] === "/") {
      regex += "(?:.*/)?";
      i += 2;
    } else if (ch === "*" && glob[i + 1] === "*") {
      regex += ".*";
      i += 1;
    } else if (ch === "*") regex += "[^/]*";
    else if (ch === "?") regex += "[^/]";
    else regex += ".+^$()|[]\\".includes(ch) ? `\\${ch}` : ch;
  }
  return new RegExp(`${regex}$`);
};

export const compileGlob = (pattern) => {
  let matcher = globCache.get(pattern);
  if (!matcher) {
    const regexes = expandBraces(pattern).map(singleGlobToRegex);
    matcher = (value) => regexes.some((re) => re.test(value));
    globCache.set(pattern, matcher);
  }
  return matcher;
};

export const matchesAnyGlob = (value, patterns) =>
  Array.isArray(patterns) && patterns.some((pattern) => compileGlob(pattern)(value));

export const matchesRootSet = (filePath, roots) =>
  !roots?.length ||
  roots.some((r) => {
    const clean = r.replace(/\/+$/, "");
    return (
      filePath === clean ||
      filePath.startsWith(`${clean}/`) ||
      compileGlob(clean)(filePath) ||
      compileGlob(`${clean}/**`)(filePath)
    );
  });

export const createCollector = (findings, rule) => (severity, file, message, extra) =>
  findings.push({ rule, severity, file, message, ...extra });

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
        ) {
          targets.add(edge.resolvedFile);
        }
      }
      adj.set(filePath, targets);
    }
    return adj;
  };
  const checkKind = (observed, allowedList, kind) => {
    const allowed = new Set(allowedList ?? []);
    for (const key of observed) {
      if (!allowed.has(key)) {
        add("error", reportFile, `Disallowed ${kind} cycle in ${rule.id}: ${key}`, {
          ruleId: rule.id,
          details: { cycleKey: key, kind },
        });
      }
    }
    for (const stale of allowed) {
      if (!observed.has(stale)) {
        add(
          "stale-ratchet",
          reportFile,
          `Stale ${kind} cycle ratchet in ${rule.id} (cycle resolved): ${stale}`,
          { ruleId: rule.id, details: { cycleKey: stale, kind } },
        );
      }
    }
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

const checkInternalRankEdge = ({
  rule,
  file,
  fromRank,
  edge,
  prefix,
  add,
  seenUpward,
  seenSame,
  allowedUpward,
  allowedSame,
}) => {
  const toRank = matchRankBucket(edge.resolvedFile.slice(prefix.length), rule.ranks);
  if (!toRank) return;
  const edgeKey = `${file.path} -> ${edge.resolvedFile}`;
  const explicit = (rule.forbiddenEdges ?? []).find(
    (x) => x.from === fromRank.bucket && x.to === toRank.bucket,
  );
  if (explicit) {
    add(
      "error",
      file.path,
      `Forbidden rank direction ${fromRank.bucket} -> ${toRank.bucket} (${explicit.reason ?? "disallowed"}): ${edgeKey}`,
      { ruleId: rule.id, line: edge.line, details: { edgeKey } },
    );
    return;
  }
  if (fromRank.rank < toRank.rank) {
    seenUpward.add(edgeKey);
    if (!allowedUpward.has(edgeKey)) {
      add(
        "error",
        file.path,
        `Lower rank ${fromRank.rank} (${fromRank.bucket}) imports higher rank ${toRank.rank} (${toRank.bucket}): ${edgeKey}`,
        { ruleId: rule.id, line: edge.line, details: { edgeKey } },
      );
    }
    return;
  }
  if (
    rule.forbidSameRankCrossBucket &&
    fromRank.rank === toRank.rank &&
    fromRank.bucket !== toRank.bucket
  ) {
    seenSame.add(edgeKey);
    if (!allowedSame.has(edgeKey)) {
      add(
        "error",
        file.path,
        `Same-rank cross-bucket import in rank ${fromRank.rank} (${fromRank.bucket} -> ${toRank.bucket}): ${edgeKey}`,
        { ruleId: rule.id, line: edge.line, details: { edgeKey } },
      );
    }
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

  const extConfig = rule.externalImports ?? null;
  const extScopeRoot = (extConfig?.scopeRoot ?? "").replace(/\/+$/, "");
  const extScopePrefix = extScopeRoot ? `${extScopeRoot}/` : "";
  const normalizeExtPrefixes = (list) =>
    (list ?? []).map((p) =>
      extScopePrefix && p.startsWith(extScopePrefix) ? p.slice(extScopePrefix.length) : p,
    );
  const forbidExtPrefixes = normalizeExtPrefixes(extConfig?.forbidExternalPrefixes);
  const allowedExtPrefixes = extConfig?.allowedExternalPrefixes
    ? normalizeExtPrefixes(extConfig.allowedExternalPrefixes)
    : null;

  for (const file of graph.files.values()) {
    if (!file.path.startsWith(prefix) || (!rule.includeTests && file.isTest)) continue;
    const fromRel = file.path.slice(prefix.length);
    const fromRank = matchRankBucket(fromRel, rule.ranks);
    if (!fromRank && rule.requireAllFilesAssigned) {
      add("error", file.path, `Unassigned file outside rank buckets in ${rule.id}: ${fromRel}`, {
        ruleId: rule.id,
      });
    }

    for (const edge of file.edges) {
      if (rule.checkTypeEdges === false && edge.kind === "type") continue;
      if (edge.resolvedFile?.startsWith(prefix)) {
        if (!fromRank) continue;
        const target = graph.files.get(edge.resolvedFile);
        if (!target || (!rule.includeTests && target.isTest)) continue;
        checkInternalRankEdge({
          rule,
          file,
          fromRank,
          edge,
          prefix,
          add,
          seenUpward,
          seenSame,
          allowedUpward,
          allowedSame,
        });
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

  for (const [label, allowed, seen] of [
    ["upward-edge", allowedUpward, seenUpward],
    ["same-rank", allowedSame, seenSame],
    ["external-import", allowedExternal, seenExternal],
  ]) {
    for (const s of allowed)
      if (!seen.has(s))
        add("stale-ratchet", rule.root, `Stale ${label} ratchet in ${rule.id}: ${s}`, {
          ruleId: rule.id,
        });
  }
};

export const evaluateDirectoryRanks = (graph, policy) => {
  const findings = [];
  const add = createCollector(findings, "directory-ranks");
  for (const rule of policy.directoryRanks ?? []) evaluateDirectoryRankRule(graph, rule, add);
  return findings;
};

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
      const pointsToTestkit =
        target?.isTestkit ||
        target?.isTest ||
        (targetPath !== "" && testkitMatchers.some((match) => match(targetPath))) ||
        /(?:^|\/)testkit(?:\.[cm]?[jt]sx?)?(?:\/|$)/.test(edge.rawSpecifier) ||
        /\.testkit(?:\.[cm]?[jt]sx?)?$/.test(edge.rawSpecifier);
      if (!pointsToTestkit) continue;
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
  for (const s of allowed)
    if (!seen.has(s)) add("stale-ratchet", ".", `Stale testkit isolation ratchet entry: ${s}`);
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
    for (const s of allowed)
      if (!seen.has(s))
        add("stale-ratchet", s, `Stale package manifest dependency ratchet in ${rule.id}: ${s}`, {
          ruleId: rule.id,
        });
  }
  return findings;
};

export const evaluateDisallowedImports = (graph, policy) => {
  const findings = [];
  const add = createCollector(findings, "disallowed-imports");
  for (const rule of policy.disallowedImports ?? []) {
    const specRegexes = (rule.forbidSpecifiers ?? []).map((p) => new RegExp(p));
    const allowed = new Set(rule.allowedEdges ?? []);
    const seen = new Set();

    for (const file of graph.files.values()) {
      if (
        !matchesAnyGlob(file.path, rule.from) ||
        (!rule.includeTests && (file.isTest || file.isTestkit))
      )
        continue;
      if (rule.excludeFrom && matchesAnyGlob(file.path, rule.excludeFrom)) continue;
      for (const edge of file.edges) {
        if (rule.checkTypeEdges === false && edge.kind === "type") continue;
        const targetPath = edge.resolvedFile ?? edge.tentativeTargetPath ?? "";
        const hit =
          (rule.forbidBuiltins && edge.isBuiltin) ||
          specRegexes.some((re) => re.test(edge.rawSpecifier)) ||
          (targetPath !== "" && matchesAnyGlob(targetPath, rule.forbidTargetPaths)) ||
          (edge.targetPackage !== null &&
            matchesAnyGlob(edge.targetPackage, rule.forbidTargetPackages));
        if (
          !hit ||
          (rule.allowTargetPaths &&
            targetPath !== "" &&
            matchesAnyGlob(targetPath, rule.allowTargetPaths))
        )
          continue;

        const specKey = `${file.path} -> ${edge.rawSpecifier}`;
        const targetKey = targetPath ? `${file.path} -> ${targetPath}` : specKey;
        const allowKey = allowed.has(specKey) ? specKey : allowed.has(targetKey) ? targetKey : null;
        if (allowKey) seen.add(allowKey);
        else {
          add("error", file.path, `${rule.description ?? rule.id}: ${specKey}`, {
            ruleId: rule.id,
            line: edge.line,
            details: { edgeKey: specKey, targetPath: targetPath || null, kind: edge.kind },
          });
        }
      }
    }
    for (const s of allowed)
      if (!seen.has(s))
        add("stale-ratchet", ".", `Stale disallowed-imports ratchet in ${rule.id}: ${s}`, {
          ruleId: rule.id,
        });
  }
  return findings;
};

const INDEX_BASENAME_RE = /(?:^|\/)index\.(?:ts|tsx|mts|cts|js|mjs)$/;

const collectWorkspaceEntrypoints = (graph) => {
  if (graph.packageEntryFiles instanceof Set) return graph.packageEntryFiles;
  const out = new Set();
  const addTarget = (baseDir, value) => {
    if (typeof value === "string") {
      out.add(NodePath.posix.normalize(NodePath.posix.join(baseDir, toPosix(value))));
    } else if (Array.isArray(value)) {
      for (const item of value) addTarget(baseDir, item);
    } else if (value && typeof value === "object") {
      for (const item of Object.values(value)) addTarget(baseDir, item);
    }
  };
  for (const ws of graph.workspaces ?? []) {
    addTarget(ws.dir, ws.manifest?.exports);
    addTarget(ws.dir, ws.manifest?.main);
    addTarget(ws.dir, ws.manifest?.module);
  }
  return out;
};

export const evaluatePrivateBarrels = (graph, policy) => {
  const config = policy.privateBarrels;
  if (!config) return [];
  const findings = [];
  const add = createCollector(findings, "private-barrels");
  const entrypoints = collectWorkspaceEntrypoints(graph);
  const allowed = new Set(config.allowedBarrels ?? []);
  const seen = new Set();

  for (const file of graph.files.values()) {
    if (!matchesRootSet(file.path, config.roots)) continue;
    if (file.isTest || file.isTestkit || file.isGenerated) continue;
    if (matchesAnyGlob(file.path, config.excludePaths)) continue;
    if (!INDEX_BASENAME_RE.test(file.path)) continue;
    if (entrypoints.has(file.path)) continue;
    if (!file.isPureBarrel) continue;

    seen.add(file.path);
    if (!allowed.has(file.path)) {
      add("error", file.path, `Disallowed private re-export barrel: ${file.path}`);
    }
  }
  for (const s of allowed) {
    if (!seen.has(s)) {
      add(
        "stale-ratchet",
        s,
        `Stale private-barrel ratchet (removed or no longer a pure barrel): ${s}`,
      );
    }
  }
  return findings;
};

const normalizeRenameMap = (renamedFiles) => {
  const oldToNew = new Map();
  const newToOld = new Map();
  if (!renamedFiles) return { oldToNew, newToOld };
  const entries =
    renamedFiles instanceof Map
      ? renamedFiles.entries()
      : Array.isArray(renamedFiles)
        ? renamedFiles
        : Object.entries(renamedFiles);
  for (const [oldPath, newPath] of entries) {
    if (typeof oldPath === "string" && typeof newPath === "string") {
      oldToNew.set(oldPath, newPath);
      newToOld.set(newPath, oldPath);
    }
  }
  return { oldToNew, newToOld };
};

const indexById = (items) => {
  const map = new Map();
  for (const item of items ?? []) {
    if (item?.id) map.set(item.id, item);
  }
  return map;
};

const remapCycleKey = (cycleKey, oldToNew) =>
  cycleKey
    .split(" <-> ")
    .map((part) => oldToNew.get(part) ?? part)
    .sort()
    .join(" <-> ");

const remapEdgeKey = (edgeKey, oldToNew) => {
  const sep = edgeKey.indexOf(" -> ");
  if (sep === -1) return edgeKey;
  const from = edgeKey.slice(0, sep);
  const to = edgeKey.slice(sep + 4);
  return `${oldToNew.get(from) ?? from} -> ${oldToNew.get(to) ?? to}`;
};

const checkNumericBudgetExpansion = ({ add, label, baseMap, candidateMap, resolveRenamedKey }) => {
  for (const [key, ceiling] of Object.entries(candidateMap ?? {})) {
    let baseCeiling = Object.hasOwn(baseMap, key) ? baseMap[key] : undefined;
    if (baseCeiling === undefined && resolveRenamedKey) {
      const oldKey = resolveRenamedKey(key);
      if (oldKey !== null && Object.hasOwn(baseMap, oldKey) && !Object.hasOwn(candidateMap, oldKey))
        baseCeiling = baseMap[oldKey];
    }
    if (baseCeiling === undefined) {
      add("error", key, `Ratchet expansion in ${label}: new entry "${key}" (${ceiling})`, {
        details: { label, key, ceiling },
      });
    } else if (ceiling > baseCeiling) {
      add(
        "error",
        key,
        `Ratchet expansion in ${label}: raised ceiling for "${key}" (${baseCeiling} -> ${ceiling})`,
        { details: { label, key, baseCeiling, ceiling } },
      );
    }
  }
};

export const evaluateRatchetExpansion = ({ basePolicy, candidatePolicy, renamedFiles } = {}) => {
  if (!basePolicy || !candidatePolicy) return [];
  const findings = [];
  const add = createCollector(findings, "ratchet-expansion");
  const { oldToNew, newToOld } = normalizeRenameMap(renamedFiles);
  const cycleRemap = (key) => remapCycleKey(key, oldToNew);
  const edgeRemap = (key) => remapEdgeKey(key, oldToNew);

  const checkList = ({ ruleId, file, label, baseList, candidateList, remap }) => {
    const allowed = new Set(baseList ?? []);
    const remapped = remap && oldToNew.size > 0 ? new Set((baseList ?? []).map(remap)) : allowed;
    for (const entry of candidateList ?? []) {
      if (!allowed.has(entry) && !remapped.has(entry)) {
        add("error", file, `Ratchet expansion in ${label}: new entry "${entry}"`, {
          ...(ruleId ? { ruleId } : {}),
          details: { label, entry },
        });
      }
    }
  };

  for (const spec of [
    {
      section: "cycles",
      fields: ["allowedRuntimeCycles", "allowedTypeCycles"],
      getFile: (r) => r.root ?? r.roots?.[0] ?? ".",
      remap: cycleRemap,
    },
    {
      section: "directoryRanks",
      fields: ["allowedUpwardEdges", "allowedSameRankEdges", "allowedExternalImports"],
      getFile: (r) => r.root ?? ".",
      remap: edgeRemap,
    },
    { section: "packageManifestRules", fields: ["allowedPackages"], getFile: () => "." },
    {
      section: "disallowedImports",
      fields: ["allowedEdges"],
      getFile: () => ".",
      remap: edgeRemap,
    },
    {
      section: "rootFileAllowlists",
      fields: ["legacyAllowedFiles"],
      getFile: (r) => r.directory ?? ".",
    },
  ]) {
    const byId = indexById(basePolicy[spec.section]);
    for (const rule of candidatePolicy[spec.section] ?? []) {
      const baseRule = byId.get(rule.id);
      const file = spec.getFile(rule);
      for (const field of spec.fields) {
        checkList({
          ruleId: rule.id,
          file,
          label: `${spec.section}.${rule.id}.${field}`,
          baseList: baseRule?.[field],
          candidateList: rule[field],
          remap: spec.remap,
        });
      }
    }
  }

  for (const spec of [
    { section: "testkitIsolation", field: "allowedImports", remap: edgeRemap },
    { section: "bannedDirectories", field: "allowedDirectories" },
    { section: "privateBarrels", field: "allowedBarrels" },
  ]) {
    checkList({
      file: ".",
      label: `${spec.section}.${spec.field}`,
      baseList: basePolicy[spec.section]?.[spec.field],
      candidateList: candidatePolicy[spec.section]?.[spec.field],
      remap: spec.remap,
    });
  }

  for (const spec of [
    {
      section: "sizeBudgets",
      field: "maxLines",
      resolveRenamedKey: (fp) => newToOld.get(fp) ?? null,
    },
    { section: "siblingBudgets", field: "maxSiblings" },
    {
      section: "functionBudgets",
      field: "maxFunctionLines",
      resolveRenamedKey: (fnKey) => {
        const sep = fnKey.lastIndexOf("#");
        if (sep === -1) return null;
        const oldPath = newToOld.get(fnKey.slice(0, sep));
        return oldPath !== undefined ? `${oldPath}#${fnKey.slice(sep + 1)}` : null;
      },
    },
  ]) {
    checkNumericBudgetExpansion({
      add,
      label: `${spec.section}.${spec.field}`,
      baseMap: basePolicy[spec.section]?.[spec.field] ?? {},
      candidateMap: candidatePolicy[spec.section]?.[spec.field] ?? {},
      resolveRenamedKey: spec.resolveRenamedKey,
    });
  }

  return findings;
};
