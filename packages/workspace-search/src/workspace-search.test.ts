import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createNodeFsOps } from "./node-ops.js";
import { findWorkspace, formatFindResult } from "./find.js";
import { formatGrepResult, grepWorkspace } from "./grep.js";
import { formatLsResult, listWorkspaceDir } from "./ls.js";
import { matchGlob } from "./glob.js";

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), "ws-search-"));
  await mkdir(join(base, "src"), { recursive: true });
  await mkdir(join(base, "node_modules", "pkg"), { recursive: true });
  await writeFile(join(base, "src", "a.ts"), " const TOKEN = 'find-me';\n");
  await writeFile(join(base, "src", "b.md"), "# title\n");
  await writeFile(join(base, "node_modules", "pkg", "x.js"), "TOKEN hidden\n");
  return realpath(base);
}

test("glob matches basename and nested patterns", () => {
  assert.equal(matchGlob("src/a.ts", "*.ts"), false);
  assert.equal(matchGlob("src/a.ts", "**/*.ts"), true);
  assert.equal(matchGlob("a.ts", "*.ts"), true);
  assert.equal(matchGlob("src/a.ts", "src/*.ts"), true);
});

test("grep finds matches and skips node_modules", async () => {
  const root = await fixture();
  const ops = createNodeFsOps();
  const result = await grepWorkspace(ops, { pattern: "TOKEN", root });
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0]?.path, "src/a.ts");
  assert.match(formatGrepResult(result), /src\/a\.ts:1:/);
});

test("grep respects glob filter and literal pattern", async () => {
  const root = await fixture();
  const ops = createNodeFsOps();
  const none = await grepWorkspace(ops, {
    pattern: "TOKEN",
    root,
    glob: "**/*.md",
  });
  assert.equal(none.matches.length, 0);
  const lit = await grepWorkspace(ops, {
    pattern: "find-me",
    root,
    literal: true,
  });
  assert.equal(lit.matches.length, 1);
});

test("find returns relative paths by glob", async () => {
  const root = await fixture();
  const ops = createNodeFsOps();
  const result = await findWorkspace(ops, { pattern: "**/*.ts", root });
  assert.deepEqual(result.paths, ["src/a.ts"]);
  assert.match(formatFindResult(result), /src\/a\.ts/);
});

test("ls lists directory with trailing slash for dirs", async () => {
  const root = await fixture();
  const ops = createNodeFsOps();
  const result = await listWorkspaceDir(ops, { absolutePath: root });
  assert.ok(result.entries.includes("src/"));
  assert.ok(result.entries.includes("node_modules/"));
  assert.match(formatLsResult(result), /src\//);
});

test("grep limit triggers matchLimitReached", async () => {
  const root = await fixture();
  await writeFile(join(root, "src", "many.ts"), "x\nx\nx\n");
  const ops = createNodeFsOps();
  const result = await grepWorkspace(ops, {
    pattern: "x",
    root,
    glob: "**/many.ts",
    limit: 2,
  });
  assert.equal(result.matches.length, 2);
  assert.equal(result.matchLimitReached, true);
});
