import type { Context } from "@earendil-works/chord";
import type { EnvTarget, Extension, ToolRegistration } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import {
  createSecureEnvFactory,
  SecureLocalExecutionEnv,
  type SecureLocalEnvOptions,
} from "./secure-env.js";
import type { PolicyAuthority } from "../policy/authority.js";
import { intersectAllowedTools } from "../policy/authority.js";

/**
 * Registration-time allowlist helper derived from Policy authority.
 *
 * This is NOT the semantic admission gate. Holding a ToolRegistration and
 * calling execute after filterToolsByPolicy still bypasses authorization —
 * use `authorizeToolInvocation` / `runAuthorizedTool` in `../policy/` for
 * every invoke path (hidden, nested, MCP adapter, worker).
 *
 * Full approval/budget Policy lives in apps/runtime/src/policy.
 */
export type ToolPolicy = {
  readonly allowedToolNames: ReadonlySet<string>;
  allows(name: string): boolean;
};

export function createToolPolicy(names: readonly string[]): ToolPolicy {
  const allowedToolNames = new Set(names);
  return {
    allowedToolNames,
    allows(name: string) {
      return allowedToolNames.has(name);
    },
  };
}

/** Derive a registration filter from the live Policy intersection (consumer, not authority). */
export function toolPolicyFromAuthority(authority: PolicyAuthority): ToolPolicy {
  const { allowed } = intersectAllowedTools(authority.snapshot());
  return createToolPolicy([...allowed]);
}

/** Filter tools by policy before configure/install selection. Alone is insufficient for execute. */
export function filterToolsByPolicy(
  tools: readonly ToolRegistration[],
  policy: ToolPolicy,
): ToolRegistration[] {
  return tools.filter((t) => policy.allows(t.name));
}

export function filterExtensionsTools(
  extensions: readonly Extension[],
  policy: ToolPolicy,
): Extension[] {
  // Extensions are opaque; callers should pass already-filtered tool lists into defineExtension.
  // This helper documents the boundary: registration filter ≠ execute gate.
  void policy;
  return [...extensions];
}

/**
 * ExecutionEnv factory for HarnessOptions.env.
 * Builds a SecureLocalExecutionEnv (path gate + scrub + process group).
 * cwd is taken from the conversation agent when present; cwd ≠ sandbox —
 * visibleRoot/writeRoot come from rootCwd (or explicit secure options).
 */
export function createNodeEnvFactory(
  rootCwd: string,
  secureOptions?: Omit<SecureLocalEnvOptions, "cwd" | "visibleRoot"> & {
    visibleRoot?: string;
  },
) {
  return createSecureEnvFactory(rootCwd, secureOptions);
}

export { createSecureEnvFactory, SecureLocalExecutionEnv };
export type { SecureLocalEnvOptions };
export type { ExecutionEnv, EnvTarget };
