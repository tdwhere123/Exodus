/**
 * Tool admission / Policy types.
 * Semantic authority for whether a tool may be listed or invoked lives here —
 * not in Pi registration filters, Skill wrappers, or MCP adapters.
 */

import type { ErrorCode } from "@exodus/contracts";

/** Coarse risk classes for admission (not a full budget engine). */
export const TOOL_RISK_CLASSES = Object.freeze([
  "read",
  "write",
  "network",
  "credential",
  "irreversible",
] as const);
export type ToolRiskClass = (typeof TOOL_RISK_CLASSES)[number];

export const PRINCIPAL_KINDS = Object.freeze(["agent", "worker", "system"] as const);
export type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

export const TOOL_SOURCES = Object.freeze([
  "builtin",
  "skill",
  "mcp",
  "nested",
  "hidden",
  "worker",
] as const);
export type ToolSource = (typeof TOOL_SOURCES)[number];

/** Stable tool catalog entry — metadata required for admission. */
export type ToolMetadata = {
  readonly name: string;
  readonly version: string;
  /** Fingerprint of the parameter/result schema; change invalidates prior admission. */
  readonly schemaHash: string;
  readonly riskClass: ToolRiskClass;
  readonly requiredCapabilities: readonly string[];
  readonly safeToReplay: boolean;
  readonly outputLimitBytes?: number;
  readonly source: ToolSource;
};

/**
 * One layer in the effective-permission intersection:
 * global ∩ workspace ∩ agent ∩ workItem ∩ worker-narrow.
 * Tools not listed are not granted. New installs never auto-grant.
 */
export type PolicyLayer = {
  /** Explicit tool allowlist for this layer. Empty = grant nothing at this layer. */
  readonly allowedTools: ReadonlySet<string>;
  /** User/system explicit rejects — win over any allow. */
  readonly deniedTools?: ReadonlySet<string>;
  /** If set, tool riskClass must be in this set. */
  readonly allowedRiskClasses?: ReadonlySet<ToolRiskClass>;
  /** Capabilities this layer confers toward tool requiredCapabilities. */
  readonly capabilities?: ReadonlySet<string>;
};

export type CallerBinding = {
  readonly principalKind: PrincipalKind;
  readonly agentId?: string;
  readonly workerId?: string;
  readonly workItemId?: string;
  readonly attemptId?: string;
  /**
   * Policy revision observed when the Attempt started (audit / resume).
   * Live authorization always re-reads current policy; this is not a grant.
   */
  readonly attemptPolicyRevision?: number;
};

export const AUTHORIZATION_STATUSES = Object.freeze([
  "allowed",
  "denied",
  "not_admitted",
  "unknown_tool",
  "unbound_caller",
  "revoked",
  "schema_mismatch",
  "risk_rejected",
  "capability_missing",
] as const);
export type AuthorizationStatus = (typeof AUTHORIZATION_STATUSES)[number];

export type AuthorizationDecision =
  | {
      readonly status: "allowed";
      readonly toolName: string;
      readonly policyRevision: number;
      readonly riskClass: ToolRiskClass;
      readonly effectiveCapabilities: readonly string[];
    }
  | {
      readonly status: Exclude<AuthorizationStatus, "allowed">;
      readonly toolName: string;
      readonly policyRevision: number;
      readonly code: ErrorCode;
      readonly detail: string;
    };

export type AuditRecord = {
  readonly at: string;
  readonly decision: AuthorizationDecision;
  readonly caller: CallerBinding;
  readonly channel: string;
};

export type PolicyMaterials = {
  readonly revision: number;
  readonly revoked: boolean;
  readonly global: PolicyLayer;
  readonly workspace: PolicyLayer;
  readonly agent: PolicyLayer;
  readonly workItem: PolicyLayer;
  /** Present when caller is a worker; further narrows. */
  readonly worker?: PolicyLayer;
  /**
   * Admitted (name → schemaHash) pairs. Schema change without re-admission → schema_mismatch.
   * Presence here does not bypass layer intersection; it only validates metadata continuity.
   */
  readonly admittedSchemaByTool: ReadonlyMap<string, string>;
};
