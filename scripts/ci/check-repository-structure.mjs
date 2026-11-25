import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import { collectRepositoryGraph, toPosix } from "./structureGraph.mjs";
import { matchesAnyGlob, matchesRootSet } from "./structureGlobs.mjs";
import {
  createCollector,
  evaluateCycles,
  evaluateDirectoryRanks,
  evaluateDisallowedImports,
  evaluatePackageManifests,
  evaluatePrivateBarrels,
  evaluateRatchetExpansion,
  evaluateRatchetOwners,
  evaluateTestkitIsolation,
} from "./structureRules.mjs";

export { evaluateRatchetExpansion, evaluateRatchetOwners };

const USAGE = `Usage: node scripts/ci/check-repository-structure.mjs [options]

Options:
  --policy <path>             Path to repository structure policy JSON
  --root <dir>                Repository root directory to inspect
  --base-ref <ref>            Git base ref for merge-base ratchet check (default: auto main)
  --base-policy <path>        Explicit base policy JSON for ratchet-expansion comparison
  --check-merge-base          Enforce monotonic ratchet comparison against merge-base (default)
  --no-check-merge-base       Skip git merge-base ratchet-expansion comparison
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

const evaluateFunctionBudgets = (graph, policy) => {
  const rule = policy.functionBudgets;
  if (!rule) {
    return {
      findings: [],
      metrics: { checkedFunctions: 0, softWarnings: 0, overLimitRatchets: 0 },
    };
  }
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
    for (const [fnName, lines] of file.functions ?? []) {
      const fnKey = `${file.path}#${fnName}`;
      counts.set(fnKey, Math.max(counts.get(fnKey) ?? 0, lines));
    }
  }
  const result = evaluateNumericRatchetBudget({
    counts,
    ratchets: rule.maxFunctionLines ?? {},
    ruleName: "function-budgets",
    unit: "lines",
    ratchetField: "maxFunctionLines",
    softLimit: rule.softWarningLines ?? 80,
    hardLimit: rule.hardMaxLines ?? 120,
    staleDropThreshold: rule.staleDropThreshold ?? 15,
  });
  return {
    findings: result.findings,
    metrics: {
      checkedFunctions: result.checkedCount,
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

const lineNumberFromOffset = (text, index) => {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
};

const evaluateForbiddenIds = (graph, policy) => {
  const rule = policy.forbiddenIds;
  if (!rule) return [];
  const findings = [];
  const add = createCollector(findings, "forbidden-ids");
  const extensions = new Set(
    rule.includeExtensions ?? [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
  );
  const rootFiles = new Set(rule.rootFiles ?? []);
  const compiled = (rule.rules ?? []).map((entry) => ({
    id: entry.id,
    description: entry.description ?? entry.id,
    regex: new RegExp(entry.pattern, entry.flags ?? "g"),
    excludePaths: entry.excludePaths ?? [],
    ignoreLineRegexes: (entry.ignoreLinePatterns ?? []).map((p) => new RegExp(p)),
  }));
  for (const relPath of graph.allFiles) {
    const ext = NodePath.posix.extname(relPath);
    const isRootFile = rootFiles.has(relPath);
    const isAgentsMarkdown = ext === ".md" && relPath.startsWith(".agents/");
    if (
      (!isRootFile && !matchesRootSet(relPath, rule.roots)) ||
      (!isRootFile && !isAgentsMarkdown && !extensions.has(ext)) ||
      matchesAnyGlob(relPath, rule.excludePaths)
    )
      continue;
    for (const item of compiled) {
      if (matchesAnyGlob(relPath, item.excludePaths)) continue;
      item.regex.lastIndex = 0;
      const pathMatch = item.regex.exec(relPath);
      if (pathMatch) {
        add(
          "error",
          relPath,
          `Forbidden identifier "${pathMatch[0]}" in path (${item.description})`,
          {
            ruleId: item.id,
            details: { token: pathMatch[0], inPath: true },
          },
        );
      }
    }
    const text = NodeFS.readFileSync(NodePath.join(graph.rootDir, relPath), "utf8");
    const lines = text.split(/\r?\n/);
    for (const item of compiled) {
      if (matchesAnyGlob(relPath, item.excludePaths)) continue;
      item.regex.lastIndex = 0;
      let match;
      while ((match = item.regex.exec(text)) !== null) {
        if (match[0].length === 0) {
          item.regex.lastIndex += 1;
          continue;
        }
        const line = lineNumberFromOffset(text, match.index);
        const lineText = lines[line - 1] ?? "";
        if (item.ignoreLineRegexes.some((re) => re.test(lineText))) continue;
        add("error", relPath, `Forbidden identifier "${match[0]}" (${item.description})`, {
          ruleId: item.id,
          line,
          details: { token: match[0] },
        });
        if (!item.regex.global) break;
      }
    }
  }
  return findings;
};

export const evaluateAllRules = (graph, policy, options = {}) => {
  const checkStaleRatchets = options.checkStaleRatchets ?? true;
  const sizeResult = evaluateSizeBudgets(graph, policy);
  const siblingResult = evaluateSiblingBudgets(graph, policy);
  const functionResult = evaluateFunctionBudgets(graph, policy);
  const findings = [
    ...evaluateCycles(graph, policy),
    ...evaluateDirectoryRanks(graph, policy),
    ...evaluateTestkitIsolation(graph, policy),
    ...evaluatePackageManifests(graph, policy),
    ...evaluateDisallowedImports(graph, policy),
    ...evaluatePrivateBarrels(graph, policy),
    ...evaluateBannedDirectoriesAndRetiredPaths(graph, policy),
    ...sizeResult.findings,
    ...siblingResult.findings,
    ...functionResult.findings,
    ...evaluateRootFileAllowlists(graph, policy),
    ...evaluateForbiddenIds(graph, policy),
    ...evaluateRatchetOwners(policy),
  ];
  const errors = findings.filter((f) => f.severity === "error");
  const staleRatchets = findings.filter((f) => f.severity === "stale-ratchet");
  const warnings = findings.filter((f) => f.severity === "warning");

  return {
    ok: errors.length === 0 && (!checkStaleRatchets || staleRatchets.length === 0),
    checkStaleRatchets,
    findings,
    infoNotes: [],
    counts: {
      errors: errors.length,
      staleRatchets: staleRatchets.length,
      warnings: warnings.length,
      totalFilesAnalyzed: graph.files.size,
      totalWorkspaces: graph.workspaces.length,
    },
    metrics: {
      sizeBudgets: sizeResult.metrics,
      siblingBudgets: siblingResult.metrics,
      functionBudgets: functionResult.metrics,
    },
  };
};

export const parseCliArgs = (argv, defaultPolicyPath, defaultRootDir) => {
  const options = {
    policyPath: defaultPolicyPath,
    rootDir: defaultRootDir,
    baseRef: null,
    basePolicyPath: null,
    checkMergeBase: true,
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
    else if (arg === "--check-merge-base") options.checkMergeBase = true;
    else if (arg === "--no-check-merge-base") options.checkMergeBase = false;
    else if (arg === "--policy") {
      const value = argv[++i];
      if (!value) throw new Error("--policy requires a file path");
      options.policyPath = NodePath.resolve(value);
    } else if (arg === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root requires a directory path");
      options.rootDir = NodePath.resolve(value);
    } else if (arg === "--base-ref") {
      const value = argv[++i];
      if (!value) throw new Error("--base-ref requires a git ref");
      options.baseRef = value;
    } else if (arg === "--base-policy") {
      const value = argv[++i];
      if (!value) throw new Error("--base-policy requires a file path");
      options.basePolicyPath = NodePath.resolve(value);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
};

const runGit = (rootDir, args) =>
  NodeChildProcess.spawnSync("git", args, { cwd: rootDir, encoding: "utf8" });

const parseGitRenamesZ = (stdout) => {
  const renames = new Map();
  if (!stdout) return renames;
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i];
    if (!status) continue;
    if (status.startsWith("R")) {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      if (oldPath && newPath) renames.set(toPosix(oldPath), toPosix(newPath));
      i += 2;
    } else if (status.startsWith("C")) {
      i += 2;
    } else {
      i += 1;
    }
  }
  return renames;
};

const resolveCommitSha = (rootDir, ref) => {
  const verify = runGit(rootDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return verify.status === 0 ? verify.stdout.trim() || null : null;
};

const resolveMergeBaseSha = (rootDir, explicitBaseRef, env = NodeProcess.env) => {
  if (explicitBaseRef) {
    if (!resolveCommitSha(rootDir, explicitBaseRef)) {
      return {
        error: `Unable to resolve git commit for --base-ref "${explicitBaseRef}"`,
      };
    }
    const mb = runGit(rootDir, ["merge-base", "HEAD", explicitBaseRef]);
    if (mb.status !== 0 || !mb.stdout.trim()) {
      return {
        error: `Unable to resolve git merge-base for --base-ref "${explicitBaseRef}"`,
      };
    }
    return { sha: mb.stdout.trim(), ref: explicitBaseRef };
  }
  const candidates = [];
  if (env.GITHUB_EVENT_NAME === "pull_request" && resolveCommitSha(rootDir, "HEAD^2")) {
    candidates.push("HEAD^1");
  }
  if (env.GITHUB_BASE_REF) candidates.push(`origin/${env.GITHUB_BASE_REF}`);
  candidates.push("main", "origin/main");

  for (const ref of new Set(candidates)) {
    if (!resolveCommitSha(rootDir, ref)) continue;
    const mb = runGit(rootDir, ["merge-base", "HEAD", ref]);
    if (mb.status === 0 && mb.stdout.trim()) {
      return { sha: mb.stdout.trim(), ref };
    }
  }
  return { sha: null, ref: null };
};

const resolveBasePolicyExplicit = ({ rootDir, basePolicyPath, baseRef, renamedFiles, env }) => {
  const basePolicy = JSON.parse(NodeFS.readFileSync(basePolicyPath, "utf8"));
  let detectedRenames = renamedFiles;
  if (!detectedRenames && baseRef) {
    const mb = resolveMergeBaseSha(rootDir, baseRef, env);
    if (mb.error) return { basePolicy: null, error: mb.error, infoNotes: [] };
    if (mb.sha) {
      const diff = runGit(rootDir, ["diff", "--find-renames", "--name-status", "-z", mb.sha]);
      if (diff.status === 0) detectedRenames = parseGitRenamesZ(diff.stdout);
    }
  }
  return { basePolicy, renamedFiles: detectedRenames, infoNotes: [] };
};

const ratchetError = (file, message) => ({
  findings: [{ rule: "ratchet-expansion", severity: "error", file, message }],
  infoNotes: [],
});

const resolveMergeBaseComparison = ({
  rootDir,
  policyPath,
  policy,
  checkMergeBase,
  baseRef,
  basePolicyPath,
  renamedFiles,
  env = NodeProcess.env,
}) => {
  if (basePolicyPath) {
    const explicit = resolveBasePolicyExplicit({
      rootDir,
      basePolicyPath,
      baseRef,
      renamedFiles,
      env,
    });
    if (explicit.error) return ratchetError(".", explicit.error);
    return {
      findings: evaluateRatchetExpansion({
        basePolicy: explicit.basePolicy,
        candidatePolicy: policy,
        renamedFiles: explicit.renamedFiles,
      }),
      infoNotes: [],
    };
  }
  if (!checkMergeBase) return { findings: [], infoNotes: [] };

  const isCi = env.CI === "true" || Boolean(env.GITHUB_BASE_REF);
  const isPullRequest = env.GITHUB_EVENT_NAME === "pull_request";
  const inRepo = runGit(rootDir, ["rev-parse", "--is-inside-work-tree"]);
  if (inRepo.status !== 0 || inRepo.stdout.trim() !== "true") {
    if (baseRef)
      return ratchetError(".", `Cannot resolve --base-ref "${baseRef}" outside a git worktree`);
    if (isCi) return ratchetError(".", "Cannot resolve merge-base in CI outside a git worktree");
    return { findings: [], infoNotes: [] };
  }

  const relPolicy = toPosix(
    NodePath.relative(NodePath.resolve(rootDir), NodePath.resolve(policyPath)),
  );
  if (!relPolicy || relPolicy.startsWith("../") || NodePath.isAbsolute(relPolicy)) {
    return baseRef || isCi
      ? ratchetError(".", "Policy path must reside inside repository root for merge-base check")
      : { findings: [], infoNotes: [] };
  }

  const resolved = resolveMergeBaseSha(rootDir, baseRef, env);
  if (resolved.error) return ratchetError(relPolicy, resolved.error);
  if (!resolved.sha) {
    if (baseRef || isCi) {
      return ratchetError(
        relPolicy,
        `Unable to resolve a base commit for ratchet-expansion check (CI=${String(env.CI ?? "")}, GITHUB_BASE_REF=${String(env.GITHUB_BASE_REF ?? "")})`,
      );
    }
    return {
      findings: [],
      infoNotes: [
        "[structure-check] no base ref (main / origin/main) found; skipping ratchet-expansion diff",
      ],
    };
  }

  const headSha = resolveCommitSha(rootDir, "HEAD");
  if (!headSha)
    return ratchetError(relPolicy, "Unable to resolve HEAD commit for merge-base check");
  if ((Boolean(baseRef) || isCi || isPullRequest) && resolved.sha === headSha) {
    const scope = isPullRequest
      ? "on pull_request"
      : baseRef
        ? `for --base-ref "${baseRef}"`
        : "in CI";
    return ratchetError(
      relPolicy,
      `Resolved base commit (${resolved.ref ?? resolved.sha}) equals HEAD ${scope}`,
    );
  }

  const ancestorCheck = runGit(rootDir, ["merge-base", "--is-ancestor", resolved.sha, "HEAD"]);
  if (ancestorCheck.status !== 0) {
    return ratchetError(
      relPolicy,
      `Resolved base commit ${resolved.sha.slice(0, 7)} is not a valid ancestor of HEAD`,
    );
  }

  const treeCheck = runGit(rootDir, [
    "ls-tree",
    "-r",
    "--name-only",
    resolved.sha,
    "--",
    relPolicy,
  ]);
  if (treeCheck.status !== 0) {
    return ratchetError(
      relPolicy,
      `Failed to inspect ${relPolicy} at base commit ${resolved.sha.slice(0, 7)}`,
    );
  }
  if (!treeCheck.stdout.trim()) {
    return {
      findings: [],
      infoNotes: [
        `[structure-check] merge-base ${resolved.sha.slice(0, 7)} has no prior ${NodePath.posix.basename(relPolicy)}; skipping ratchet-expansion diff (initial baseline)`,
      ],
    };
  }

  const show = runGit(rootDir, ["show", `${resolved.sha}:${relPolicy}`]);
  if (show.status !== 0) {
    return ratchetError(
      relPolicy,
      `Unable to read ${relPolicy} at base commit ${resolved.sha.slice(0, 7)}`,
    );
  }

  let basePolicy;
  try {
    basePolicy = JSON.parse(show.stdout);
  } catch (error) {
    return ratchetError(
      relPolicy,
      `Invalid JSON in ${relPolicy} at base commit ${resolved.sha.slice(0, 7)}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let detectedRenames = renamedFiles;
  if (!detectedRenames) {
    const diff = runGit(rootDir, ["diff", "--find-renames", "--name-status", "-z", resolved.sha]);
    detectedRenames = diff.status === 0 ? parseGitRenamesZ(diff.stdout) : new Map();
  }
  return {
    findings: evaluateRatchetExpansion({
      basePolicy,
      candidatePolicy: policy,
      renamedFiles: detectedRenames,
    }),
    infoNotes: [],
  };
};

export const runStructureCheck = ({
  rootDir,
  policyPath,
  checkStaleRatchets = true,
  checkMergeBase = true,
  baseRef = null,
  basePolicyPath = null,
  renamedFiles = null,
  env = NodeProcess.env,
}) => {
  const policy = JSON.parse(NodeFS.readFileSync(policyPath, "utf8"));
  const graph = collectRepositoryGraph(rootDir, policy.scan);
  const report = evaluateAllRules(graph, policy, { checkStaleRatchets });
  const mergeBase = resolveMergeBaseComparison({
    rootDir,
    policyPath,
    policy,
    checkMergeBase,
    baseRef,
    basePolicyPath,
    renamedFiles,
    env,
  });
  if (mergeBase.findings.length === 0 && mergeBase.infoNotes.length === 0) return report;

  const findings = [...report.findings, ...mergeBase.findings];
  const errors = findings.filter((f) => f.severity === "error");
  const staleRatchets = findings.filter((f) => f.severity === "stale-ratchet");
  const warnings = findings.filter((f) => f.severity === "warning");
  return {
    ...report,
    ok: errors.length === 0 && (!report.checkStaleRatchets || staleRatchets.length === 0),
    findings,
    infoNotes: [...report.infoNotes, ...mergeBase.infoNotes],
    counts: {
      ...report.counts,
      errors: errors.length,
      staleRatchets: staleRatchets.length,
      warnings: warnings.length,
    },
  };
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
  for (const note of report.infoNotes ?? []) lines.push(note);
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
