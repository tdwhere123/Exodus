import { cycleRoots, matchesExternalPrefix } from "../structureRules.mjs";
import { regexPreservesPattern } from "../structureNaming.mjs";

const DEFAULT_TESTKIT_PRODUCTION_ROOTS = ["apps/*/src", "packages/*/src"];

export const isPlainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export const containsAll = (values, required) =>
  !required?.length || (Array.isArray(values) && required.every((entry) => values.includes(entry)));

export const preservesRoots = (before, after) =>
  !after?.length || (!!before?.length && containsAll(after, before));

export const rankAssignments = (rule) =>
  (rule.ranks ?? []).flatMap(({ rank, buckets }) =>
    buckets.map((bucket) => JSON.stringify([rank, bucket])),
  );

export const edgeDirections = (rule) =>
  (rule.forbiddenEdges ?? []).map(({ from, to }) => `${from} -> ${to}`);

export const trimDirectory = (path = "") => path.replace(/\/+$/, "");

const checkBudgetSection = (report, before, after, section, defaultLimit) => {
  if (!before) return;
  if (!isPlainObject(after)) {
    report(section);
    return;
  }
  if (!preservesRoots(before.roots, after.roots)) report(`${section}.roots`);
  if (!containsAll(before.excludePaths, after.excludePaths)) report(`${section}.excludePaths`);
  if (defaultLimit !== null) {
    const limit = after.hardMaxLines ?? defaultLimit;
    if (!Number.isFinite(limit) || limit > (before.hardMaxLines ?? defaultLimit)) {
      report(`${section}.hardMaxLines`);
    }
  }
};

const checkSiblingBudgets = (report, before, after) => {
  if (!before) return;
  if (!isPlainObject(after)) {
    report("siblingBudgets");
    return;
  }
  if (!preservesRoots(before.roots, after.roots)) report("siblingBudgets.roots");
  for (const field of ["excludePaths", "excludeDirectories"]) {
    if (!containsAll(before[field], after[field])) report(`siblingBudgets.${field}`);
  }
  for (const [field, fallback] of [
    ["hardMaxSiblings", 12],
    ["softWarningSiblings", 10],
    ["staleDropThreshold", 3],
  ]) {
    const limit = after[field] ?? fallback;
    if (!Number.isFinite(limit) || limit > (before[field] ?? fallback)) {
      report(`siblingBudgets.${field}`);
    }
  }
};

const checkTestkitIsolation = (report, beforeTestkit, afterTestkit) => {
  if (!beforeTestkit) return;
  if (!isPlainObject(afterTestkit)) {
    report("testkitIsolation");
    return;
  }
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
};

const checkBannedDirectories = (report, before, after) => {
  if (!before) return;
  if (!isPlainObject(after)) {
    report("bannedDirectories");
    return;
  }
  if (!preservesRoots(before.roots, after.roots)) report("bannedDirectories.roots");
  for (const field of ["excludeDirectories", "excludePaths"]) {
    if (!containsAll(before[field], after[field])) report(`bannedDirectories.${field}`);
  }
  const lower = (values) => (values ?? []).map((value) => String(value).toLowerCase());
  if (!containsAll(lower(after.bannedExactNames), lower(before.bannedExactNames))) {
    report("bannedDirectories.bannedExactNames");
  }
  const afterPatterns = after.bannedNamePatterns ?? [];
  if (!Array.isArray(afterPatterns)) {
    report("bannedDirectories.bannedNamePatterns");
    return;
  }
  try {
    for (const pattern of afterPatterns) {
      if (typeof pattern !== "string" || pattern.length === 0) {
        report("bannedDirectories.bannedNamePatterns");
        return;
      }
      RegExp(pattern, "i");
    }
  } catch {
    report("bannedDirectories.bannedNamePatterns");
    return;
  }
  const preserved = (before.bannedNamePatterns ?? []).every(
    (pattern) =>
      afterPatterns.includes(pattern) ||
      afterPatterns.some((candidate) => regexPreservesPattern(pattern, "i", candidate, "i")),
  );
  if (!preserved) report("bannedDirectories.bannedNamePatterns");
};

const checkRetiredPaths = (report, before, after) => {
  if (before === undefined) return;
  if (Array.isArray(before)) {
    if ((before.length > 0 || after !== undefined) && (!Array.isArray(after) || !containsAll(after, before))) {
      report("retiredPaths");
    }
    return;
  }
  if (isPlainObject(before)) {
    if (!isPlainObject(after)) {
      report("retiredPaths");
      return;
    }
    if (!containsAll(after.paths, before.paths)) report("retiredPaths.paths");
    if (!containsAll(before.excludePaths, after.excludePaths)) report("retiredPaths.excludePaths");
  }
};

const checkPatternMapPreserved = (report, label, beforeMap, afterMap) => {
  if (afterMap === undefined) return;
  if (!isPlainObject(afterMap)) {
    report(label);
    return;
  }
  for (const [key, afterList] of Object.entries(afterMap)) {
    const beforeList = isPlainObject(beforeMap) ? beforeMap[key] : undefined;
    if (!containsAll(beforeList, afterList)) {
      report(label);
      return;
    }
  }
};

