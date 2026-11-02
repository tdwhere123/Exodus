import type { Context } from "@earendil-works/chord";
import type { EnvTarget, Extension, ToolRegistration } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";

/**
 * Policy gate for tools: only tools present in the allowlist may run.
 * Full approval/budget Policy lives outside this adapter; here we only wire
 * the Durable Extension allowlist edge.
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

/** Filter tools by policy before configure/install selection. */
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
  // This helper documents the boundary: policy applies at registration time.
  void policy;
  return [...extensions];
}

/**
 * ExecutionEnv factory for HarnessOptions.env.
 * cwd is taken from the conversation agent when present.
 */
export function createNodeEnvFactory(rootCwd: string) {
  return async (target: EnvTarget, _context: Context): Promise<ExecutionEnv> => {
    const cwd = target.cwd ?? rootCwd;
    return new NodeExecutionEnv({ cwd });
  };
}

export type { ExecutionEnv, EnvTarget };
