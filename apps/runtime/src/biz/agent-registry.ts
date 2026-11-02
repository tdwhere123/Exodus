import type { DatabaseSync } from "node:sqlite";
import { ErrorCode } from "@exodus/contracts";
import {
  AGENT_STATUSES,
  AgentRegistryError,
  type AgentConfigRevisionRow,
  type AgentRecord,
  type AgentRow,
  type AgentStatus,
} from "./types.js";

/** Stable id for the seeded default entry agent (identity, not "main" privilege). */
export const DEFAULT_AGENT_ID = "agent.default";

/** Prefixed coordinating instructions — no cross-agent read/cancel/privilege. */
export const DEFAULT_AGENT_INSTRUCTIONS =
  "You are the default Exodus entry agent. Coordinate work within your own " +
  "assignment only. You have no cross-agent read, cancel, or privilege rights. " +
  "Follow the active tool policy and enabled skills for this agent.";

export const DEFAULT_MODEL_REF = "anthropic/claude-sonnet-4";
export const DEFAULT_THINKING_PROFILE = "off";

function nowIso(): string {
  return new Date().toISOString();
}

function parseSkillIds(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

function encodeSkillIds(ids: readonly string[] | undefined): string {
  return JSON.stringify([...(ids ?? [])]);
}

function toRecord(agent: AgentRow, rev: AgentConfigRevisionRow): AgentRecord {
  return {
    agentId: agent.agent_id,
    name: agent.name,
    description: agent.description,
    status: agent.status,
    isDefault: agent.is_default === 1,
    configRevision: agent.current_config_revision,
    modelRef: rev.model_ref,
    thinkingProfile: rev.thinking_profile,
    instructions: rev.instructions,
    enabledSkillIds: parseSkillIds(rev.enabled_skill_ids),
    toolPolicyRef: rev.tool_policy_ref,
    resourceProfileRef: rev.resource_profile_ref,
    defaultWorkspaceId: rev.default_workspace_id,
    createdAt: agent.created_at,
    updatedAt: agent.updated_at,
  };
}

export function getAgentRow(db: DatabaseSync, agentId: string): AgentRow | undefined {
  return db.prepare(`SELECT * FROM agents WHERE agent_id = ?`).get(agentId) as
    | AgentRow
    | undefined;
}

export function getConfigRevision(
  db: DatabaseSync,
  agentId: string,
  revision: number,
): AgentConfigRevisionRow | undefined {
  return db
    .prepare(
      `SELECT * FROM agent_config_revisions WHERE agent_id = ? AND revision = ?`,
    )
    .get(agentId, revision) as AgentConfigRevisionRow | undefined;
}

export function getAgent(db: DatabaseSync, agentId: string): AgentRecord | undefined {
  const row = getAgentRow(db, agentId);
  if (!row) return undefined;
  const rev = getConfigRevision(db, agentId, row.current_config_revision);
  if (!rev) {
    throw new AgentRegistryError(
      ErrorCode.STORAGE_UNAVAILABLE,
      `agent ${agentId} missing config revision ${row.current_config_revision}`,
    );
  }
  return toRecord(row, rev);
}

/**
 * Resolve config at a specific revision (e.g. Attempt freeze). Identity is
 * separate: same agentId can resolve many historical revisions.
 */
export function resolveAgentConfigAtRevision(
  db: DatabaseSync,
  agentId: string,
  revision: number,
): AgentRecord | undefined {
  const row = getAgentRow(db, agentId);
  if (!row) return undefined;
  const rev = getConfigRevision(db, agentId, revision);
  if (!rev) return undefined;
  return {
    ...toRecord(row, rev),
    configRevision: revision,
  };
}

export type ListAgentsOpts = {
  status?: AgentStatus | "all";
};

export function listAgents(db: DatabaseSync, opts?: ListAgentsOpts): AgentRecord[] {
  const status = opts?.status ?? "active";
  const rows =
    status === "all"
      ? (db
          .prepare(`SELECT * FROM agents ORDER BY created_at, agent_id`)
          .all() as AgentRow[])
      : (db
          .prepare(
            `SELECT * FROM agents WHERE status = ? ORDER BY created_at, agent_id`,
          )
          .all(status) as AgentRow[]);
  return rows.map((row) => {
    const rev = getConfigRevision(db, row.agent_id, row.current_config_revision);
    if (!rev) {
      throw new AgentRegistryError(
        ErrorCode.STORAGE_UNAVAILABLE,
        `agent ${row.agent_id} missing config revision ${row.current_config_revision}`,
      );
    }
    return toRecord(row, rev);
  });
}

/** Active agent marked is_default, if any. Archived default does not count. */
export function getDefaultAgent(db: DatabaseSync): AgentRecord | undefined {
  const row = db
    .prepare(
      `SELECT * FROM agents WHERE is_default = 1 AND status = 'active' LIMIT 1`,
    )
    .get() as AgentRow | undefined;
  if (!row) return undefined;
  return getAgent(db, row.agent_id);
}

export type CreateAgentInput = {
  agentId: string;
  name: string;
  description?: string | null;
  modelRef: string;
  thinkingProfile?: string;
  instructions?: string;
  enabledSkillIds?: readonly string[];
  toolPolicyRef?: string | null;
  resourceProfileRef?: string | null;
  defaultWorkspaceId?: string | null;
  /** When true, clears other defaults and marks this agent default. */
  isDefault?: boolean;
};

export function createAgent(db: DatabaseSync, input: CreateAgentInput): AgentRecord {
  if (!input.agentId || !input.agentId.trim()) {
    throw new AgentRegistryError(ErrorCode.VALIDATION, "agentId is required");
  }
  if (!input.name || !input.name.trim()) {
    throw new AgentRegistryError(ErrorCode.VALIDATION, "name is required");
  }
  if (!input.modelRef || !input.modelRef.trim()) {
    throw new AgentRegistryError(ErrorCode.VALIDATION, "modelRef is required");
  }
  if (getAgentRow(db, input.agentId)) {
    throw new AgentRegistryError(
      ErrorCode.IDEMPOTENCY_CONFLICT,
      `agent already exists: ${input.agentId}`,
    );
  }

  const ts = nowIso();
  const revision = 1;
  const thinking = input.thinkingProfile ?? DEFAULT_THINKING_PROFILE;
  const instructions = input.instructions ?? "";
  const skillsJson = encodeSkillIds(input.enabledSkillIds);
  const makeDefault = input.isDefault === true;

  const run = db.prepare("BEGIN IMMEDIATE");
  run.run();
  try {
    if (makeDefault) {
      db.prepare(`UPDATE agents SET is_default = 0 WHERE is_default = 1`).run();
    }
    db.prepare(
      `INSERT INTO agents(
         agent_id, name, description, status, is_default,
         current_config_revision, created_at, updated_at
       ) VALUES(?,?,?,'active',?,?,?,?)`,
    ).run(
      input.agentId,
      input.name,
      input.description ?? null,
      makeDefault ? 1 : 0,
      revision,
      ts,
      ts,
    );
    db.prepare(
      `INSERT INTO agent_config_revisions(
         agent_id, revision, model_ref, thinking_profile, instructions,
         enabled_skill_ids, tool_policy_ref, resource_profile_ref,
         default_workspace_id, created_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      input.agentId,
      revision,
      input.modelRef,
      thinking,
      instructions,
      skillsJson,
      input.toolPolicyRef ?? null,
      input.resourceProfileRef ?? null,
      input.defaultWorkspaceId ?? null,
      ts,
    );
    db.prepare("COMMIT").run();
  } catch (err) {
    try {
      db.prepare("ROLLBACK").run();
    } catch {
      /* ignore */
    }
    throw err;
  }
  return getAgent(db, input.agentId)!;
}

export type UpdateAgentInput = {
  agentId: string;
  /** Optimistic concurrency: must match current_config_revision when set. */
  ifMatchRevision?: number;
  name?: string;
  description?: string | null;
  modelRef?: string;
  thinkingProfile?: string;
  instructions?: string;
  enabledSkillIds?: readonly string[];
  toolPolicyRef?: string | null;
  resourceProfileRef?: string | null;
  defaultWorkspaceId?: string | null;
};

/**
 * Edit = write a new immutable revision and bump current_config_revision.
 * Never mutates historical revision rows. agentId identity is unchanged.
 */
export function updateAgent(db: DatabaseSync, input: UpdateAgentInput): AgentRecord {
  const existing = getAgentRow(db, input.agentId);
  if (!existing) {
    throw new AgentRegistryError(ErrorCode.NOT_FOUND, `agent not found: ${input.agentId}`);
  }
  if (existing.status !== "active") {
    throw new AgentRegistryError(
      ErrorCode.VALIDATION,
      `cannot update archived agent: ${input.agentId}`,
    );
  }
  if (
    input.ifMatchRevision !== undefined &&
    input.ifMatchRevision !== existing.current_config_revision
  ) {
    throw new AgentRegistryError(
      ErrorCode.REVISION_CONFLICT,
      `config revision conflict: expected ${input.ifMatchRevision}, current ${existing.current_config_revision}`,
    );
  }

  const prev = getConfigRevision(db, input.agentId, existing.current_config_revision);
  if (!prev) {
    throw new AgentRegistryError(
      ErrorCode.STORAGE_UNAVAILABLE,
      `missing revision ${existing.current_config_revision} for ${input.agentId}`,
    );
  }

  const ts = nowIso();
  const name = input.name !== undefined ? input.name : existing.name;
  const description =
    input.description !== undefined ? input.description : existing.description;
  const modelRef = input.modelRef !== undefined ? input.modelRef : prev.model_ref;
  const thinkingProfile =
    input.thinkingProfile !== undefined ? input.thinkingProfile : prev.thinking_profile;
  const instructions =
    input.instructions !== undefined ? input.instructions : prev.instructions;
  const skillsJson =
    input.enabledSkillIds !== undefined
      ? encodeSkillIds(input.enabledSkillIds)
      : prev.enabled_skill_ids;
  const toolPolicyRef =
    input.toolPolicyRef !== undefined ? input.toolPolicyRef : prev.tool_policy_ref;
  const resourceProfileRef =
    input.resourceProfileRef !== undefined
      ? input.resourceProfileRef
      : prev.resource_profile_ref;
  const defaultWorkspaceId =
    input.defaultWorkspaceId !== undefined
      ? input.defaultWorkspaceId
      : prev.default_workspace_id;

  if (!name.trim()) {
    throw new AgentRegistryError(ErrorCode.VALIDATION, "name is required");
  }
  if (!modelRef.trim()) {
    throw new AgentRegistryError(ErrorCode.VALIDATION, "modelRef is required");
  }

  db.prepare("BEGIN IMMEDIATE").run();
  try {
    // Re-check revision under lock for optimistic concurrency.
    const locked = getAgentRow(db, input.agentId)!;
    if (
      input.ifMatchRevision !== undefined &&
      locked.current_config_revision !== input.ifMatchRevision
    ) {
      throw new AgentRegistryError(
        ErrorCode.REVISION_CONFLICT,
        `config revision conflict: expected ${input.ifMatchRevision}, current ${locked.current_config_revision}`,
      );
    }
    const writeRev = locked.current_config_revision + 1;
    db.prepare(
      `INSERT INTO agent_config_revisions(
         agent_id, revision, model_ref, thinking_profile, instructions,
         enabled_skill_ids, tool_policy_ref, resource_profile_ref,
         default_workspace_id, created_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      input.agentId,
      writeRev,
      modelRef,
      thinkingProfile,
      instructions,
      skillsJson,
      toolPolicyRef,
      resourceProfileRef,
      defaultWorkspaceId,
      ts,
    );
    db.prepare(
      `UPDATE agents SET name = ?, description = ?, current_config_revision = ?, updated_at = ?
       WHERE agent_id = ?`,
    ).run(name, description, writeRev, ts, input.agentId);
    db.prepare("COMMIT").run();
  } catch (err) {
    try {
      db.prepare("ROLLBACK").run();
    } catch {
      /* ignore */
    }
    throw err;
  }
  return getAgent(db, input.agentId)!;
}

/**
 * Archive an agent. Does not cascade to other agents. If this was the active
 * default entry, other agents remain usable; callers may setDefault later.
 * is_default flag is cleared so getDefaultAgent does not return archived.
 */
export function archiveAgent(db: DatabaseSync, agentId: string): AgentRecord {
  const existing = getAgentRow(db, agentId);
  if (!existing) {
    throw new AgentRegistryError(ErrorCode.NOT_FOUND, `agent not found: ${agentId}`);
  }
  if (existing.status === "archived") {
    return getAgent(db, agentId)!;
  }
  const ts = nowIso();
  db.prepare(
    `UPDATE agents SET status = 'archived', is_default = 0, updated_at = ? WHERE agent_id = ?`,
  ).run(ts, agentId);
  return getAgent(db, agentId)!;
}

export function restoreAgent(db: DatabaseSync, agentId: string): AgentRecord {
  const existing = getAgentRow(db, agentId);
  if (!existing) {
    throw new AgentRegistryError(ErrorCode.NOT_FOUND, `agent not found: ${agentId}`);
  }
  if (existing.status === "active") {
    return getAgent(db, agentId)!;
  }
  const ts = nowIso();
  db.prepare(
    `UPDATE agents SET status = 'active', updated_at = ? WHERE agent_id = ?`,
  ).run(ts, agentId);
  return getAgent(db, agentId)!;
}

/**
 * Mark an active agent as the default entry. Clears is_default on others.
 * Default entry ≠ privileged "main" identity — only an entry pointer.
 */
export function setDefaultAgent(db: DatabaseSync, agentId: string): AgentRecord {
  const existing = getAgentRow(db, agentId);
  if (!existing) {
    throw new AgentRegistryError(ErrorCode.NOT_FOUND, `agent not found: ${agentId}`);
  }
  if (existing.status !== "active") {
    throw new AgentRegistryError(
      ErrorCode.VALIDATION,
      `cannot set archived agent as default: ${agentId}`,
    );
  }
  const ts = nowIso();
  db.prepare("BEGIN IMMEDIATE").run();
  try {
    db.prepare(`UPDATE agents SET is_default = 0 WHERE is_default = 1`).run();
    db.prepare(
      `UPDATE agents SET is_default = 1, updated_at = ? WHERE agent_id = ?`,
    ).run(ts, agentId);
    db.prepare("COMMIT").run();
  } catch (err) {
    try {
      db.prepare("ROLLBACK").run();
    } catch {
      /* ignore */
    }
    throw err;
  }
  return getAgent(db, agentId)!;
}

export type EnsureDefaultOptions = {
  modelRef?: string;
  thinkingProfile?: string;
};

/**
 * Ensure an active default entry agent exists. Idempotent: if an active
 * default already exists, returns it unchanged (does not recreate).
 * Creating the template does not grant tools/skills — enabledSkillIds starts empty.
 */
export function ensureDefaultAgent(
  db: DatabaseSync,
  opts?: EnsureDefaultOptions,
): AgentRecord {
  const current = getDefaultAgent(db);
  if (current) return current;

  const existing = getAgentRow(db, DEFAULT_AGENT_ID);
  if (existing) {
    if (existing.status === "archived") {
      restoreAgent(db, DEFAULT_AGENT_ID);
    }
    return setDefaultAgent(db, DEFAULT_AGENT_ID);
  }

  return createAgent(db, {
    agentId: DEFAULT_AGENT_ID,
    name: "Default Agent",
    description: "Default entry agent (replaceable; no cross-agent privilege).",
    modelRef: opts?.modelRef ?? DEFAULT_MODEL_REF,
    thinkingProfile: opts?.thinkingProfile ?? DEFAULT_THINKING_PROFILE,
    instructions: DEFAULT_AGENT_INSTRUCTIONS,
    enabledSkillIds: [],
    toolPolicyRef: null,
    isDefault: true,
  });
}

/**
 * Effective enabled skill ids for an agent at its current (or given) revision.
 * Only explicit grants stored on the revision — never merges a global catalog.
 */
export function effectiveEnabledSkillIds(
  db: DatabaseSync,
  agentId: string,
  revision?: number,
): string[] {
  const row = getAgentRow(db, agentId);
  if (!row) {
    throw new AgentRegistryError(ErrorCode.NOT_FOUND, `agent not found: ${agentId}`);
  }
  const revNo = revision ?? row.current_config_revision;
  const rev = getConfigRevision(db, agentId, revNo);
  if (!rev) {
    throw new AgentRegistryError(
      ErrorCode.NOT_FOUND,
      `revision ${revNo} not found for ${agentId}`,
    );
  }
  return parseSkillIds(rev.enabled_skill_ids);
}

export function assertAgentStatus(status: string): asserts status is AgentStatus {
  if (!(AGENT_STATUSES as readonly string[]).includes(status)) {
    throw new AgentRegistryError(ErrorCode.VALIDATION, `invalid agent status: ${status}`);
  }
}
