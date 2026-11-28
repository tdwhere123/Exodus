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
