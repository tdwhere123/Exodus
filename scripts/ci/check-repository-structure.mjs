import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import { collectRepositoryGraph } from "./structureGraph.mjs";
import {
  createCollector,
  evaluateCycles,
  evaluateDirectoryRanks,
  evaluateDisallowedImports,
  evaluatePackageManifests,
  evaluateTestkitIsolation,
  matchesAnyGlob,
  matchesRootSet,
} from "./structureRules.mjs";

const USAGE = `Usage: node scripts/ci/check-repository-structure.mjs [options]

Options:
  --policy <path>             Path to repository structure policy JSON
  --root <dir>                Repository root directory to inspect
  --json                      Print JSON report to stdout
  --verbose                   Include soft warnings in text output
  --check-stale-ratchets      Fail on stale ratchet allowlist entries (default)
  --strict-ratchet            Alias for --check-stale-ratchets
  --no-check-stale-ratchets   Report stale ratchets without failing
  -h, --help                  Show this help text
`;

const evaluateBannedDirectoriesAndRetiredPaths = (graph, policy) => {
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
        matchesAnyGlob(dirPath, dirRule.excludeDirectories)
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
  for (const retired of policy.retiredPaths ?? []) {
    if (NodeFS.existsSync(NodePath.join(graph.rootDir, retired))) {
      addRetired("error", retired, `Retired path must remain absent: ${retired}`);
    }
  }
  return findings;
};

