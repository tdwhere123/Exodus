import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { CODE_EXTENSIONS, countFileLines, toPosix } from "./structureGraph.mjs";
import { isValidOwnerScope, matchesAnyGlob, matchesRootSet } from "./structureGlobs.mjs";
import { createCollector } from "./structureRules.mjs";
import { checkGuardCoverage, isPlainObject } from "./structure-ratchet/guardCoverage.mjs";
import {
  checkTopologyTransition,
  withoutRetiredWorkspaces,
} from "./structure-ratchet/topologyTransition.mjs";

const normalizeRenameMap = (renamedFiles) => {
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
    (clean.endsWith("/**") && matchesAnyGlob(target, [clean.slice(0, -3)]))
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
  ["map", "siblingBudgets", "maxSiblings", selfT, "dir"],
  ["map", "functionBudgets", "maxFunctionLines", (k) => [stripFnSuffix(k)], "fn"],
  ["rule", "cycles", CYCLE_FLDS, cycleT, "cycle", cycleRoot],
  ["rule", "directoryRanks", RANK_FLDS, edgeT, "edge", rootOf],
  ["rule", "packageManifestRules", ["allowedPackages"], edgeT, "none"],
  ["rule", "disallowedImports", ["allowedEdges"], edgeT, "edge"],
  ["rule", "contentGuards", ["allowedFiles"], selfT, "path"],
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

const buildDirRenameMap = (newToOld, graph) => {
  const byNewDir = new Map();
  const movedOut = new Map();
  for (const [newPath, oldPath] of newToOld) {
    const newDir = NodePath.posix.dirname(newPath);
    const oldDir = NodePath.posix.dirname(oldPath);
    if (newDir === oldDir) continue;
    let entry = byNewDir.get(newDir);
    if (!entry) {
      entry = { oldDirs: new Set(), count: 0, newFiles: new Set() };
      byNewDir.set(newDir, entry);
    }
    entry.oldDirs.add(oldDir);
    entry.count += 1;
    entry.newFiles.add(newPath);
    let outDirs = movedOut.get(oldDir);
    if (!outDirs) {
      outDirs = new Set();
      movedOut.set(oldDir, outDirs);
    }
    outDirs.add(newDir);
  }
  const graphDirFiles = new Map();
  if (graph?.files) {
    for (const file of graph.files.values()) {
      if (!CODE_EXTENSIONS.has(file.ext) || file.isTest || file.isTestkit || file.isGenerated)
        continue;
      let list = graphDirFiles.get(file.dir);
      if (!list) {
        list = [];
        graphDirFiles.set(file.dir, list);
      }
      list.push(file.path);
    }
  }
  const dirMap = new Map();
  for (const [newDir, info] of byNewDir) {
    if (info.oldDirs.size !== 1) continue;
    const [oldDir] = info.oldDirs;
    if (movedOut.get(oldDir)?.size !== 1) continue;
    if (graph?.files) {
      const currentFiles = graphDirFiles.get(newDir) ?? [];
      if (
        currentFiles.length === 0 ||
        !currentFiles.every((filePath) => info.newFiles.has(filePath))
      ) {
        continue;
      }
    } else if (info.count < 2) {
      continue;
    }
    dirMap.set(newDir, oldDir);
  }
  return dirMap;
};

const remapByKind = (kind, key, map, dirMap) => {
  if (kind === "path") return map.get(key) ?? null;
  if (kind === "dir") return dirMap?.get(key) ?? null;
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

const checkRatchetOwnersExpansion = (add, basePolicy, candidatePolicy, newToOld, dirNewToOld) => {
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
    const oldKey = direct ? null : remapByKind(entry.remap, entry.key, newToOld, dirNewToOld);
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

const checkMonotonicRatchets = (
  add,
  addExp,
  basePolicy,
  candidatePolicy,
  renamedFiles,
  graph,
  baseFiles,
) => {
  const { oldToNew, newToOld } = normalizeRenameMap(renamedFiles);
  const dirNewToOld = buildDirRenameMap(newToOld, graph);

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
        const oldKey = remap !== "none" ? remapByKind(remap, key, newToOld, dirNewToOld) : null;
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
      if (sec === "bannedDirectories" && fld === "allowedDirectories") {
        const previouslyBanned = new Set(
          (basePolicy.bannedDirectories?.bannedExactNames ?? []).map((n) =>
            String(n).toLowerCase(),
          ),
        );
        const newlyBanned = new Set(
          (candidatePolicy.bannedDirectories?.bannedExactNames ?? [])
            .map((n) => String(n).toLowerCase())
            .filter((n) => !previouslyBanned.has(n)),
        );
        const remaining = (cList ?? []).filter(
          (entry) => !newlyBanned.has(NodePath.posix.basename(entry).toLowerCase()),
        );
        checkList(`${sec}.${fld}`, bList, remaining, remap, ".", undefined, extra);
      } else {
        checkList(`${sec}.${fld}`, bList, cList, remap, ".", undefined, extra);
      }
    } else {
      const byId = new Map((basePolicy[sec] ?? []).filter((x) => x?.id).map((x) => [x.id, x]));
      for (const rule of candidatePolicy[sec] ?? []) {
        const baseRule = byId.get(rule.id);
        if (!baseRule) continue;
        const file = extra ? extra(rule) : ".";
        for (const f of fld)
          checkList(`${sec}.${rule.id}.${f}`, baseRule[f], rule[f], remap, file, rule.id);
      }
    }
  }
  checkGuardCoverage(addExp, basePolicy, candidatePolicy, baseFiles, newToOld);
  checkRatchetOwnersExpansion(add, basePolicy, candidatePolicy, newToOld, dirNewToOld);
};

const DOMAIN_TOPOLOGY_V2_BASELINE = "domain-topology-v2";

export const validatePolicyBaseline = (baseline) => {
  if (baseline !== undefined && baseline !== DOMAIN_TOPOLOGY_V2_BASELINE)
    return `Unknown policyBaseline: ${JSON.stringify(baseline)}`;
  return null;
};

const comparePolicyRatchets = ({
  graph,
  basePolicy,
  candidatePolicy,
  renamedFiles,
  baseFiles,
} = {}) => {
  const findings = [];
  const add = createCollector(findings, "ratchet-expansion");
  const failMarker = (message) =>
    add("error", ".", message, { details: { label: "policyBaseline" } });
  const result = { findings, topologyTransition: false };
  if (!candidatePolicy) return result;

  const marker = candidatePolicy.policyBaseline;
  const baseMarker = basePolicy?.policyBaseline;
  const invalid = validatePolicyBaseline(marker);
  if (invalid) {
    failMarker(invalid);
    return result;
  }
  if (!basePolicy) return result;
  if (baseMarker === DOMAIN_TOPOLOGY_V2_BASELINE && marker !== DOMAIN_TOPOLOGY_V2_BASELINE) {
    failMarker(`Cannot remove policyBaseline ${DOMAIN_TOPOLOGY_V2_BASELINE}`);
    return result;
  }
  if (baseMarker === undefined && marker === DOMAIN_TOPOLOGY_V2_BASELINE) {
    const oldRanks = basePolicy.directoryRanks ?? [];
    if (
      !oldRanks.some(({ id }) => id === "orchestration-v2-dag") ||
      oldRanks.some(({ id }) => id === "server-domain-dag")
    ) {
      failMarker("Domain topology baseline transition requires the pre-topology rank policy");
      return result;
    }
    checkTopologyTransition(add, basePolicy, candidatePolicy);
    return { findings, topologyTransition: findings.length === 0 };
  }

  const addExp = (file, msg, details, ruleId) => add("error", file, msg, { ruleId, details });
  checkMonotonicRatchets(add, addExp, basePolicy, candidatePolicy, renamedFiles, graph, baseFiles);
  return result;
};

export const evaluateRatchetExpansion = (options) => comparePolicyRatchets(options).findings;

export const isSizeBudgetFile = (file, rule) =>
  Boolean(
    rule &&
    CODE_EXTENSIONS.has(file.ext) &&
    matchesRootSet(file.path, rule.roots) &&
    !file.isTest &&
    !file.isTestkit &&
    !file.isGenerated &&
    !matchesAnyGlob(file.path, rule.excludePaths),
  );

const readRenamedSize = (graph, sizeBudgets, filePath) => {
  const file = graph.files.get(filePath);
  if (file) return { lines: file.lines, checked: isSizeBudgetFile(file, sizeBudgets) };

  const absolute = NodePath.resolve(graph.rootDir, filePath);
  const relative = toPosix(NodePath.relative(graph.rootDir, absolute));
  if (relative !== filePath || relative.startsWith("../") || NodePath.isAbsolute(relative))
    return null;
  if (!NodeFS.lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) return null;
  return { lines: countFileLines(NodeFS.readFileSync(absolute, "utf8")), checked: false };
};

const checkScanCoverage = (add, basePolicy, candidatePolicy) => {
  const baseScan = basePolicy.scan ?? {};
  const candidateScan = candidatePolicy.scan ?? {};
  const failScan = (field) => {
    const label = `scan.${field}`;
    add("error", ".", `Ratchet weakening in ${label}`, { details: { label } });
  };
  for (const field of ["sourceRoots", "rootFiles"]) {
    const previous = baseScan[field];
    const current = candidateScan[field];
    if (
      previous
        ? !Array.isArray(current) || !previous.every((entry) => current.includes(entry))
        : current !== undefined
    )
      failScan(field);
  }
  for (const field of ["ignoreDirectories", "ignoreRelativePaths"]) {
    if (candidateScan[field]?.some((entry) => !baseScan[field]?.includes(entry))) failScan(field);
  }
};

const checkRenamedOversizedFiles = (add, graph, basePolicy, candidatePolicy, renamedFiles) => {
  const base = basePolicy.sizeBudgets;
  const candidate = candidatePolicy.sizeBudgets;
  const hardLimit = Math.min(base?.hardMaxLines ?? 800, candidate?.hardMaxLines ?? 800);
  for (const [oldPath, filePath] of normalizeRenameMap(renamedFiles).oldToNew) {
    const baseCeiling = base?.maxLines?.[oldPath];
    if (baseCeiling === undefined) continue;
    const file = readRenamedSize(graph, candidate, filePath);
    if (!file || file.lines <= hardLimit) continue;
    if (file.checked && candidate.maxLines?.[filePath] !== undefined && file.lines <= baseCeiling)
      continue;
    const message = `Renamed oversized file must stay within its size budget from ${oldPath} (${baseCeiling} lines)`;
    const details = {
      label: "sizeBudgets.maxLines",
      oldPath,
      baseCeiling,
      actual: file.lines,
      checked: file.checked,
    };
    add("error", filePath, message, { details });
  }
};

export const compareBaseline = (
  graph,
  previousPolicy,
  candidatePolicy,
  renamedFiles,
  baseFiles,
) => {
  const basePolicy = withoutRetiredWorkspaces(previousPolicy, graph.repositoryFiles);
  const { findings, topologyTransition } = comparePolicyRatchets({
    graph,
    basePolicy,
    candidatePolicy,
    renamedFiles,
    baseFiles,
  });
  const add = createCollector(findings, "ratchet-expansion");
  checkScanCoverage(add, basePolicy, candidatePolicy);
  if (!topologyTransition) {
    checkRenamedOversizedFiles(add, graph, basePolicy, candidatePolicy, renamedFiles);
  }
  const infoNotes =
    topologyTransition && findings.length === 0
      ? ["[structure-check] verified one-time domain-topology-v2 baseline transition"]
      : [];
  return { findings, infoNotes };
};
