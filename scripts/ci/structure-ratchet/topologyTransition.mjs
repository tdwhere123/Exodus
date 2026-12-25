import { cycleRoots } from "../structureRules.mjs";
import { containsAll, isPlainObject, rankAssignments, trimDirectory } from "./guardCoverage.mjs";

// Older merge bases still guard the Expo client and scan the hosted relay.
// Use the Git inventory independently of candidate scan settings. Keep every
// other rule, including the desktop owner's obligations, in the comparison.
export function withoutRetiredWorkspaces(base, files) {
  const isExpoCycle = (rule) =>
    rule.id === "mobile" && rule.root === "apps/mobile/src" && !rule.roots;
  if (
    !files ||
    !base.cycles?.some(isExpoCycle) ||
    files.some((file) => /^(apps\/mobile|infra)(\/|$)/.test(file))
  )
    return base;

  const previous = structuredClone(base);
  previous.cycles = previous.cycles.filter((rule) => !isExpoCycle(rule));
  previous.disallowedImports = previous.disallowedImports?.filter(
    (rule) =>
      !(
        rule.id === "mobile-client-boundary" &&
        rule.from?.length === 1 &&
        rule.from[0] === "apps/mobile/src/**"
      ),
  );
  for (const rule of previous.disallowedImports ?? []) {
    if (rule.id === "no-browser-server-subpaths") {
      rule.from = rule.from.filter((path) => path !== "apps/mobile/src/**");
    }
    if (rule.id === "exodus-no-legacy-or-client-ui") {
      rule.forbidTargetPaths = rule.forbidTargetPaths.filter((path) => path !== "apps/mobile/**");
      rule.forbidTargetPackages = rule.forbidTargetPackages.filter(
        (name) => name !== "@exodus/mobile",
      );
    }
  }
  if (previous.scan?.sourceRoots) {
    previous.scan.sourceRoots = previous.scan.sourceRoots.filter((root) => root !== "infra");
  }
  const owners = previous.ratchetOwners;
  if (owners?.desktopAndMobile && !owners.desktop) {
    owners.desktop = owners.desktopAndMobile;
    delete owners.desktopAndMobile;
  }
  return previous;
}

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

export const checkTopologyTransition = (add, basePolicy, candidatePolicy) => {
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
    from: includes(
      "apps/*/src/**",
      "packages/*/src/**",
      "packages/connectors/*/src/**",
      "packages/issue-trackers/*/src/**",
      "packages/providers/*/src/**",
      "packages/secret-providers/*/src/**",
      "packages/source-control/*/src/**",
    ),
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
      "packages/providers/pi/**",
      "packages/source-control/{github,gitlab,bitbucket,forgejo,azure-devops}/**",
      "packages/secret-providers/onepassword/**",
      "packages/issue-trackers/linear/**",
      "packages/connectors/*/**",
    ),
    checkTypeEdges: isTrue,
    excludeFrom: limitsExclusionsTo(
      "apps/server/src/composition/drivers/**",
      "apps/server/src/composition/connectors/**",
      "packages/client-runtime/src/execution/provider/providerClients.ts",
      "packages/secret-providers/definitions/src/**",
      "packages/source-control/definitions/src/**",
    ),
    allowTargetPaths: hasNoEntries,
    excludeTargetPaths: hasNoEntries,
    allowedEdges: isEmptyList,
    allowSamePackageSelfImport: isTrue,
  });
  checkRule("disallowedImports", "no-browser-server-subpaths", {
    from: includes(
      "apps/web/src/**",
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
    [
      "backend-combined",
      ["apps/server/src", "packages/providers/core/src", "packages/providers/pi/src"],
    ],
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
      require(hasNoEntries(
        rule.legacyAllowedFiles,
      ), `rootFileAllowlists.${directory}.legacyAllowedFiles`);
    }
  }

  const testkit = candidatePolicy.testkitIsolation;
  require(isPlainObject(testkit), "testkitIsolation");
  if (isPlainObject(testkit)) {
    require(includes(
      "apps/*/src",
      "packages/*/src",
      "packages/connectors/*/src",
      "packages/issue-trackers/*/src",
      "packages/providers/*/src",
      "packages/secret-providers/*/src",
      "packages/source-control/*/src",
    )(testkit.productionRoots), "testkitIsolation.productionRoots");
    require(Array.isArray(testkit.testkitMatchers) &&
      testkit.testkitMatchers.length > 0 &&
      testkit.testkitMatchers.every(
        (entry) => typeof entry === "string" && entry.trim().length > 0,
      ), "testkitIsolation.testkitMatchers");
    require(isEmptyList(testkit.allowedImports), "testkitIsolation.allowedImports");
  }

  for (const [section, defaultLimit] of [
    ["sizeBudgets", 800],
    ["functionBudgets", 120],
  ]) {
    const budget = candidatePolicy[section];
    const limit = budget?.hardMaxLines ?? defaultLimit;
    require(budget &&
      Number.isFinite(limit) &&
      limit <= (basePolicy[section]?.hardMaxLines ?? defaultLimit), `${section}.hardMaxLines`);
  }
};
