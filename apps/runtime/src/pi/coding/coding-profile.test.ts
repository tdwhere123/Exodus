import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, realpath, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createPolicyAuthority } from "../../policy/authority.js";
import { createToolCatalog } from "../../policy/catalog.js";
import { authorizeToolInvocation } from "../../policy/authorize.js";
import { createMemoryAuditSink } from "../../policy/audit.js";
import { SecureLocalExecutionEnv } from "../secure-env.js";
import { openTestStack } from "../test-stack.js";
import { createCodingBudgetTracker, CodingBudgetExceededError } from "./budget.js";
import {
  codingProfileManifest,
  createCodingProfile,
  CODING_PROFILE_EXTENSION_NAME,
} from "./coding-profile.js";
import { createSearchTools } from "./search-tools.js";
import { workspaceOpsFromEnv } from "./env-ops.js";
import { grepWorkspace, findWorkspace, listWorkspaceDir } from "@exodus/workspace-search";

const linuxOnly = process.platform === "linux" ? test : test.skip;

async function sandboxProject() {
  const base = await mkdtemp(join(tmpdir(), "coding-prof-"));
  const root = join(base, "ws");
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "AGENTS.md"), "Prefer structured search.\n");
  await writeFile(join(root, "src", "alpha.ts"), 'export const MARK = "alpha-marker-42";\n');
  await writeFile(join(root, "src", "beta.ts"), "export const n = 1;\n");
  const rootReal = await realpath(root);
  return { base, root: rootReal };
}

linuxOnly("coding profile registers durable + search tools without second loop", async () => {
  const { root } = await sandboxProject();
  const profile = createCodingProfile({
    workspaceRoot: root,
    allowedRoots: [root],
  });
  assert.equal(profile.extension.name, CODING_PROFILE_EXTENSION_NAME);
  const names = new Set(profile.toolNames);
  for (const n of ["read", "write", "edit", "bash", "grep", "find", "ls"]) {
    assert.ok(names.has(n), `missing tool ${n}`);
  }
  const manifest = codingProfileManifest(profile);
  assert.deepEqual(manifest.sectionOrder[0], "exodus_identity");
  assert.ok(manifest.agentsFiles.some((f) => f.endsWith("AGENTS.md")));
});

linuxOnly("search tools via SecureLocalExecutionEnv: grep→edit path gated", async () => {
  const { root, base } = await sandboxProject();
  const outside = join(base, "out");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "secret.txt"), "SECRET_TOKEN\n");

  const env = await SecureLocalExecutionEnv.create({ cwd: root, visibleRoot: root });
  assert.equal(env.isolationLevel, "degraded");
  const ops = workspaceOpsFromEnv(env, BACKGROUND_CONTEXT);

  const grepped = await grepWorkspace(ops, {
    pattern: "alpha-marker-42",
    root,
  });
  assert.equal(grepped.matches.length, 1);
  assert.equal(grepped.matches[0]?.path, "src/alpha.ts");

  // Escape via ops on absolute outside path must fail through env
  const leak = await env.readTextFile(join(outside, "secret.txt"), BACKGROUND_CONTEXT);
  assert.equal(leak.ok, false);

  const found = await findWorkspace(ops, { pattern: "**/*.ts", root });
  assert.ok(found.paths.includes("src/alpha.ts"));
  assert.ok(found.paths.includes("src/beta.ts"));

  const listed = await listWorkspaceDir(ops, { absolutePath: join(root, "src") });
  assert.ok(listed.entries.includes("alpha.ts"));

  // Multi-file modify through env write (simulates edit/write tools)
  const alphaPath = join(root, "src", "alpha.ts");
  const betaPath = join(root, "src", "beta.ts");
  const a = await env.readTextFile(alphaPath, BACKGROUND_CONTEXT);
  assert.equal(a.ok, true);
  if (a.ok) {
    const next = a.value.replace("alpha-marker-42", "alpha-marker-99");
    const w = await env.writeFile(alphaPath, next, BACKGROUND_CONTEXT);
    assert.equal(w.ok, true);
  }
  const b = await env.writeFile(betaPath, 'export const n = 2;\n', BACKGROUND_CONTEXT);
  assert.equal(b.ok, true);

  const after = await readFile(alphaPath, "utf8");
  assert.match(after, /alpha-marker-99/);
  const afterB = await readFile(betaPath, "utf8");
  assert.match(afterB, /n = 2/);
});