const evaluateNumericRatchetBudget = ({
  counts,
  ratchets,
  ruleName,
  unit,
  ratchetField,
  softLimit,
  hardLimit,
  staleDropThreshold,
}) => {
  const findings = [];
  const add = createCollector(findings, ruleName);
  const seen = new Set();
  let softWarnings = 0;

  for (const [itemPath, actual] of [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ceiling = ratchets[itemPath];
    if (ceiling !== undefined) {
      seen.add(itemPath);
      if (actual <= hardLimit) {
        add(
          "stale-ratchet",
          itemPath,
          `Dropped within ${hardLimit}-${unit} budget (${actual} ${unit}); remove ${ratchetField} ratchet (${ceiling})`,
          { details: { actual, ceiling } },
        );
      } else if (actual > ceiling) {
        add(
          "error",
          itemPath,
          `Exceeds ratcheted ${ratchetField} (${actual} > ${ceiling} ${unit})`,
          { details: { actual, ceiling } },
        );
      } else if (ceiling - actual >= staleDropThreshold) {
        add(
          "stale-ratchet",
          itemPath,
          `Shrank meaningfully (${actual} vs ratchet ${ceiling} ${unit}); tighten ${ratchetField} ratchet`,
          { details: { actual, ceiling } },
        );
      }
    } else if (actual > hardLimit) {
      add("error", itemPath, `Exceeds hard budget (${actual} > ${hardLimit} ${unit})`, {
        details: { actual, hardLimit },
      });
    } else if (actual >= softLimit) {
      softWarnings += 1;
      add("warning", itemPath, `Meets soft review threshold (${actual} >= ${softLimit} ${unit})`, {
        details: { actual, softLimit },
      });
    }
  }
  for (const [itemPath, ceiling] of Object.entries(ratchets)) {
    if (!seen.has(itemPath)) {
      add(
        "stale-ratchet",
        itemPath,
        `Stale ${ratchetField} ratchet (missing or excluded): ${itemPath} (${ceiling})`,
      );
    }
  }
  return {
    findings,
    softWarnings,
    checkedCount: counts.size,
    ratchetedCount: Object.keys(ratchets).length,
  };
};

const evaluateSizeBudgets = (graph, policy) => {
  const rule = policy.sizeBudgets;
  if (!rule)
    return { findings: [], metrics: { checkedFiles: 0, softWarnings: 0, overLimitRatchets: 0 } };
  const counts = new Map();
  for (const file of graph.files.values()) {
    if (
      !matchesRootSet(file.path, rule.roots) ||
      file.isTest ||
      file.isTestkit ||
      file.isGenerated ||
      matchesAnyGlob(file.path, rule.excludePaths)
    )
      continue;
    counts.set(file.path, file.lines);
  }
  const result = evaluateNumericRatchetBudget({
    counts,
    ratchets: rule.maxLines ?? {},
    ruleName: "size-budgets",
    unit: "lines",
    ratchetField: "maxLines",
    softLimit: rule.softWarningLines ?? 500,
    hardLimit: rule.hardMaxLines ?? 800,
    staleDropThreshold: rule.staleDropThreshold ?? 50,
  });
  return {
    findings: result.findings,
    metrics: {
      checkedFiles: result.checkedCount,
      softWarnings: result.softWarnings,
      overLimitRatchets: result.ratchetedCount,
    },
  };
};

const evaluateSiblingBudgets = (graph, policy) => {
  const rule = policy.siblingBudgets;
  if (!rule)
    return {
      findings: [],
      metrics: { checkedDirectories: 0, softWarnings: 0, overLimitRatchets: 0 },
    };
  const counts = new Map();
  for (const file of graph.files.values()) {
    if (!matchesRootSet(file.path, rule.roots) || file.isTest || file.isTestkit || file.isGenerated)
      continue;
    if (
      matchesAnyGlob(file.path, rule.excludePaths) ||
      matchesAnyGlob(file.dir, rule.excludeDirectories)
    )
      continue;
    counts.set(file.dir, (counts.get(file.dir) ?? 0) + 1);
  }
  const result = evaluateNumericRatchetBudget({
    counts,
    ratchets: rule.maxSiblings ?? {},
    ruleName: "sibling-budgets",
    unit: "files",
    ratchetField: "maxSiblings",
    softLimit: rule.softWarningSiblings ?? 10,
    hardLimit: rule.hardMaxSiblings ?? 12,
    staleDropThreshold: rule.staleDropThreshold ?? 3,
  });
  return {
    findings: result.findings,
    metrics: {
      checkedDirectories: result.checkedCount,
      softWarnings: result.softWarnings,
      overLimitRatchets: result.ratchetedCount,
    },
  };
};

const evaluateRootFileAllowlists = (graph, policy) => {
  const findings = [];
  const add = createCollector(findings, "root-file-allowlist");
  for (const rule of policy.rootFileAllowlists ?? []) {
    const dir = rule.directory.replace(/\/+$/, "");
    const allowed = new Set(rule.allowedFiles ?? []);
    const legacy = new Set(rule.legacyAllowedFiles ?? []);
    const seen = new Set();
    for (const file of graph.files.values()) {
      if (file.dir !== dir || (!rule.includeTests && (file.isTest || file.isTestkit))) continue;
      const base = NodePath.posix.basename(file.path);
      if (allowed.has(base)) continue;
      if (legacy.has(base)) seen.add(base);
      else
        add("error", file.path, `Unallowed root file in ${dir}/ (${rule.id}): ${base}`, {
          ruleId: rule.id,
        });
    }
    for (const stale of legacy) {
      if (!seen.has(stale)) {
        add(
          "stale-ratchet",
          `${dir}/${stale}`,
          `Stale root-file ratchet in ${rule.id} (file moved or deleted): ${stale}`,
          { ruleId: rule.id },
        );
      }
    }
  }
  return findings;
};

const evaluateForbiddenIds = (graph, policy) => {
  const rule = policy.forbiddenIds;
  if (!rule) return [];
  const findings = [];
  const add = createCollector(findings, "forbidden-ids");
  const extensions = new Set(
    rule.includeExtensions ?? [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
  );
  const compiled = (rule.rules ?? []).map((entry) => ({
    id: entry.id,
    description: entry.description ?? entry.id,
    regex: new RegExp(entry.pattern, entry.flags ?? "g"),
    excludePaths: entry.excludePaths ?? [],
    ignoreLineRegexes: (entry.ignoreLinePatterns ?? []).map((p) => new RegExp(p)),
  }));
  for (const relPath of graph.allFiles) {
    if (
      !matchesRootSet(relPath, rule.roots) ||
      !extensions.has(NodePath.posix.extname(relPath)) ||
      matchesAnyGlob(relPath, rule.excludePaths)
    )
      continue;
    const lines = NodeFS.readFileSync(NodePath.join(graph.rootDir, relPath), "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      for (const item of compiled) {
        if (
          matchesAnyGlob(relPath, item.excludePaths) ||
          item.ignoreLineRegexes.some((re) => re.test(lineText))
        )
          continue;
        item.regex.lastIndex = 0;
        const match = item.regex.exec(lineText);
        if (match) {
          add("error", relPath, `Forbidden identifier "${match[0]}" (${item.description})`, {
            ruleId: item.id,
            line: i + 1,
            details: { token: match[0] },
          });
        }
      }
    }
  }
  return findings;
};

export const evaluateAllRules = (graph, policy, options = {}) => {
  const checkStaleRatchets = options.checkStaleRatchets ?? true;
  const sizeResult = evaluateSizeBudgets(graph, policy);
  const siblingResult = evaluateSiblingBudgets(graph, policy);
  const findings = [
    ...evaluateCycles(graph, policy),
    ...evaluateDirectoryRanks(graph, policy),
    ...evaluateTestkitIsolation(graph, policy),
    ...evaluatePackageManifests(graph, policy),
    ...evaluateDisallowedImports(graph, policy),
    ...evaluateBannedDirectoriesAndRetiredPaths(graph, policy),
    ...sizeResult.findings,
    ...siblingResult.findings,
    ...evaluateRootFileAllowlists(graph, policy),
    ...evaluateForbiddenIds(graph, policy),
  ];
  const errors = findings.filter((f) => f.severity === "error");
  const staleRatchets = findings.filter((f) => f.severity === "stale-ratchet");
  const warnings = findings.filter((f) => f.severity === "warning");

  return {
    ok: errors.length === 0 && (!checkStaleRatchets || staleRatchets.length === 0),
    checkStaleRatchets,
    findings,
    counts: {
      errors: errors.length,
      staleRatchets: staleRatchets.length,
      warnings: warnings.length,
      totalFilesAnalyzed: graph.files.size,
      totalWorkspaces: graph.workspaces.length,
    },
    metrics: { sizeBudgets: sizeResult.metrics, siblingBudgets: siblingResult.metrics },
  };
};

export const parseCliArgs = (argv, defaultPolicyPath, defaultRootDir) => {
  const options = {
    policyPath: defaultPolicyPath,
    rootDir: defaultRootDir,
    json: false,
    verbose: false,
    checkStaleRatchets: true,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--verbose") options.verbose = true;
    else if (arg === "--check-stale-ratchets" || arg === "--strict-ratchet")
      options.checkStaleRatchets = true;
    else if (arg === "--no-check-stale-ratchets") options.checkStaleRatchets = false;
    else if (arg === "--policy") {
      const value = argv[++i];
      if (!value) throw new Error("--policy requires a file path");
      options.policyPath = NodePath.resolve(value);
    } else if (arg === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root requires a directory path");
      options.rootDir = NodePath.resolve(value);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
};

export const runStructureCheck = ({ rootDir, policyPath, checkStaleRatchets = true }) => {
  const policy = JSON.parse(NodeFS.readFileSync(policyPath, "utf8"));
  const graph = collectRepositoryGraph(rootDir, policy.scan);
  return evaluateAllRules(graph, policy, { checkStaleRatchets });
};

const formatFindingLine = (item) => {
  const location = item.line ? `${item.file}:${item.line}` : item.file;
  const tag = item.ruleId ? `${item.rule}/${item.ruleId}` : item.rule;
  return `  - [${tag}] ${location} - ${item.message}`;
};

export const formatHumanReport = (report, options = {}) => {
  const lines = [];
  const errors = report.findings.filter((f) => f.severity === "error");
  const stale = report.findings.filter((f) => f.severity === "stale-ratchet");
  const warnings = report.findings.filter((f) => f.severity === "warning");

  if (errors.length > 0) {
    lines.push(`Structure Violations (${errors.length}):`);
    for (const item of errors) lines.push(formatFindingLine(item));
  }
  if (stale.length > 0) {
    const label = report.checkStaleRatchets
      ? `Stale Ratchet Entries (${stale.length}, failing)`
      : `Stale Ratchet Entries (${stale.length}, non-fatal)`;
    lines.push(`${label}:`);
    for (const item of stale) lines.push(formatFindingLine(item));
  }
  if (options.verbose && warnings.length > 0) {
    lines.push(`Soft Review Warnings (${warnings.length}):`);
    for (const item of warnings) lines.push(formatFindingLine(item));
  }
  const status = report.ok ? "PASS" : "FAIL";
  lines.push(
    `[structure-check] ${status}: ${report.counts.totalFilesAnalyzed} code files across ${report.counts.totalWorkspaces} workspaces | errors=${report.counts.errors} staleRatchets=${report.counts.staleRatchets} warnings=${report.counts.warnings}`,
  );
  return lines.join("\n");
};

const main = () => {
  const defaultPolicyPath = NodePath.join(import.meta.dirname, "repository-structure-policy.json");
  const defaultRootDir = NodePath.resolve(import.meta.dirname, "../..");
  let parsed;
  try {
    parsed = parseCliArgs(NodeProcess.argv.slice(2), defaultPolicyPath, defaultRootDir);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    NodeProcess.exit(1);
    return;
  }
  if (parsed.help) {
    console.log(USAGE);
    return;
  }
  const report = runStructureCheck(parsed);
  if (parsed.json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatHumanReport(report, { verbose: parsed.verbose }));
  if (!report.ok) NodeProcess.exit(1);
};

const invokedEntry = NodeProcess.argv[1];
if (
  invokedEntry &&
  NodeURL.pathToFileURL(NodePath.resolve(invokedEntry)).href === import.meta.url
) {
  main();
}
