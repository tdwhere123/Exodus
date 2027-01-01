// @effect-diagnostics nodeBuiltinImport:off - One-off maintenance tooling validates Vitest reports.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// Reporter test intervals are a scheduling proxy, not entire runner wall-clock.
const MIN_RECORDED_SECONDS = 0.5;
const serverDir = NodeURL.fileURLToPath(new URL("..", import.meta.url));
const weightsPath = NodePath.join(serverDir, "test/testkit/harness/shardWeights.json");

const record = (input: unknown, label: string): Record<string, unknown> => {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new Error(`Invalid ${label}.`);
  return input as Record<string, unknown>;
};
const relativeFile = (root: string, input: unknown): string => {
  if (typeof input !== "string" || !NodePath.isAbsolute(input))
    throw new Error("A test report must name an absolute file path.");
  const relative = NodePath.relative(root, input);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${NodePath.sep}`) ||
    NodePath.isAbsolute(relative)
  )
    throw new Error("Test report file is outside the server root.");
  return relative.replaceAll("\\", "/");
};

export function deriveShardWeights(input: {
  readonly discovered: unknown;
  readonly discoveryRoot: string;
  readonly report: unknown;
  readonly reportRoot: string;
  readonly previous: Readonly<Record<string, unknown>>;
}): Record<string, number> {
  const report = record(input.report, "Vitest JSON report");
  if (
    report.success !== true ||
    report.numFailedTests !== 0 ||
    report.numFailedTestSuites !== 0 ||
    !Array.isArray(report.testResults) ||
    !Array.isArray(input.discovered) ||
    input.discovered.length === 0
  )
    throw new Error("Refusing an unsuccessful or incomplete test report.");
  const expected = new Set<string>();
  for (const row of input.discovered) {
    const name = relativeFile(input.discoveryRoot, record(row, "test discovery entry").file);
    if (expected.has(name)) throw new Error(`Duplicate discovered file: ${name}`);
    expected.add(name);
  }
  const observed = new Set<string>();
  const weights = new Map<string, number>();
  let assertions = 0;
  let passed = 0;
  for (const row of report.testResults) {
    const file = record(row, "test result");
    const name = relativeFile(input.reportRoot, file.name);
    if (!expected.has(name) || observed.has(name))
      throw new Error(`Unexpected or duplicate test result: ${name}`);
    observed.add(name);
    if (
      file.status !== "passed" ||
      !Array.isArray(file.assertionResults) ||
      typeof file.startTime !== "number" ||
      typeof file.endTime !== "number" ||
      !Number.isFinite(file.startTime) ||
      !Number.isFinite(file.endTime) ||
      file.startTime < 0 ||
      file.endTime < file.startTime
    )
      throw new Error(`Invalid or failed test result: ${name}`);
    const states = file.assertionResults.map((row) => record(row, "assertion result").status);
    if (states.some((state) => state !== "passed" && state !== "skipped" && state !== "todo"))
      throw new Error(`Unfinished or failed assertions: ${name}`);
    assertions += states.length;
    passed += states.filter((state) => state === "passed").length;
    if (states.includes("passed")) {
      const seconds = Math.round((file.endTime - file.startTime) / 100) / 10;
      if (seconds >= MIN_RECORDED_SECONDS) weights.set(name, seconds);
    } else {
      // Platform-only skipped files have no current observation.
      const prior = input.previous[name];
      if (typeof prior === "number" && Number.isFinite(prior) && prior >= MIN_RECORDED_SECONDS)
        weights.set(name, prior);
    }
  }
  if (
    observed.size !== expected.size ||
    assertions !== report.numTotalTests ||
    passed !== report.numPassedTests ||
    passed === 0
  )
    throw new Error("Test report does not cover the complete discovered suite.");
  return Object.fromEntries([...weights].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function run() {
  const { values } = NodeUtil.parseArgs({
    options: {
      report: { type: "string" },
      "report-root": { type: "string" },
      "exit-code": { type: "string" },
      "source-sha": { type: "string" },
    },
    allowPositionals: false,
  });
  if (
    values.report === undefined
      ? values["report-root"] !== undefined ||
        values["exit-code"] !== undefined ||
        values["source-sha"] !== undefined
      : values["exit-code"] !== "0" || !/^[0-9a-f]{40}$/.test(values["source-sha"] ?? "")
  )
    throw new Error(
      "Supply --report PATH only with --exit-code 0 and --source-sha from the completed full suite; optional --report-root is that runner's apps/server directory.",
    );
  if (values.report !== undefined) {
    const git = (args: string[]) =>
      NodeChildProcess.execFileSync("git", args, { cwd: serverDir, encoding: "utf8" }).trim();
    if (
      git(["rev-parse", "HEAD"]) !== values["source-sha"] ||
      git(["status", "--porcelain", "--untracked-files=no"]) !== ""
    ) {
      throw new Error(
        "An external full-suite report must name the exact current clean tracked revision.",
      );
    }
  }
  const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-server-test-report-"));
  const vp = NodeURL.fileURLToPath(import.meta.resolve("vite-plus/bin"));
  const runVp = (args: string[]) =>
    NodeChildProcess.execFileSync(process.execPath, [vp, ...args], {
      cwd: serverDir,
      stdio: "inherit",
    });
  try {
    const reportPath =
      values.report === undefined
        ? NodePath.join(temp, "report.json")
        : NodePath.resolve(values.report);
    if (values.report === undefined)
      runVp(["test", "run", "--reporter=json", `--outputFile=${reportPath}`]);
    const discoveryPath = NodePath.join(temp, "discovery.json");
    runVp(["test", "list", "--filesOnly", `--json=${discoveryPath}`]);
    const weights = deriveShardWeights({
      discovered: JSON.parse(NodeFS.readFileSync(discoveryPath, "utf8")),
      discoveryRoot: serverDir,
      report: JSON.parse(NodeFS.readFileSync(reportPath, "utf8")),
      reportRoot:
        values["report-root"] === undefined ? serverDir : NodePath.resolve(values["report-root"]),
      previous: record(JSON.parse(NodeFS.readFileSync(weightsPath, "utf8")), "previous weights"),
    });
    // Only replace the tracked map after successful validation.
    const outputDir = NodeFS.mkdtempSync(
      NodePath.join(NodePath.dirname(weightsPath), ".shard-weights-"),
    );
    try {
      const next = NodePath.join(outputDir, "weights.json");
      NodeFS.writeFileSync(next, `${JSON.stringify(weights, null, 2)}\n`, { flag: "wx" });
      NodeFS.renameSync(next, weightsPath);
    } finally {
      NodeFS.rmSync(outputDir, { recursive: true, force: true });
    }
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) run();