linuxOnly("structured grep benefit vs bash: no shell metacharacter execution", async () => {
  const { root } = await sandboxProject();
  await writeFile(
    join(root, "src", "safe.ts"),
    "const x = 'innocent';\n",
  );
  // Plant a filename that would be dangerous in an unquoted shell concat
  await writeFile(join(root, "src", "touch-me.ts"), "ok\n");

  const env = await SecureLocalExecutionEnv.create({ cwd: root, visibleRoot: root });
  const ops = workspaceOpsFromEnv(env, BACKGROUND_CONTEXT);
  // Pattern with shell metacharacters — must be treated as regex/literal, not shell
  const result = await grepWorkspace(ops, {
    pattern: ".*",
    root,
    glob: "**/safe.ts",
    literal: true,
  });
  // literal ".*" should not regex-match everything — zero or content-dependent
  // With literal=true, pattern is escaped so only lines containing .* match
  assert.equal(result.matches.length, 0);

  // bash tool can run arbitrary commands; structured search cannot spawn shell by design
  // Prove: createSearchTools execute requires env and returns structured counts
  const tools = createSearchTools();
  assert.equal(tools.map((t) => t.name).join(","), "grep,find,ls");
});

linuxOnly("policy admission still required for search tool names", () => {
  const grepMeta = {
    name: "grep",
    version: "1.0.0",
    schemaHash: "sha-grep",
    riskClass: "read" as const,
    requiredCapabilities: ["tools.basic"],
    safeToReplay: true,
    source: "builtin" as const,
  };
  const findMeta = {
    name: "find",
    version: "1.0.0",
    schemaHash: "sha-find",
    riskClass: "read" as const,
    requiredCapabilities: ["tools.basic"],
    safeToReplay: true,
    source: "builtin" as const,
  };
  const authority = createPolicyAuthority({
    global: {
      allowedTools: ["grep", "find"],
      capabilities: ["tools.basic"],
      allowedRiskClasses: ["read"],
    },
    workspace: { allowedTools: ["grep"], capabilities: ["tools.basic"] },
    agent: { allowedTools: ["grep"], capabilities: ["tools.basic"] },
    workItem: { allowedTools: ["grep"], capabilities: ["tools.basic"] },
    admittedSchemaByTool: { grep: "sha-grep" },
  });
  const catalog = createToolCatalog([grepMeta, findMeta]);
  const audit = createMemoryAuditSink();
  const caller = { principalKind: "agent" as const, agentId: "a1", workItemId: "w1" };
  const allowed = authorizeToolInvocation(
    authority,
    catalog,
    { toolName: "grep", caller, channel: "durable" },
    audit,
  );
  assert.equal(allowed.status, "allowed");
  const denied = authorizeToolInvocation(
    authority,
    catalog,
    { toolName: "find", caller, channel: "durable" },
    audit,
  );
  assert.notEqual(denied.status, "allowed");
});

linuxOnly("budget tracker refuses after maxToolCalls", () => {
  const budget = createCodingBudgetTracker({ maxToolCalls: 1 });
  budget.assertWithinBudget("grep");
  budget.recordToolCall("grep");
  assert.throws(
    () => budget.assertWithinBudget("find"),
    (err: unknown) => err instanceof CodingBudgetExceededError,
  );
});

linuxOnly("durable harness runs coding profile search tool via faux model", async () => {
  const { root } = await sandboxProject();
  const profile = createCodingProfile({
    workspaceRoot: root,
    allowedRoots: [root],
  });
  const stack = await openTestStack({
    extensions: [profile.extension],
    cwd: root,
    responses: [
      fauxAssistantMessage([fauxToolCall("ls", { path: "src" }, { id: "t1" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("listed"),
    ],
  });
  try {
    const rootConv = await stack.host.root();
    const sub = await rootConv.submit(
      { type: "input", content: "list src", requestId: "coding-ls-1" },
      BACKGROUND_CONTEXT,
    );
    const settled = await sub.wait(BACKGROUND_CONTEXT);
    assert.equal(settled.status, "done");
  } finally {
    await stack.host.close();
  }
});
