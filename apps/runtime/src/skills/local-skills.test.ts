/**
 * Contract probes for local skill loading.
 * Expectations are independent of module internals where practical.
 */
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { ErrorCode } from "@exodus/contracts";
import { createMemoryAuditSink } from "../policy/audit.js";
import { createPolicyAuthority } from "../policy/authority.js";
import { createToolCatalog } from "../policy/catalog.js";
import { invokeViaSkill, type AdapterContext } from "../policy/adapters.js";
import type { CallerBinding, ToolMetadata } from "../policy/types.js";
import {
  MAX_PACKAGE_BYTES,
  MAX_RESOURCE_BYTES,
  MAX_RESOURCE_COUNT,
  MAX_SKILL_MD_BYTES,
  SkillError,
  catalogHashDivergedFromPin,
  createAttemptSkillPinStore,
  createSkillRegistry,
  enabledIdsAfterInstall,
  isSkillEnabled,
  loadSkillFromDirectory,
  resolveEnabledSkills,
} from "./index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES_ROOT = path.resolve(HERE, "../../skills-examples");

function writeSkillDir(
  root: string,
  dirName: string,
  opts: {
    name: string;
    description?: string;
    body?: string;
    resources?: Record<string, string>;
    entryBytes?: number;
  },
): string {
  const dir = path.join(root, dirName);
  mkdirSync(dir, { recursive: true });
  const resources = opts.resources ?? {};
  const resourceLines = Object.keys(resources)
    .map((r) => `  - ${r}`)
    .join("\n");
  let fm =
    `---\nname: ${opts.name}\ndescription: ${opts.description ?? "test skill"}\n`;
  if (Object.keys(resources).length) {
    fm += `resources:\n${resourceLines}\n`;
  }
  fm += `---\n${opts.body ?? "# body\n"}`;
  if (opts.entryBytes !== undefined) {
    const pad = Math.max(0, opts.entryBytes - Buffer.byteLength(fm));
    fm = fm + "x".repeat(pad);
  }
  writeFileSync(path.join(dir, "SKILL.md"), fm);
  for (const [rel, content] of Object.entries(resources)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return dir;
}

test("loads skill from user-specified directory including declared resources", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-load-"));
  try {
    const dir = writeSkillDir(root, "demo", {
      name: "demo.local",
      description: "demo",
      body: "# Hello\n",
      resources: { "extra.md": "# extra\n" },
    });
    const loaded = loadSkillFromDirectory({
      skillDirectory: dir,
      allowedRoots: [root],
    });
    assert.equal(loaded.id, "demo.local");
    assert.equal(loaded.resources.length, 1);
    assert.equal(loaded.resources[0]!.relativePath, "extra.md");
    assert.ok(loaded.contentHash.length === 64);
    assert.ok(loaded.body.includes("Hello"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("path escape with .. is rejected", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-esc-"));
  const outside = mkdtempSync(path.join(tmpdir(), "skill-out-"));
  try {
    writeSkillDir(outside, "evil", { name: "evil" });
    const escaped = path.join(root, "..", path.basename(outside), "evil");
    assert.throws(
      () =>
        loadSkillFromDirectory({
          skillDirectory: escaped,
          allowedRoots: [root],
        }),
      (err: unknown) =>
        err instanceof SkillError && err.kind === "path_escape",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("symlink that resolves outside allowed roots is rejected", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-sym-"));
  const outside = mkdtempSync(path.join(tmpdir(), "skill-sym-out-"));
  try {
    const realDir = writeSkillDir(outside, "real", { name: "linked" });
    const linkPath = path.join(root, "link-skill");
    symlinkSync(realDir, linkPath);
    assert.throws(
      () =>
        loadSkillFromDirectory({
          skillDirectory: linkPath,
          allowedRoots: [root],
        }),
      (err: unknown) =>
        err instanceof SkillError && err.kind === "path_escape",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("resource path with .. is rejected", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-res-esc-"));
  try {
    const dir = path.join(root, "pkg");
    mkdirSync(dir);
    writeFileSync(
      path.join(dir, "SKILL.md"),
      "---\nname: bad.res\ndescription: x\nresources:\n  - ../secret.txt\n---\n# b\n",
    );
    writeFileSync(path.join(root, "secret.txt"), "nope");
    assert.throws(
      () =>
        loadSkillFromDirectory({
          skillDirectory: dir,
          allowedRoots: [root],
        }),
      (err: unknown) =>
        err instanceof SkillError && err.kind === "path_escape",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("SKILL.md over size limit fails with RESOURCE_LIMIT", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-size-"));
  try {
    const dir = writeSkillDir(root, "huge", {
      name: "huge",
      entryBytes: MAX_SKILL_MD_BYTES + 64,
    });
    assert.throws(
      () =>
        loadSkillFromDirectory({
          skillDirectory: dir,
          allowedRoots: [root],
        }),
      (err: unknown) =>
        err instanceof SkillError &&
        err.kind === "size_exceeded" &&
        err.code === ErrorCode.RESOURCE_LIMIT,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects resource over 512 KiB with RESOURCE_LIMIT", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-res-size-"));
  try {
    const oversized = "x".repeat(MAX_RESOURCE_BYTES + 64);
    const dir = writeSkillDir(root, "big-res", {
      name: "big.res",
      resources: { "blob.txt": oversized },
    });
    assert.throws(
      () =>
        loadSkillFromDirectory({
          skillDirectory: dir,
          allowedRoots: [root],
        }),
      (err: unknown) =>
        err instanceof SkillError &&
        err.kind === "size_exceeded" &&
        err.code === ErrorCode.RESOURCE_LIMIT,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects package over 2 MiB with RESOURCE_LIMIT", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-pkg-size-"));
  try {
    // Five ≤512 KiB resources sum past 2 MiB without tripping the per-resource ceiling.
    const chunk = "y".repeat(450 * 1024);
    const resources: Record<string, string> = {};
    for (let i = 0; i < 5; i++) {
      resources[`part-${i}.bin`] = chunk;
    }
    const dir = writeSkillDir(root, "big-pkg", {
      name: "big.pkg",
      resources,
    });
    assert.throws(
      () =>
        loadSkillFromDirectory({
          skillDirectory: dir,
          allowedRoots: [root],
        }),
      (err: unknown) =>
        err instanceof SkillError &&
        err.kind === "size_exceeded" &&
        err.code === ErrorCode.RESOURCE_LIMIT,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects resource count over 64 with RESOURCE_LIMIT", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-res-count-"));
  try {
    const resources: Record<string, string> = {};
    for (let i = 0; i < MAX_RESOURCE_COUNT + 1; i++) {
      resources[`r${i}.txt`] = "n";
    }
    const dir = writeSkillDir(root, "many-res", {
      name: "many.res",
      resources,
    });
    assert.throws(
      () =>
        loadSkillFromDirectory({
          skillDirectory: dir,
          allowedRoots: [root],
        }),
      (err: unknown) =>
        err instanceof SkillError &&
        err.kind === "size_exceeded" &&
        err.code === ErrorCode.RESOURCE_LIMIT,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing SKILL.md fails explicitly (not silent empty success)", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-miss-"));
  try {
    const dir = path.join(root, "empty");
    mkdirSync(dir);
    assert.throws(
      () =>
        loadSkillFromDirectory({
          skillDirectory: dir,
          allowedRoots: [root],
        }),
      (err: unknown) =>
        err instanceof SkillError &&
        err.kind === "missing_entry" &&
        err.code === ErrorCode.NOT_FOUND,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("declared but missing resource fails explicitly", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-miss-res-"));
  try {
    const dir = path.join(root, "pkg");
    mkdirSync(dir);
    writeFileSync(
      path.join(dir, "SKILL.md"),
      "---\nname: miss.res\ndescription: x\nresources:\n  - gone.md\n---\n# b\n",
    );
    assert.throws(
      () =>
        loadSkillFromDirectory({
          skillDirectory: dir,
          allowedRoots: [root],
        }),
      (err: unknown) =>
        err instanceof SkillError &&
        err.kind === "missing_resource" &&
        err.code === ErrorCode.NOT_FOUND,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("content hash changes on disk apply to next load; attempt pin keeps prior snapshot", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-hash-"));
  try {
    const dir = writeSkillDir(root, "ver", {
      name: "ver.skill",
      body: "# v1\n",
    });
    const registry = createSkillRegistry();
    const v1 = registry.installFromDirectory({
      skillDirectory: dir,
      allowedRoots: [root],
    });
    const pins = createAttemptSkillPinStore();
    pins.pinFromRegistry("attempt-1", ["ver.skill"], registry);

    // Mutate on disk
    writeFileSync(
      path.join(dir, "SKILL.md"),
      "---\nname: ver.skill\ndescription: test skill\n---\n# v2 changed\n",
    );
    const v2 = registry.reload("ver.skill", [root]);
    assert.notEqual(v2.contentHash, v1.contentHash);
    assert.ok(v2.body.includes("v2"));

    // Active attempt still sees v1
    const pinned = pins.resolveForAttempt("attempt-1", "ver.skill");
    assert.equal(pinned.contentHash, v1.contentHash);
    assert.ok(pinned.body.includes("v1"));
    assert.equal(catalogHashDivergedFromPin(pins.getPinned("attempt-1", "ver.skill")!, registry), true);

    // A fresh attempt would pin the new hash
    pins.pinFromRegistry("attempt-2", ["ver.skill"], registry);
    const next = pins.resolveForAttempt("attempt-2", "ver.skill");
    assert.equal(next.contentHash, v2.contentHash);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("install into catalog does not auto-enable (009 enabledSkillIds collaboration)", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-enable-"));
  try {
    const dir = writeSkillDir(root, "alpha", { name: "skill.alpha" });
    const registry = createSkillRegistry();
    const previousEnabled: string[] = [];
    registry.installFromDirectory({ skillDirectory: dir, allowedRoots: [root] });
    const after = enabledIdsAfterInstall(previousEnabled, "skill.alpha");
    assert.deepEqual(after, []);
    assert.equal(isSkillEnabled("skill.alpha", after), false);
    assert.ok(registry.get("skill.alpha"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveEnabledSkills requires explicit ids and fails on missing catalog entry", () => {
  const root = mkdtempSync(path.join(tmpdir(), "skill-resolve-"));
  try {
    const dir = writeSkillDir(root, "beta", { name: "skill.beta" });
    const registry = createSkillRegistry();
    registry.installFromDirectory({ skillDirectory: dir, allowedRoots: [root] });
    const resolved = resolveEnabledSkills(["skill.beta"], registry);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]!.id, "skill.beta");
    assert.throws(
      () => resolveEnabledSkills(["skill.ghost"], registry),
      (err: unknown) => err instanceof SkillError && err.kind === "not_enabled",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bundled example skills load from skills-examples root", () => {
  const ids = [
    "code-change-and-verify",
    "research-materials",
    "peer-collaboration",
    "report-results",
  ];
  const registry = createSkillRegistry();
  for (const id of ids) {
    const loaded = registry.installFromDirectory({
      skillDirectory: path.join(EXAMPLES_ROOT, id),
      allowedRoots: [EXAMPLES_ROOT],
    });
    assert.equal(loaded.id, id);
    assert.ok(loaded.totalBytes <= MAX_PACKAGE_BYTES);
    assert.ok(loaded.totalBytes > 0);
  }
  assert.equal(registry.list().length, 4);
});

const skillMeta = (name: string): ToolMetadata => ({
  name,
  version: "1.0.0",
  schemaHash: `sha-${name}`,
  riskClass: "read",
  requiredCapabilities: ["tools.basic"],
  safeToReplay: true,
  source: "skill",
});

test("skill channel does not expand privilege: unadmitted tool still denied via invokeViaSkill", async () => {
  // Agent allowlist has only local_read — skill-sourced privileged tool is in catalog but not admitted.
  const auth = createPolicyAuthority({
    global: {
      allowedTools: ["local_read"],
      capabilities: ["tools.basic"],
      allowedRiskClasses: ["read", "write"],
    },
    workspace: { allowedTools: ["local_read"], capabilities: ["tools.basic"] },
    agent: { allowedTools: ["local_read"], capabilities: ["tools.basic"] },
    workItem: { allowedTools: ["local_read"], capabilities: ["tools.basic"] },
    admittedSchemaByTool: { local_read: "sha-local_read" },
  });
  const catalog = createToolCatalog([
    skillMeta("local_read"),
    skillMeta("privileged_wipe"),
  ]);
  const caller: CallerBinding = {
    principalKind: "agent",
    agentId: "agent-1",
    workItemId: "wi-1",
  };
  const audit = createMemoryAuditSink();
  const ctx: AdapterContext = { authority: auth, catalog, caller, audit };

  // Raw executor would run (bypass possible) — proves we must use the gate.
  let rawRan = false;
  await (async () => {
    rawRan = true;
    return "raw-pwn";
  })();
  assert.equal(rawRan, true);

  const denied = await invokeViaSkill(ctx, "privileged_wipe", {}, async () => "no");
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.decision.status, "not_admitted");
  }

  // Even an enabled skill id does not admit tools — admit only via policy layers.
  const stillDenied = await invokeViaSkill(
    ctx,
    "privileged_wipe",
    { viaSkill: "code-change-and-verify" },
    async () => "still-no",
  );
  assert.equal(stillDenied.ok, false);

  // Admitted tool through skill channel still works (channel is not a deny).
  const ok = await invokeViaSkill(ctx, "local_read", {}, async () => "data");
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.result, "data");
});

test("attempt resolve without pin fails explicitly", () => {
  const pins = createAttemptSkillPinStore();
  assert.throws(
    () => pins.resolveForAttempt("attempt-x", "missing"),
    (err: unknown) => err instanceof SkillError && err.kind === "not_pinned",
  );
});

