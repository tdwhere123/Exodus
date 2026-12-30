import pins from "../../../../../../pins.json" with { type: "json" };

export type ToolCeiling = { readonly allowedToolIds: ReadonlyArray<string> };

// The host and Pi must classify the same operations as read-only.
export const NATIVE_READ_TOOLS = ["read", "grep", "find", "ls"] as const;
export const isNativeReadTool = (tool: string) => NATIVE_READ_TOOLS.some((id) => id === tool);
export const NATIVE_SHELL_TOOLS = ["bash", "powershell"] as const;
export const isNativeShellTool = (tool: string): tool is (typeof NATIVE_SHELL_TOOLS)[number] =>
  NATIVE_SHELL_TOOLS.some((id) => id === tool);

export const supportsProtectedPiHost = (platform: NodeJS.Platform, architecture: string) =>
  pins.pi.protectedHostTargets.includes(platform + "-" + architecture);

// Native desktop sessions use the managed bridge with Pi builtins disabled.
export function requiresConversationBridge(platform: string) {
  return platform === "win32" || platform === "darwin";
}

export function canonicalizeToolId(toolId: string): string {
  return toolId.trim().replace(/^exodus_/, "mcp__exodus__exodus_");
}

export function makeIsToolAllowed(normalize: (toolId: string) => string) {
  return (allowedToolIds: ReadonlySet<string>, toolId: string) =>
    allowedToolIds.has(normalize(toolId));
}

export const isToolAllowed = makeIsToolAllowed(canonicalizeToolId);

export function isExodusMcpToolAllowed(allowedToolIds: ReadonlySet<string>, name: string): boolean {
  return isToolAllowed(allowedToolIds, `mcp__exodus__${name}`);
}

export function resolveToolCeiling(ceiling: ToolCeiling): ReadonlySet<string> {
  const allowedToolIds = new Set(ceiling.allowedToolIds.map(canonicalizeToolId));
  for (const id of allowedToolIds) {
    // Reject CLI globs/selectors and blank names; ceilings accept exact tool IDs only.
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(id)) {
      throw new Error("Tool ceiling requires exact, non-empty tool IDs.");
    }
  }
  return allowedToolIds;
}

export { DEFAULT_NO_PROJECT_TOOL_IDS } from "@exodus/contracts/execution";
