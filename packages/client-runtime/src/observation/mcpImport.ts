import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpChange } from "@exodus/contracts/protocol/mcp";
import { parseUniqueJson } from "@exodus/observation-core/documentProgram";

type ProjectTarget = { readonly id: ProjectId; readonly workspaceRoot: string };
type Configuration = Extract<
  ExternalMcpChange["change"],
  { kind: "configure" | "configureCodeGraph" }
>;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Only propose a new entry. Existing IDs conflict at the registry, even if the preview
// predates the other installation. The human command allocates its own requestId.
function candidate(name: string, value: unknown, project?: ProjectTarget) {
  const blocked = (reason: string) => ({ kind: "blocked" as const, reason });
  const ready = (change: Configuration) => ({
    kind: "ready" as const,
    draft: { serverId: name, expectedVersion: 0, change },
  });
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(name) || !record(value)) return blocked("invalid_entry");
  if (value.enabled === false) return blocked("disabled");
  if ("env" in value || "headers" in value || "oauth" in value) {
    return blocked("manual_configuration_required");
  }
  const fields = "command" in value ? ["command", "args", "cwd"] : ["url"];
  if (
    Object.keys(value).some((key) => ![...fields, "enabled", "description"].includes(key)) ||
    ("enabled" in value && value.enabled !== true) ||
    ("description" in value && typeof value.description !== "string")
  )
    return blocked("unsupported_configuration");
  if ("command" in value) {
    if (value.command !== "codegraph") return blocked("unmanaged_command");
    if (!project?.workspaceRoot) return blocked("project_required");
    if ("cwd" in value && value.cwd !== project.workspaceRoot) return blocked("project_mismatch");
    const args = value.args;
    const expected = [
      "serve",
      "--mcp",
      "--no-watch",
      "--no-telemetry",
      "--path",
      project.workspaceRoot,
    ];
    if (
      !Array.isArray(args) ||
      args.length !== expected.length ||
      expected.some((item, i) => args[i] !== item)
    ) {
      return blocked("unmanaged_arguments");
    }
    // The Host resolves the executable, cwd, flags and environment from its own policy.
    return ready({ kind: "configureCodeGraph", name, projectId: project.id });
  }
  const endpoint = value.url;
  if (
    typeof endpoint !== "string" ||
    endpoint.length > 2048 ||
    !/^https:\/\//.test(endpoint) ||
    /[\s\\$?#{}]/u.test(endpoint)
  )
    return blocked("invalid_endpoint");
  const url = URL.parse(endpoint);
  if (!url || url.username || url.password) return blocked("invalid_endpoint");
  return ready({ kind: "configure", name, endpoint, credential: null });
}

/** Parse only pasted Pi mcpServers JSON. Never expand variables, resolve files or probe URLs. */
export function previewMcpImport(json: string, project?: ProjectTarget) {
  if (json.length > 65536 || new TextEncoder().encode(json).length > 65536) {
    return { kind: "invalid", reason: "size_limit" } as const;
  }
  let document: unknown;
  try {
    document = parseUniqueJson(json);
  } catch {
    return { kind: "invalid", reason: "invalid_json" } as const;
  }
  if (!record(document) || Object.keys(document).length !== 1 || !record(document.mcpServers)) {
    return { kind: "invalid", reason: "invalid_document" } as const;
  }
  return {
    kind: "preview",
    entries: Object.entries(document.mcpServers).map(([name, value]) => ({
      name,
      ...candidate(name, value, project),
    })),
  } as const;
}
