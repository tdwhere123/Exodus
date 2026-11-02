import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  AGENTS_FILENAME_PRIORITY,
  CODING_SECTION_ORDER,
  loadProjectAgentsFiles,
  loadPromptTemplates,
} from "./context-priority.js";

async function tree() {
  const base = await mkdtemp(join(tmpdir(), "ctx-prio-"));
  const root = join(base, "proj");
  const nested = join(root, "pkg");
  await mkdir(nested, { recursive: true });
  await writeFile(join(root, "AGENTS.md"), "root agents\n");
  await writeFile(join(nested, "AGENTS.override.md"), "nested override\n");
  await writeFile(join(nested, "AGENTS.md"), "nested agents ignored\n");
  await mkdir(join(root, "prompts"), { recursive: true });
  await writeFile(
    join(root, "prompts", "review.md"),
    "---\ndescription: Review focus\n---\nBody here\n",
  );
  const rootReal = await realpath(root);
  return { base, root: rootReal, nested: await realpath(nested) };
}

test("AGENTS filename priority prefers override over AGENTS.md", async () => {
  assert.deepEqual([...AGENTS_FILENAME_PRIORITY], [
    "AGENTS.override.md",
    "AGENTS.md",
    "AGENTS.MD",
  ]);
  const { root, nested } = await tree();
  const files = loadProjectAgentsFiles({
    workspaceRoot: root,
    cwd: nested,
    allowedRoots: [root],
  });
  assert.equal(files.length, 2);
  assert.match(files[0]!.content, /root agents/);
  assert.match(files[1]!.content, /nested override/);
  assert.doesNotMatch(files[1]!.content, /ignored/);
});

test("rejects agents path outside allowedRoots", async () => {
  const { root, base } = await tree();
  const outside = join(base, "out");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "AGENTS.md"), "evil\n");
  assert.throws(() =>
    loadProjectAgentsFiles({
      workspaceRoot: outside,
      cwd: outside,
      allowedRoots: [root],
    }),
  );
});

test("prompt templates load only from allowed prompt roots", async () => {
  const { root } = await tree();
  const templates = loadPromptTemplates({
    promptRoots: [join(root, "prompts")],
    allowedRoots: [root],
  });
  assert.equal(templates.length, 1);
  assert.equal(templates[0]?.name, "review");
  assert.equal(templates[0]?.description, "Review focus");
});

test("section order is identity → agents → skills → prompts", () => {
  assert.deepEqual([...CODING_SECTION_ORDER], [
    "exodus_identity",
    "project_agents",
    "skill_ads",
    "prompt_templates",
  ]);
});
