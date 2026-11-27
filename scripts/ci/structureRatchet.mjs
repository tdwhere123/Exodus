import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { countFileLines, toPosix } from "./structureGraph.mjs";
import {
  compileGlob,
  isValidOwnerScope,
  matchesAnyGlob,
  matchesRootSet,
} from "./structureGlobs.mjs";
import { createCollector, cycleRoots, matchesExternalPrefix } from "./structureRules.mjs";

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
const DEFAULT_TESTKIT_PRODUCTION_ROOTS = ["apps/*/src", "packages/*/src"];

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
  compareRule("cycles", (before, after, fail) => {
    if (!containsAll(cycleRoots(after), cycleRoots(before))) fail("roots");
    if (before.checkRuntime !== false && after.checkRuntime === false) fail("checkRuntime");
    for (const field of ["includeTests", "checkType"])
      if (before[field] && !after[field]) fail(field);
  });
  compareRule("packageManifestRules", (before, after, fail) => {
    for (const field of ["packages", "forbiddenDependencies"])
      if (!containsAll(after[field], before[field])) fail(field);
    for (const field of ["forbidRootExport", "forbidWildcardExports", "includeDevDependencies"])
      if (before[field] && !after[field]) fail(field);
  });
  compareRule("disallowedImports", (before, after, fail) => {
    for (const field of ["includeTests", "forbidBuiltins"])
      if (before[field] && !after[field]) fail(field);
    if (before.checkTypeEdges !== false && after.checkTypeEdges === false) fail("checkTypeEdges");
    if (before.allowSamePackageSelfImport !== true && after.allowSamePackageSelfImport === true)
      fail("allowSamePackageSelfImport");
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
  for (const [section, defaultLimit] of [
    ["sizeBudgets", 800],
    ["functionBudgets", 120],
    ["privateBarrels", null],
  ]) {
    const before = basePolicy[section];
    if (!before) continue;
    const after = candidatePolicy[section];
    if (!after) {
      report(section);
      continue;
    }
    if (!preservesRoots(before.roots, after.roots)) report(`${section}.roots`);
    if (!containsAll(before.excludePaths, after.excludePaths)) report(`${section}.excludePaths`);
    if (defaultLimit !== null) {
      const limit = after.hardMaxLines ?? defaultLimit;
      if (!Number.isFinite(limit) || limit > (before.hardMaxLines ?? defaultLimit))
        report(`${section}.hardMaxLines`);
    }
  }
  const beforeTestkit = basePolicy.testkitIsolation;
  if (beforeTestkit) {
    const afterTestkit = candidatePolicy.testkitIsolation;
    if (!isPlainObject(afterTestkit)) {
      report("testkitIsolation");
    } else {
      const beforeProdRoots = beforeTestkit.productionRoots;
      const prodRootsPreserved =
        beforeProdRoots === undefined
          ? containsAll(
              afterTestkit.productionRoots ?? DEFAULT_TESTKIT_PRODUCTION_ROOTS,
              DEFAULT_TESTKIT_PRODUCTION_ROOTS,
            )
          : !beforeProdRoots.length ||
            (Array.isArray(afterTestkit.productionRoots) &&
              containsAll(afterTestkit.productionRoots, beforeProdRoots));
      if (!prodRootsPreserved) report("testkitIsolation.productionRoots");
      if (!containsAll(afterTestkit.testkitMatchers, beforeTestkit.testkitMatchers)) {
        report("testkitIsolation.testkitMatchers");
      }
    }
  }
};

const checkMonotonicRatchets = (add, addExp, basePolicy, candidatePolicy, renamedFiles) => {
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
};

const DOMAIN_TOPOLOGY_V2_BASELINE = "domain-topology-v2";

const TARGET_DOMAIN_PREFIXES = [
  "access/",
  "automation/",
  "bot/",
  "content/",
  "conversation/",
  "execution/",
  "host/",
  "legacy-ade/",
  "observation/",
  "protocol/",
  "source/",
  "work/",
  "workflow/",
  "workspace/",
];

const CANONICAL_TOPOLOGY_RANKS = {
  "server-domain-dag": [
    [0, ["platform/"]],
    [1, ["protocol/"]],
    [2, ["host/", "access/"]],
    [3, ["workspace/", "source/", "content/"]],
    [4, ["execution/", "observation/"]],
    [5, ["bot/", "work/"]],
    [6, ["conversation/", "workflow/"]],
    [7, ["automation/"]],
    [8, ["legacy-ade/"]],
    [9, ["transport/"]],
    [10, ["composition/"]],
  ],
  "execution-engine-dag": [
    [0, ["policy/", "history/", "checkpoint-diff/Errors.ts", "checkpoint-diff/Diffs.ts"]],
    [1, ["journal/", "projects/", "live/", "checkpoint-diff/CheckpointStore.ts"]],
    [2, ["projection/"]],
    [3, ["commit/", "streams/"]],
    [4, ["sessions/"]],
    [5, ["checkpoints/", "continuity/"]],
    [6, ["execution/"]],
    [7, ["commands/"]],
    [8, ["threads/"]],
    [9, ["reactions/", "milestones/", "checkpoint-diff/CheckpointDiffQuery.ts"]],
    [10, ["effects/"]],
  ],
};

const TARGET_ROOT_ALLOWLIST_PREFIXES = {
  "packages/contracts/src": TARGET_DOMAIN_PREFIXES,
  "packages/contracts/test": TARGET_DOMAIN_PREFIXES,
  "packages/client-runtime/src": [...TARGET_DOMAIN_PREFIXES, "transport/"],
  "packages/client-runtime/test": [...TARGET_DOMAIN_PREFIXES, "transport/", "testkit/"],
  "apps/server/src": [...TARGET_DOMAIN_PREFIXES, "platform/", "transport/", "composition/"],
  "apps/server/test": [
    ...TARGET_DOMAIN_PREFIXES,
    "platform/",
    "transport/",
    "composition/",
    "integration/",
    "testkit/",
  ],
};

const hasExactRankAssignments = (ranks, expectedEntries) => {
  if (
    !Array.isArray(ranks) ||
    !ranks.every((entry) => Number.isInteger(entry?.rank) && Array.isArray(entry.buckets))
  )
    return false;
  const expected = expectedEntries.flatMap(([rank, buckets]) =>
    buckets.map((bucket) => JSON.stringify([rank, bucket])),
  );
  const actual = rankAssignments({ ranks });
  return (
    actual.length === expected.length &&
    containsAll(actual, expected) &&
    containsAll(expected, actual)
  );
};

export const validatePolicyBaseline = (baseline) => {
  if (baseline !== undefined && baseline !== DOMAIN_TOPOLOGY_V2_BASELINE)
    return `Unknown policyBaseline: ${JSON.stringify(baseline)}`;
  return null;
};

const checkTopologyTransition = (add, basePolicy, candidatePolicy) => {
  const require = (condition, label) => {
    if (!condition) {
      add("error", ".", `Domain topology baseline transition requires ${label}`, {
        details: { label },
      });
    }
  };
  const checkRule = (section, id, checks) => {
    const rules = (candidatePolicy[section] ?? []).filter((rule) => rule.id === id);
    const label = `${section}.${id}`;
    require(rules.length === 1, label);
    if (rules.length !== 1) return;
    const [rule] = rules;
    for (const [field, check] of Object.entries(checks)) {
      require(check(rule[field], rule), `${label}.${field}`);
    }
  };
  const isTrue = (value) => value === true;
  const isEmptyList = (value) => Array.isArray(value) && value.length === 0;
  const hasNoEntries = (value) => value === undefined || isEmptyList(value);
  const includes =
    (...entries) =>
    (value) =>
      containsAll(value, entries);
  const limitsExclusionsTo =
    (...entries) =>
    (value) =>
      value === undefined || (Array.isArray(value) && containsAll(entries, value));

  for (const [id, root] of [
    ["server-domain-dag", "apps/server/src"],
    ["execution-engine-dag", "apps/server/src/execution/engine"],
  ]) {
    checkRule("directoryRanks", id, {
      root: (value) => value === root,
      requireAllFilesAssigned: isTrue,
      checkTypeEdges: isTrue,
      forbidSameRankCrossBucket: isTrue,
      ranks: (value) => hasExactRankAssignments(value, CANONICAL_TOPOLOGY_RANKS[id]),
      allowedUpwardEdges: isEmptyList,
      allowedSameRankEdges: isEmptyList,
      allowedExternalImports: isEmptyList,
      excludePaths: hasNoEntries,
    });
  }

  checkRule("disallowedImports", "no-target-imports-legacy", {
    from: includes(
      "packages/contracts/src/**",
      "packages/client-runtime/src/**",
      "apps/server/src/**",
    ),
    forbidTargetPaths: includes("**/legacy-ade/**"),
    checkTypeEdges: isTrue,
    excludeFrom: limitsExclusionsTo("**/legacy-ade/**", "apps/server/src/composition/legacy/**"),
    allowTargetPaths: hasNoEntries,
    excludeTargetPaths: hasNoEntries,
  });
  checkRule("disallowedImports", "no-direct-concrete-driver-imports", {
    from: includes("apps/*/src/**", "packages/*/src/**", "packages/connectors/*/src/**"),
    forbidTargetPackages: includes(
      "@exodus/provider-pi",
      "@exodus/source-control-github",
      "@exodus/source-control-gitlab",
      "@exodus/source-control-bitbucket",
      "@exodus/source-control-forgejo",
      "@exodus/source-control-azure-devops",
      "@exodus/secret-provider-onepassword",
      "@exodus/issue-tracker-linear",
      "@exodus/connector-*",
    ),
    forbidTargetPaths: includes(
      "packages/{provider-pi,source-control-github,source-control-gitlab,source-control-bitbucket,source-control-forgejo,source-control-azure-devops,secret-provider-onepassword,issue-tracker-linear}/**",
      "packages/connectors/*/**",
    ),
    checkTypeEdges: isTrue,
    excludeFrom: limitsExclusionsTo(
      "apps/server/src/composition/drivers/**",
      "apps/server/src/composition/connectors/**",
      "packages/client-runtime/src/execution/provider/providerClients.ts",
      "packages/secret-provider-definitions/src/**",
      "packages/source-control-definitions/src/**",
    ),
    allowTargetPaths: hasNoEntries,
    excludeTargetPaths: hasNoEntries,
    allowedEdges: isEmptyList,
    allowSamePackageSelfImport: isTrue,
  });
  checkRule("disallowedImports", "no-browser-server-subpaths", {
    from: includes(
      "apps/web/src/**",
      "apps/mobile/src/**",
      "packages/client-runtime/src/**",
      "packages/contracts/src/**",
    ),
    forbidPackageSubpathPatterns: includes("@exodus/*/server", "@exodus/*/server/**"),
    checkTypeEdges: isTrue,
    excludeFrom: hasNoEntries,
    allowTargetPaths: hasNoEntries,
    excludeTargetPaths: hasNoEntries,
    allowedEdges: isEmptyList,
  });

  for (const [id, roots] of [
    ["server", ["apps/server/src"]],
    ["contracts", ["packages/contracts/src"]],
    ["client-runtime", ["packages/client-runtime/src"]],
    ["execution-engine", ["apps/server/src/execution/engine"]],
    ["server-transport", ["apps/server/src/transport"]],
    ["backend-combined", ["apps/server/src", "packages/provider-core/src", "packages/provider-pi/src"]],
  ]) {
    checkRule("cycles", id, {
      roots: (_, rule) => containsAll(cycleRoots(rule), roots),
      checkRuntime: (value) => value !== false,
      checkType: isTrue,
      allowedRuntimeCycles: isEmptyList,
      allowedTypeCycles: isEmptyList,
    });
  }

  checkRule("packageManifestRules", "shared-no-root-barrel", {
    packages: includes("packages/shared", "packages/contracts", "packages/client-runtime"),
    forbidRootExport: isTrue,
    forbidWildcardExports: isTrue,
  });

  for (const [directory, expectedPrefixes] of Object.entries(TARGET_ROOT_ALLOWLIST_PREFIXES)) {
    const isTestDir = directory.endsWith("/test");
    const rules = (candidatePolicy.rootFileAllowlists ?? []).filter(
      (entry) => trimDirectory(entry?.directory) === directory,
    );
    const rule = rules.length === 1 ? rules[0] : null;
    const validPrefixes =
      rule !== null &&
      Array.isArray(rule.allowedPrefixes) &&
      rule.allowedPrefixes.length > 0 &&
      rule.allowedPrefixes.every(
        (prefix) => typeof prefix === "string" && expectedPrefixes.includes(prefix),
      ) &&
      (!isTestDir || rule.includeTests === true);
    require(validPrefixes, `rootFileAllowlists.${directory}.allowedPrefixes`);
    if (rule) {
      require(isEmptyList(rule.allowedFiles), `rootFileAllowlists.${directory}.allowedFiles`);
      require(
        hasNoEntries(rule.legacyAllowedFiles),
        `rootFileAllowlists.${directory}.legacyAllowedFiles`,
      );
    }
  }

  const testkit = candidatePolicy.testkitIsolation;
  require(isPlainObject(testkit), "testkitIsolation");
  if (isPlainObject(testkit)) {
    require(
      includes("apps/*/src", "packages/*/src")(testkit.productionRoots),
      "testkitIsolation.productionRoots",
    );
    require(
      Array.isArray(testkit.testkitMatchers) &&
        testkit.testkitMatchers.length > 0 &&
        testkit.testkitMatchers.every(
          (entry) => typeof entry === "string" && entry.trim().length > 0,
        ),
      "testkitIsolation.testkitMatchers",
    );
    require(isEmptyList(testkit.allowedImports), "testkitIsolation.allowedImports");
  }

  for (const [section, defaultLimit] of [
    ["sizeBudgets", 800],
    ["functionBudgets", 120],
  ]) {
    const budget = candidatePolicy[section];
    const limit = budget?.hardMaxLines ?? defaultLimit;
    require(
      budget && Number.isFinite(limit) && limit <= (basePolicy[section]?.hardMaxLines ?? defaultLimit),
      `${section}.hardMaxLines`,
    );
  }
};

const comparePolicyRatchets = ({ basePolicy, candidatePolicy, renamedFiles } = {}) => {
  const findings = [];
  const add = createCollector(findings, "ratchet-expansion");
  const failMarker = (message) => add("error", ".", message, { details: { label: "policyBaseline" } });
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
  checkMonotonicRatchets(add, addExp, basePolicy, candidatePolicy, renamedFiles);
  return result;
};

export const evaluateRatchetExpansion = (options) => comparePolicyRatchets(options).findings;

export const isSizeBudgetFile = (file, rule) =>
  Boolean(
    rule &&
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

export const compareBaseline = (graph, basePolicy, candidatePolicy, renamedFiles) => {
  const { findings, topologyTransition } = comparePolicyRatchets({
    basePolicy,
    candidatePolicy,
    renamedFiles,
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