const checkSectionLinePatternsPreserved = (report, beforeMap, afterMap) => {
  const label = "forbiddenIds.ignoreMarkdownSectionLinePatterns";
  if (afterMap === undefined) return;
  if (!isPlainObject(afterMap)) {
    report(label);
    return;
  }
  for (const [file, afterEntry] of Object.entries(afterMap)) {
    const beforeEntry = isPlainObject(beforeMap) ? beforeMap[file] : undefined;
    if (!isPlainObject(beforeEntry) || !isPlainObject(afterEntry)) {
      report(label);
      return;
    }
    if (!containsAll(beforeEntry.headings, afterEntry.headings)) {
      report(label);
      return;
    }
    if (
      beforeEntry.patterns !== undefined &&
      (afterEntry.patterns === undefined || !containsAll(beforeEntry.patterns, afterEntry.patterns))
    ) {
      report(label);
      return;
    }
  }
};

const checkForbiddenIdRule = (report, beforeRule, afterRule) => {
  const label = `forbiddenIds.rules.${beforeRule.id}`;
  if (!afterRule) {
    report(label);
    return;
  }
  const fail = (field) => report(`${label}.${field}`);
  if (!beforeRule.codeOnly && afterRule.codeOnly) fail("codeOnly");
  if (beforeRule.includeTests !== false && afterRule.includeTests === false) fail("includeTests");
  for (const field of ["paths", "roots", "include"]) {
    if (!preservesRoots(beforeRule[field], afterRule[field])) fail(field);
  }
  for (const field of ["excludePaths", "allowPaths", "ignoreLinePatterns"]) {
    if (!containsAll(beforeRule[field], afterRule[field])) fail(field);
  }
  const beforeFlags = beforeRule.flags ?? "g";
  const afterFlags = afterRule.flags ?? "g";
  let flagsValid = false;
  try {
    if (typeof afterFlags === "string") {
      RegExp("", afterFlags);
      flagsValid = true;
    }
  } catch {
    flagsValid = false;
  }
  const flagsWeakened =
    !flagsValid ||
    [...beforeFlags].some((ch) => !afterFlags.includes(ch)) ||
    (afterFlags.includes("y") && !beforeFlags.includes("y"));
  if (flagsWeakened) {
    fail("flags");
    return;
  }
  let patternValid = false;
  try {
    if (typeof afterRule.pattern === "string" && afterRule.pattern.length > 0) {
      RegExp(afterRule.pattern, afterFlags);
      patternValid = true;
    }
  } catch {
    patternValid = false;
  }
  if (!patternValid) {
    fail("pattern");
    return;
  }
  if (
    (afterRule.pattern !== beforeRule.pattern || afterFlags !== beforeFlags) &&
    !regexPreservesPattern(beforeRule.pattern, beforeFlags, afterRule.pattern, afterFlags)
  ) {
    fail("pattern");
  }
};

const checkForbiddenIds = (report, before, after) => {
  if (!before) return;
  if (!isPlainObject(after)) {
    report("forbiddenIds");
    return;
  }
  if (!containsAll(after.codeIdExtensions, before.codeIdExtensions)) {
    report("forbiddenIds.codeIdExtensions");
  }
  if (!containsAll(before.binaryExtensions, after.binaryExtensions)) {
    report("forbiddenIds.binaryExtensions");
  }
  for (const field of ["excludePaths", "allowPaths"]) {
    if (!containsAll(before[field], after[field])) report(`forbiddenIds.${field}`);
  }
  for (const field of ["roots", "include"]) {
    if (!preservesRoots(before[field], after[field])) report(`forbiddenIds.${field}`);
  }
  if (before.includeTests !== false && after.includeTests === false) {
    report("forbiddenIds.includeTests");
  }
  for (const field of [
    "maskFileLinePatterns",
    "ignoreMarkdownSections",
    "ignoreFileLinePatterns",
  ]) {
    checkPatternMapPreserved(report, `forbiddenIds.${field}`, before[field], after[field]);
  }
  checkSectionLinePatternsPreserved(
    report,
    before.ignoreMarkdownSectionLinePatterns,
    after.ignoreMarkdownSectionLinePatterns,
  );
  const afterRules = new Map(
    (Array.isArray(after.rules) ? after.rules : []).map((rule) => [rule?.id, rule]),
  );
  for (const beforeRule of before.rules ?? []) {
    checkForbiddenIdRule(report, beforeRule, afterRules.get(beforeRule.id));
  }
};

export const checkGuardCoverage = (add, basePolicy, candidatePolicy) => {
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
    checkBudgetSection(report, basePolicy[section], candidatePolicy[section], section, defaultLimit);
  }
  checkSiblingBudgets(report, basePolicy.siblingBudgets, candidatePolicy.siblingBudgets);
  checkTestkitIsolation(report, basePolicy.testkitIsolation, candidatePolicy.testkitIsolation);
  checkBannedDirectories(report, basePolicy.bannedDirectories, candidatePolicy.bannedDirectories);
  checkRetiredPaths(report, basePolicy.retiredPaths, candidatePolicy.retiredPaths);
  checkForbiddenIds(report, basePolicy.forbiddenIds, candidatePolicy.forbiddenIds);
};
