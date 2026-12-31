import {
  HOST_TOOL_GROUPS,
  NATIVE_READ_TOOLS,
  NATIVE_SHELL_TOOLS,
} from "@exodus/provider-core/server/toolCeiling";

const bridgeName = (name: string) => "mcp__exodus__" + name;
// Host RPCs that require no local Pi filesystem, subprocess or extension runtime.
// The execution ceiling and negotiated MCP catalog still decide each Run's visibility.
const conversationTools = [
  "tool_search",
  ...Object.values(HOST_TOOL_GROUPS)
    .filter((group) => group.desktop === "bridge")
    .flatMap((group) => (group.names as readonly string[]).map(bridgeName)),
];
export const personaWriteTools = HOST_TOOL_GROUPS.personaWrites.names.map(bridgeName);

export const desktopToolPolicy = {
  conversationTools,
  reads: NATIVE_READ_TOOLS,
  changes: ["edit", "write"] as const,
  shells: NATIVE_SHELL_TOOLS,
  requestProjectAccess: bridgeName(HOST_TOOL_GROUPS.projectAccess.names[0]),
};

// Serialized into the managed extension as well as used by the launcher.
// Never offer a local directory request if this run cannot consume the grant.
export function selectDesktopTools(
  policy: typeof desktopToolPolicy,
  allowed: ReadonlySet<string> | undefined,
  managedFiles: boolean,
) {
  const tools = new Set(policy.conversationTools.filter((name) => allowed?.has(name)));
  if (managedFiles && allowed) {
    const local = [...policy.reads, ...policy.changes, ...policy.shells].filter((name) =>
      allowed.has(name),
    );
    for (const name of local) tools.add(name);
    if (local.length && allowed.has(policy.requestProjectAccess))
      tools.add(policy.requestProjectAccess);
  }
  return tools;
}
