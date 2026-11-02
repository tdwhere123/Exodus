import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openBizStore } from "./open.js";
import {
  BIZ_SCHEMA_VERSION,
  getSchemaVersion,
  migrateBizDb,
  migrateV1ToV2,
  migrateV2ToV3,
  readSchemaSql,
} from "./migrate.js";
import {
  DEFAULT_AGENT_ID,
  AgentRegistryError,
} from "./index.js";
import type { BizStore } from "./store.js";

async function withStore(
  fn: (store: BizStore, dir: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "biz-agent-"));
  const path = join(dir, "biz.sqlite");
  const opened = openBizStore(path);
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  try {
    await fn(opened.store, dir);
  } finally {
    opened.store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("open seeds default entry agent without skill auto-grant", async () => {
  await withStore(async (store) => {
    const def = store.getDefaultAgent();
    assert.ok(def);
    assert.equal(def!.agentId, DEFAULT_AGENT_ID);
    assert.equal(def!.isDefault, true);
    assert.equal(def!.status, "active");
    assert.equal(def!.configRevision, 1);
    assert.deepEqual(def!.enabledSkillIds, []);
    assert.equal(def!.toolPolicyRef, null);
    // Idempotent ensure
    const again = store.ensureDefaultAgent();
    assert.equal(again.agentId, def!.agentId);
    assert.equal(again.configRevision, def!.configRevision);
  });
});

test("schema migrates v1 → v2 and fresh install stamps v2", async () => {
  const dir = await mkdtemp(join(tmpdir(), "biz-agent-mig-"));
  try {
    // Fresh → v2
    const freshPath = join(dir, "fresh.sqlite");
    const fresh = openBizStore(freshPath);
    assert.equal(fresh.ok, true);
    if (!fresh.ok) return;
    assert.equal(fresh.migrate.to, BIZ_SCHEMA_VERSION);
    assert.equal(getSchemaVersion(fresh.store.db), BIZ_SCHEMA_VERSION);
    const tables = fresh.store.db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`)
      .all() as Array<{ name: string }>;
    const names = new Set(tables.map((t) => t.name));
    assert.ok(names.has("agents"));
    assert.ok(names.has("agent_config_revisions"));
    fresh.store.close();

    // Build a v1-shaped DB (no agents tables), then migrate forward.
    const v1Path = join(dir, "v1.sqlite");
    const raw = new DatabaseSync(v1Path);
    // Install only pre-agent schema: strip agent DDL from current schema.sql
    const full = readSchemaSql();
    const v1Sql = full
      .split("-- Persistent agents")[0]
      .trim();
    raw.exec(v1Sql);
    raw
      .prepare(`INSERT INTO meta_schema(singleton, version, applied_at) VALUES (1, 1, ?)`)
      .run(new Date().toISOString());
    assert.equal(getSchemaVersion(raw), 1);
    const mid = migrateBizDb(raw);
    assert.equal(mid.ok, true);
    if (!mid.ok) return;
    assert.equal(mid.from, 1);
    assert.equal(mid.to, BIZ_SCHEMA_VERSION);
    assert.equal(getSchemaVersion(raw), BIZ_SCHEMA_VERSION);
    const agentsTable = raw
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='agents'`)
      .get();
    assert.ok(agentsTable);
    raw.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("model change keeps agentId; revision bumps; old revision readable", async () => {
  await withStore(async (store) => {
    const created = store.createAgent({
      agentId: "agent.research",
      name: "Research",
      modelRef: "anthropic/claude-sonnet-4",
      thinkingProfile: "off",
      instructions: "research only",
      enabledSkillIds: ["skill.read"],
    });
    assert.equal(created.agentId, "agent.research");
    assert.equal(created.configRevision, 1);
    assert.equal(created.modelRef, "anthropic/claude-sonnet-4");

    const updated = store.updateAgent({
      agentId: "agent.research",
      modelRef: "openai/gpt-5",
      thinkingProfile: "high",
      ifMatchRevision: 1,
    });
    // Identity stable — model is not identity
    assert.equal(updated.agentId, "agent.research");
    assert.equal(updated.configRevision, 2);
    assert.equal(updated.modelRef, "openai/gpt-5");
    assert.equal(updated.thinkingProfile, "high");
    // Prior revision immutable and readable
    const old = store.getAgentConfigRevision("agent.research", 1);
    assert.ok(old);
    assert.equal(old!.model_ref, "anthropic/claude-sonnet-4");
    assert.equal(old!.thinking_profile, "off");
    const resolvedOld = store.resolveAgentConfigAtRevision("agent.research", 1);
    assert.equal(resolvedOld!.modelRef, "anthropic/claude-sonnet-4");
    assert.equal(resolvedOld!.agentId, "agent.research");
  });
});

test("archive default entry does not invalidate other agents; can set new default", async () => {
  await withStore(async (store) => {
    const entry = store.getDefaultAgent()!;
    assert.equal(entry.isDefault, true);

    const other = store.createAgent({
      agentId: "agent.worker-a",
      name: "Worker A",
      modelRef: "anthropic/claude-haiku",
      instructions: "worker",
    });
    assert.equal(other.status, "active");

    // Archive the default *entry* (not a privileged "main" identity).
    const archived = store.archiveAgent(entry.agentId);
    assert.equal(archived.status, "archived");
    assert.equal(archived.isDefault, false);
    assert.equal(store.getDefaultAgent(), undefined);

    // Other agents remain fully usable
    const still = store.getAgent("agent.worker-a");
    assert.ok(still);
    assert.equal(still!.status, "active");
    const listed = store.listAgents({ status: "active" });
    assert.ok(listed.some((a) => a.agentId === "agent.worker-a"));
    assert.ok(!listed.some((a) => a.agentId === entry.agentId));

    const edited = store.updateAgent({
      agentId: "agent.worker-a",
      name: "Worker A2",
    });
    assert.equal(edited.name, "Worker A2");
    assert.equal(edited.configRevision, 2);

    // Promote another agent as default entry
    store.setDefaultAgent("agent.worker-a");
    const newDef = store.getDefaultAgent();
    assert.equal(newDef!.agentId, "agent.worker-a");
    assert.equal(newDef!.isDefault, true);

    // Restore archived entry — still not default unless set
    const restored = store.restoreAgent(entry.agentId);
    assert.equal(restored.status, "active");
    assert.equal(restored.isDefault, false);
    assert.equal(store.getDefaultAgent()!.agentId, "agent.worker-a");
  });
});

test("new global skill id does not auto-grant onto existing agent revisions", async () => {
  await withStore(async (store) => {
    store.createAgent({
      agentId: "agent.locked",
      name: "Locked",
      modelRef: "anthropic/claude-sonnet-4",
      enabledSkillIds: ["skill.alpha"],
      toolPolicyRef: "policy.basic",
    });
    const before = store.effectiveEnabledSkillIds("agent.locked");
    assert.deepEqual(before, ["skill.alpha"]);

    // Simulate a newly installed global skill / tool id appearing in a catalog.
    // Registry must NOT merge catalog into existing revisions.
    const globalSkillCatalog = ["skill.alpha", "skill.brand-new-tool"];
    const effective = store.effectiveEnabledSkillIds("agent.locked");
    assert.ok(globalSkillCatalog.includes("skill.brand-new-tool"));
    assert.equal(
      effective.includes("skill.brand-new-tool"),
      false,
      "new catalog skill must not appear in effective enabled set",
    );
    assert.deepEqual(effective, ["skill.alpha"]);

    // Default template also starts with empty grants
    const def = store.getDefaultAgent()!;
    assert.deepEqual(def.enabledSkillIds, []);
    assert.equal(
      def.enabledSkillIds.includes("skill.brand-new-tool"),
      false,
    );

    // Explicit edit is the only way to grant
    const granted = store.updateAgent({
      agentId: "agent.locked",
      enabledSkillIds: ["skill.alpha", "skill.brand-new-tool"],
    });
    assert.deepEqual(granted.enabledSkillIds, [
      "skill.alpha",
      "skill.brand-new-tool",
    ]);
    assert.equal(granted.configRevision, 2);
    // Old revision unchanged
    assert.deepEqual(store.effectiveEnabledSkillIds("agent.locked", 1), [
      "skill.alpha",
    ]);
  });
});

test("attempt freezes config_revision; later model change does not rewrite it", async () => {
  await withStore(async (store) => {
    store.createAgent({
      agentId: "agent.attempt",
      name: "Attempt Agent",
      modelRef: "anthropic/claude-sonnet-4",
      thinkingProfile: "off",
    });
    store.createWorkItem({
      workItemId: "wi-1",
      title: "job",
      goal: {},
      assigneeAgentId: "agent.attempt",
    });
    const frozenRev = String(store.getAgent("agent.attempt")!.configRevision);
    store.createAttempt({
      attemptId: "att-1",
      workItemId: "wi-1",
      agentId: "agent.attempt",
      configRevision: frozenRev,
      status: "running",
    });

    store.updateAgent({
      agentId: "agent.attempt",
      modelRef: "openai/gpt-5",
      thinkingProfile: "high",
    });
    assert.equal(store.getAgent("agent.attempt")!.configRevision, 2);

    const attempt = store.getAttempt("att-1")!;
    assert.equal(attempt.agent_id, "agent.attempt");
    assert.equal(attempt.config_revision, frozenRev);
    const frozen = store.resolveAgentConfigAtRevision(
      "agent.attempt",
      Number(frozenRev),
    );
    assert.equal(frozen!.modelRef, "anthropic/claude-sonnet-4");

    // New attempt uses current revision
    store.createAttempt({
      attemptId: "att-2",
      workItemId: "wi-1",
      agentId: "agent.attempt",
      configRevision: String(store.getAgent("agent.attempt")!.configRevision),
    });
    assert.equal(store.getAttempt("att-2")!.config_revision, "2");
  });
});

test("updateAgent optimistic ifMatchRevision conflict", async () => {
  await withStore(async (store) => {
    store.createAgent({
      agentId: "agent.cas",
      name: "CAS",
      modelRef: "anthropic/claude-sonnet-4",
    });
    store.updateAgent({ agentId: "agent.cas", name: "CAS2", ifMatchRevision: 1 });
    assert.throws(
      () =>
        store.updateAgent({
          agentId: "agent.cas",
          name: "stale",
          ifMatchRevision: 1,
        }),
      (err: unknown) =>
        err instanceof AgentRegistryError && err.code === "REVISION_CONFLICT",
    );
    assert.equal(store.getAgent("agent.cas")!.name, "CAS2");
    assert.equal(store.getAgent("agent.cas")!.configRevision, 2);
  });
});

test("create / edit / restore round-trip", async () => {
  await withStore(async (store) => {
    const a = store.createAgent({
      agentId: "agent.round",
      name: "Round",
      description: "d",
      modelRef: "provider/model-a",
      thinkingProfile: "low",
      instructions: "hi",
      enabledSkillIds: [],
      defaultWorkspaceId: "ws-1",
    });
    assert.equal(a.configRevision, 1);
    const edited = store.updateAgent({
      agentId: "agent.round",
      instructions: "hi2",
      resourceProfileRef: "res.small",
    });
    assert.equal(edited.configRevision, 2);
    assert.equal(edited.instructions, "hi2");
    assert.equal(edited.resourceProfileRef, "res.small");
    store.archiveAgent("agent.round");
    assert.equal(store.getAgent("agent.round")!.status, "archived");
    assert.throws(
      () => store.updateAgent({ agentId: "agent.round", name: "nope" }),
      (err: unknown) => err instanceof AgentRegistryError && err.code === "VALIDATION",
    );
    store.restoreAgent("agent.round");
    assert.equal(store.getAgent("agent.round")!.status, "active");
    const again = store.updateAgent({ agentId: "agent.round", name: "Round2" });
    assert.equal(again.name, "Round2");
    assert.equal(again.configRevision, 3);
  });
});

// Keep migrateV1ToV2 referenced for explicit-path evidence (also used via FORWARD map).
test("migrateV1ToV2 is callable explicitly", () => {
  assert.equal(typeof migrateV1ToV2, "function");
});

test("migrateV2ToV3 is callable explicitly", () => {
  assert.equal(typeof migrateV2ToV3, "function");
});
