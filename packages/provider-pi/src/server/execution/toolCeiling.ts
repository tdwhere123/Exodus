export type PiToolCeiling = { readonly allowedToolIds: ReadonlyArray<string> };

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

export function resolvePiToolCeiling(ceiling: PiToolCeiling): ReadonlySet<string> {
  const allowedToolIds = new Set(ceiling.allowedToolIds.map(canonicalizeToolId));
  for (const id of allowedToolIds) {
    // Pi treats commas and asterisks as CLI selectors, not literal tool names.
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(id)) {
      throw new Error("Pi tool ceiling requires exact, non-empty tool IDs.");
    }
  }
  return allowedToolIds;
}

export function buildPiToolFlags(allowedToolIds: ReadonlySet<string>): ReadonlyArray<string> {
  if (allowedToolIds.size === 0) return ["--no-tools"];
  const names = [...allowedToolIds];
  // Pi keeps unmatched MCP tools (including its MCP resource helpers) unless
  // the CLI has a selector starting with mcp__ or an explicit exclusion.
  return [
    "--tools",
    names.join(","),
    ...(names.some((name) => name.startsWith("mcp__"))
      ? []
      : [
          "--exclude-tools",
          ["mcp__*", "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]
            .filter((name) => !allowedToolIds.has(name))
            .join(","),
        ]),
  ];
}
export { DEFAULT_NO_PROJECT_TOOL_IDS } from "@exodus/contracts/exodus";
