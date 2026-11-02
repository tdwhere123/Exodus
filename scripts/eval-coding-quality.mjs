#!/usr/bin/env node
/**
 * Offline coding-quality contract for CodingProfile.
 * Default: no live model calls (live-unverified).
 *
 * Usage:
 *   node scripts/eval-coding-quality.mjs
 *   node scripts/eval-coding-quality.mjs --json
 *
 * Does not mount pi-coding-agent AgentSession / rpc.
 */
import { mkdir, writeFile, readFile, mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const FIXTURE = path.join(HERE, "fixtures", "coding-eval");
const asJson = process.argv.includes("--json");

const require = createRequire(path.join(REPO, "package.json"));

async function loadWorkspaceSearch() {
  // Prefer built dist; fall back to tsx register for source.
  const dist = path.join(REPO, "packages/workspace-search/dist/index.js");
  try {
    return await import(pathToFileURL(dist).href);
  } catch {
    await import("tsx/esm");
    return import(pathToFileURL(path.join(REPO, "packages/workspace-search/src/index.ts")).href);
  }
}

function nowIso() {
  return new Date().toISOString();
}

async function main() {
  const started = Date.now();
  const ws = await loadWorkspaceSearch();
  const work = await mkdtemp(path.join(tmpdir(), "coding-eval-"));
  await cp(FIXTURE, work, { recursive: true });

  const ops = ws.createNodeFsOps();
  const steps = [];

  // 1) Search
  const grepped = await ws.grepWorkspace(ops, {
    pattern: "alpha-marker-42",
    root: work,
  });
  steps.push({
    step: "search",
    ok: grepped.matches.length === 1 && grepped.matches[0]?.path === "src/alpha.ts",
    detail: { matchCount: grepped.matches.length, path: grepped.matches[0]?.path ?? null },
  });

  // 2) Multi-file modify (offline; not through AgentSession)
  const alpha = path.join(work, "src/alpha.ts");
  const beta = path.join(work, "src/beta.ts");
  const alphaText = await readFile(alpha, "utf8");
  await writeFile(alpha, alphaText.replace("alpha-marker-42", "alpha-marker-99"));
  await writeFile(beta, 'import { greet } from "./alpha.js";\nexport function run(): string {\n  return greet("eval");\n}\n');
  const alphaAfter = await readFile(alpha, "utf8");
  const betaAfter = await readFile(beta, "utf8");
  steps.push({
    step: "multi_file_modify",
    ok: alphaAfter.includes("alpha-marker-99") && betaAfter.includes('greet("eval")'),
    detail: { alphaHas99: alphaAfter.includes("alpha-marker-99") },
  });

  // 3) Run a lightweight verification (node syntax check)
  const { spawnSync } = await import("node:child_process");
  const check = spawnSync(process.execPath, ["--check", alpha], { encoding: "utf8" });
  steps.push({
    step: "run_verify",
    ok: check.status === 0,
    detail: { status: check.status, stderr: (check.stderr || "").slice(0, 200) },
  });

  // 4) Benefit vs bash: literal metacharacters do not become shell
  const lit = await ws.grepWorkspace(ops, {
    pattern: ".*",
    root: work,
    glob: "**/alpha.ts",
    literal: true,
  });
  steps.push({
    step: "structured_vs_shell_literal",
    ok: lit.matches.length === 0,
    detail: {
      note: "literal '.*' must not regex-match; proves non-shell pattern handling",
      matchCount: lit.matches.length,
    },
  });

  const findRes = await ws.findWorkspace(ops, { pattern: "**/*.ts", root: work });
  const lsRes = await ws.listWorkspaceDir(ops, { absolutePath: path.join(work, "src") });
  steps.push({
    step: "find_ls",
    ok: findRes.paths.includes("src/alpha.ts") && lsRes.entries.includes("alpha.ts"),
    detail: { find: findRes.paths, ls: lsRes.entries },
  });

  const agentsPath = path.join(work, "AGENTS.md");
  const agents = await readFile(agentsPath, "utf8");
  steps.push({
    step: "agents_present",
    ok: agents.includes("structured search"),
    detail: { bytes: agents.length },
  });

  await rm(work, { recursive: true, force: true });

  const failed = steps.filter((s) => !s.ok);
  const report = {
    schema: "exodus.coding-quality-eval.v1",
    mode: "offline-contract",
    liveComparison: "live-unverified",
    liveComparisonReason:
      "No user-authorized model budget for this run; do not invent pass-rate/token/latency vs Pi Coding Agent.",
    baselineNote: "Compares structured search contracts + fixture edit/verify only.",
    fixture: "scripts/fixtures/coding-eval",
    startedAt: nowIso(),
    durationMs: Date.now() - started,
    steps,
    passed: failed.length === 0,
    failedSteps: failed.map((s) => s.step),
    comparisonStub: {
      peer: "@earendil-works/pi-coding-agent@1.4.0",
      metrics: {
        passRate: null,
        token: null,
        durationMs: null,
        failureReasons: ["live-unverified"],
      },
    },
  };

  if (asJson) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    console.log(`coding-quality-eval mode=${report.mode} passed=${report.passed}`);
    for (const s of steps) {
      console.log(`  [${s.ok ? "OK" : "FAIL"}] ${s.step} ${JSON.stringify(s.detail)}`);
    }
    console.log(`liveComparison=${report.liveComparison}`);
  }

  // Optional evidence dump when EVAL_OUT is set (relative path encouraged)
  if (process.env.EVAL_OUT) {
    const out = path.resolve(process.env.EVAL_OUT);
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  }

  process.exitCode = report.passed ? 0 : 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
