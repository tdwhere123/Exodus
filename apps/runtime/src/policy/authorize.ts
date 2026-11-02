import { ErrorCode } from "@exodus/contracts";
import {
  intersectAllowedTools,
  intersectCapabilities,
  intersectRiskClasses,
  type PolicyAuthority,
} from "./authority.js";
import type { ToolCatalog } from "./catalog.js";
import type { AuditSink } from "./audit.js";
import type {
  AuthorizationDecision,
  CallerBinding,
  ToolMetadata,
} from "./types.js";

export type AuthorizeToolRequest = {
  readonly toolName: string;
  readonly caller: CallerBinding;
  readonly channel?: string;
};

function deny(
  status: Exclude<AuthorizationDecision["status"], "allowed">,
  toolName: string,
  policyRevision: number,
  code: (typeof ErrorCode)[keyof typeof ErrorCode],
  detail: string,
): AuthorizationDecision {
  return { status, toolName, policyRevision, code, detail };
}

function callerBound(caller: CallerBinding): boolean {
  if (caller.principalKind === "system") return true;
  if (caller.principalKind === "agent") return Boolean(caller.agentId);
  if (caller.principalKind === "worker") {
    return Boolean(caller.workerId && caller.agentId);
  }
  return false;
}

/**
 * Sole semantic authority entry for tool invocation admission.
 * Always reads live materials from the authority (revoke/schema changes apply
 * to every new invoke). Already-running single invokes are not torn mid-flight
 * by this function — callers gate before execute, not during.
 */
export function authorizeToolInvocation(
  authority: PolicyAuthority,
  catalog: ToolCatalog,
  request: AuthorizeToolRequest,
  audit?: AuditSink,
): AuthorizationDecision {
  const materials = authority.snapshot();
  const { toolName, caller } = request;
  const channel = request.channel ?? "direct";

  let decision: AuthorizationDecision;

  if (materials.revoked) {
    decision = deny(
      "revoked",
      toolName,
      materials.revision,
      ErrorCode.FORBIDDEN,
      "policy revoked; new tool actions are blocked",
    );
  } else if (!callerBound(caller)) {
    decision = deny(
      "unbound_caller",
      toolName,
      materials.revision,
      ErrorCode.UNAUTHORIZED,
      "caller binding missing required principal ids",
    );
  } else {
    const meta: ToolMetadata | undefined = catalog.get(toolName);
    if (!meta) {
      decision = deny(
        "unknown_tool",
        toolName,
        materials.revision,
        ErrorCode.TOOL_UNAVAILABLE,
        `tool not in catalog: ${toolName}`,
      );
    } else {
      const { allowed, denied } = intersectAllowedTools(materials);
      if (denied.has(toolName)) {
        decision = deny(
          "denied",
          toolName,
          materials.revision,
          ErrorCode.FORBIDDEN,
          "explicit deny wins over allowlists",
        );
      } else if (!allowed.has(toolName)) {
        decision = deny(
          "not_admitted",
          toolName,
          materials.revision,
          ErrorCode.FORBIDDEN,
          "tool not in effective allowlist intersection",
        );
      } else {
        const admittedHash = materials.admittedSchemaByTool.get(toolName);
        if (admittedHash === undefined) {
          decision = deny(
            "not_admitted",
            toolName,
            materials.revision,
            ErrorCode.FORBIDDEN,
            "tool selected but schema not admitted",
          );
        } else if (admittedHash !== meta.schemaHash) {
          decision = deny(
            "schema_mismatch",
            toolName,
            materials.revision,
            ErrorCode.APPROVAL_REQUIRED,
            "tool schema changed; prior admission void — re-admit required",
          );
        } else {
          const riskAllow = intersectRiskClasses(materials);
          if (riskAllow && !riskAllow.has(meta.riskClass)) {
            decision = deny(
              "risk_rejected",
              toolName,
              materials.revision,
              ErrorCode.FORBIDDEN,
              `risk class ${meta.riskClass} not permitted by policy`,
            );
          } else {
            const caps = intersectCapabilities(materials);
            const missing = meta.requiredCapabilities.filter((c) => !caps.has(c));
            if (missing.length > 0) {
              decision = deny(
                "capability_missing",
                toolName,
                materials.revision,
                ErrorCode.UNSUPPORTED_CAPABILITY,
                `missing capabilities: ${missing.join(",")}`,
              );
            } else {
              decision = {
                status: "allowed",
                toolName,
                policyRevision: materials.revision,
                riskClass: meta.riskClass,
                effectiveCapabilities: [...caps],
              };
            }
          }
        }
      }
    }
  }

  audit?.append({
    at: new Date().toISOString(),
    decision,
    caller,
    channel,
  });
  return decision;
}
