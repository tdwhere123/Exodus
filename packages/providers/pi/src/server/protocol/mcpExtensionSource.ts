import { EventReadToolName, EventSearchToolName } from "@exodus/contracts/observation";
import { TOOL_APPROVAL_EXTENSION_SOURCE } from "./mcp/toolApprovalExtensionSource.ts";
import { BotHistoryToolNames } from "@exodus/contracts/conversation";
import {
  CreateBotsToolName,
  ListBotModelsToolName,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@exodus/contracts/bot";
import { MCP_TOOL_EXPOSURE_HEADER } from "@exodus/provider-core/server/mcpSession";
// No Exodus imports inside the string; resolve Pi and typebox from the user's Pi install.
import { EXODUS_ORCHESTRATION_INSTRUCTIONS } from "@exodus/provider-core/server/orchestrationInstructions";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@exodus/provider-core/server/runtimeInstructions";
import { canonicalizeToolId, makeIsToolAllowed } from "@exodus/provider-core/server/toolCeiling";
import { allowsPiSkillCommand } from "../session/skillFilter.ts";
import { MANAGED_BASH_EXTENSION_SOURCE } from "./managedBashExtensionSource.ts";
import { MANAGED_FILESYSTEM_EXTENSION_SOURCE } from "./managedFilesystemExtensionSource.ts";
import { MCP_TOOL_RESULT_EXTENSION_SOURCE } from "./mcp/toolResultExtensionSource.ts";
import { PROTECTED_HOME_EXTENSION_SOURCE } from "./protectedHomeExtensionSource.ts";
import { SYSTEM_PROMPT_EXTENSION_SOURCE } from "./systemPromptExtensionSource.ts";

export const PI_EXODUS_MCP_EXTENSION_FILENAME = "pi-exodus-mcp-extension.ts";

export const EXODUS_MCP_URL_ENV = "EXODUS_MCP_URL";
export const EXODUS_MCP_BEARER_ENV = "EXODUS_MCP_BEARER_TOKEN";
export const EXODUS_PI_RUNTIME_MODE_ENV = "EXODUS_PI_RUNTIME_MODE";
export const EXODUS_PI_MCP_EXTENSION_PATH_ENV = "EXODUS_PI_MCP_EXTENSION_PATH";
export const EXODUS_PI_TOOL_CEILING_ENV = "EXODUS_PI_TOOL_CEILING";
export const EXODUS_PI_REQUIRE_MCP_ENV = "EXODUS_PI_REQUIRE_MCP";
export const EXODUS_PI_REQUIRE_GUARD_ENV = "EXODUS_PI_REQUIRE_GUARD";
export const EXODUS_PI_ALLOWED_SKILLS_ENV = "EXODUS_PI_ALLOWED_SKILLS";
export const PI_EXODUS_SERVICE_TIER_COMMAND = "exodus-service-tier";

export const WINDOWS_PI_CAPABILITY_NOTE =
  "Native Windows supports protected chat and authorized Host tools. Local file tools, shell, local Workers, Pi Skills and custom extensions are unavailable. Select a WSL2 environment explicitly for those operations.";

export const MACOS_PI_CAPABILITY_NOTE =
  "Native macOS supports protected chat and authorized Host tools. Local file tools, shell, local Workers, Pi Skills and custom extensions are unavailable.";

const personaWrites = [UpdateSelfAgreementToolName, UpdateSelfHabitsToolName];
const bridgeName = (name: string) => "mcp__exodus__" + name;
// Host RPCs that require no local Pi filesystem, subprocess or extension runtime.
// The execution ceiling and negotiated MCP catalog still decide each Run's visibility.
export const HOST_BRIDGE_CONVERSATION_TOOLS = [
  "tool_search",
  ...[
    ...BotHistoryToolNames,
    EventSearchToolName,
    EventReadToolName,
    ...personaWrites,
    CreateBotsToolName,
    ListBotModelsToolName,
    "exodus_thread_read",
    "exodus_hosts_list",
    "exodus_remote_workspace_read",
    "exodus_organize_documents",
    "exodus_matters",
    "exodus_follow_public_feed",
    "exodus_environment_read",
    "exodus_environment_links",
    "exodus_environment_link",
    "exodus_environment_unlink",
    "exodus_environment_preferences_update",
    "exodus_theme_read",
    "exodus_theme_set",
    "exodus_ui",
    "html_render",
    "html_preview",
    "exodus_pending_request",
    "exodus_room_invite_member",
    "exodus_room_invite_recipients",
    "exodus_room_reply_to_inviter",
    "exodus_attachment_prepare_upload",
    "exodus_attachment_discard",
    "exodus_thread_send_attachments",
    "send_to_user",
    "request_secret",
    "exodus_submit_output",
    "task_status",
  ].map(bridgeName),
];

// These tools trigger file-change approvals, bypassed by Auto-accept edits.
export const PI_FILE_CHANGE_TOOLS = ["edit", "write"] as const;

export const PI_EXODUS_MCP_EXTENSION_SOURCE = `\
import { createBashToolDefinition, createEditToolDefinition, createFindToolDefinition, createGrepToolDefinition, createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition, detectSupportedImageMimeTypeFromFile, stripFrontmatter, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeChild from "node:child_process";
import * as NodeOS from "node:os";
import * as NodeTimers from "node:timers/promises";
import * as NodePath from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";

const URL_ENV = ${JSON.stringify(EXODUS_MCP_URL_ENV)};
const TOKEN_ENV = ${JSON.stringify(EXODUS_MCP_BEARER_ENV)};
const RUNTIME_MODE_ENV = ${JSON.stringify(EXODUS_PI_RUNTIME_MODE_ENV)};
const EXTENSION_PATH_ENV = ${JSON.stringify(EXODUS_PI_MCP_EXTENSION_PATH_ENV)};
const TOOL_CEILING_ENV = ${JSON.stringify(EXODUS_PI_TOOL_CEILING_ENV)};
const REQUIRE_MCP_ENV = ${JSON.stringify(EXODUS_PI_REQUIRE_MCP_ENV)};
const REQUIRE_GUARD_ENV = ${JSON.stringify(EXODUS_PI_REQUIRE_GUARD_ENV)};
const ALLOWED_SKILLS_ENV = ${JSON.stringify(EXODUS_PI_ALLOWED_SKILLS_ENV)};
const TOOL_EXPOSURE_HEADER = ${JSON.stringify(MCP_TOOL_EXPOSURE_HEADER)};
const DIRECT_TOOLS_RESPONSE_HEADER = "x-exodus-direct-tools";
const ORCHESTRATION_INSTRUCTIONS = ${JSON.stringify(EXODUS_ORCHESTRATION_INSTRUCTIONS.trim())};
const PULL_REQUEST_LINKING_INSTRUCTIONS = ${JSON.stringify(PULL_REQUEST_LINKING_INSTRUCTIONS)};
const SERVICE_TIER_COMMAND = ${JSON.stringify(PI_EXODUS_SERVICE_TIER_COMMAND)};
const HOST_CONVERSATION_TOOLS = new Set<string>(${JSON.stringify(HOST_BRIDGE_CONVERSATION_TOOLS)});
const CAPABILITY_NOTE = process.platform === "darwin" ? ${JSON.stringify(MACOS_PI_CAPABILITY_NOTE)} : ${JSON.stringify(WINDOWS_PI_CAPABILITY_NOTE)};
const PERSONA_SELF_WRITE_TOOLS = new Set(${JSON.stringify(personaWrites.map(bridgeName))});
const CONTINUE_CONTEXT_TOOL_NAME = "exodus_continue_context";
const PROTOCOL = "2025-06-18";
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);
const FILE_CHANGE_TOOLS = new Set(${JSON.stringify(PI_FILE_CHANGE_TOOLS)});
const canonicalizeToolId = (${canonicalizeToolId.toString()});
const isToolAllowed = (${makeIsToolAllowed.toString()})(canonicalizeToolId);
const allowsSkillCommand = (${allowsPiSkillCommand.toString()});
${PROTECTED_HOME_EXTENSION_SOURCE}
${MANAGED_FILESYSTEM_EXTENSION_SOURCE}

type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonRpcResponse = {
  readonly id?: number | string;
  readonly result?: JsonValue;
  readonly error?: { readonly message?: string };
};

type McpTool = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly annotations?: { readonly readOnlyHint?: boolean };
  readonly outputSchema?: Record<string, unknown>;
};

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

function runtimeMode(): RuntimeMode {
  const value = env(RUNTIME_MODE_ENV);
  return value === "approval-required" ||
    value === "auto-accept-edits" ||
    value === "auto" ||
    value === "full-access"
    ? value
    : "full-access";
}

// Exodus keys "Always allow this session" on this text, so a cut summary ends with the
// full input's hash: calls that differ only past the cut get separate grants.
function toolInputSummary(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(input, null, 2) ?? String(input);
  } catch {
    text = String(input);
  }
  if (text.length <= 4_000) return text;
  const hash = NodeCrypto.createHash("sha256").update(text, "utf16le").digest("hex");
  return text.slice(0, 4_000) + "\\n... " + (text.length - 4_000) +
    " more characters not shown (sha256 " + hash + ")";
}

function parseSseOrJson(body: string, contentType: string): JsonRpcResponse {
  if (contentType.includes("text/event-stream")) {
    for (const line of body.split("\\n")) {
      const trimmed = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (trimmed.length === 0) continue;
      const parsed = JSON.parse(trimmed) as JsonRpcResponse;
      if (parsed.id !== undefined || parsed.result !== undefined || parsed.error !== undefined) {
        return parsed;
      }
    }
    throw new Error("MCP SSE response had no JSON-RPC payload.");
  }
  return JSON.parse(body) as JsonRpcResponse;
}

${MCP_TOOL_RESULT_EXTENSION_SOURCE}

function isContinueContextHandoffResult(result: unknown): boolean {
  if (isMcpToolError(result) || typeof result !== "object" || result === null || Array.isArray(result)) {
    return false;
  }
  const record = result as { readonly isError?: unknown; readonly structuredContent?: unknown };
  if (record.isError !== undefined && record.isError !== false) return false;
  const structured = record.structuredContent;
  if (typeof structured !== "object" || structured === null || Array.isArray(structured)) {
    return false;
  }
  return (
    Object.hasOwn(structured, "handoffRequested") &&
    (structured as { readonly handoffRequested?: unknown }).handoffRequested === true
  );
}

function createMcpClient(endpoint: string, token: string) {
  let nextId = 1;
  let sessionId: string | undefined;
  let directToolsFromResponse: ReadonlySet<string> | undefined;

  const headers = (extraHeaders?: Record<string, string>): Record<string, string> => {
    const next: Record<string, string> = {
      accept: "application/json, text/event-stream",
      authorization: token.startsWith("Bearer ") ? token : \`Bearer \${token}\`,
      "content-type": "application/json",
      // Effect's HTTP MCP rejects post-initialize requests without this
      // (400). The worktree client in McpHttpServer tests sends the same
      // header; initialize itself does not require it.
      "mcp-protocol-version": PROTOCOL,
      ...extraHeaders,
    };
    if (sessionId !== undefined) next["mcp-session-id"] = sessionId;
    return next;
  };

  const request = async (
    method: string,
    params?: unknown,
    signal?: AbortSignal,
    extraHeaders?: Record<string, string>,
  ) => {
    const id = nextId++;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: headers(extraHeaders),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal,
    });
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    const directToolsHeader = response.headers.get(DIRECT_TOOLS_RESPONSE_HEADER);
    if (directToolsHeader !== null) {
      directToolsFromResponse = new Set(
        directToolsHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0),
      );
    }
    const body = await response.text();
    if (!response.ok) {
      throw new Error(\`MCP \${method} failed (\${response.status}): \${body.slice(0, 400)}\`);
    }
    if (body.length === 0) return undefined;
    const parsed = parseSseOrJson(body, response.headers.get("content-type") ?? "");
    if (parsed.error) {
      throw new Error(parsed.error.message ?? \`MCP \${method} returned an error\`);
    }
    return parsed.result;
  };

  const notify = async (method: string, params?: unknown, signal?: AbortSignal) => {
    await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      signal,
    });
  };

  return {
    async connect(signal?: AbortSignal) {
      await request(
        "initialize",
        {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: "exodus-pi-mcp", version: "1.0.0" },
        },
        signal,
      );
      await notify("notifications/initialized", {}, signal).catch(() => undefined);
    },
    async listTools(signal?: AbortSignal, exposureMode?: "catalog" | "direct") {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      const listHeaders =
        exposureMode === undefined ? undefined : { [TOOL_EXPOSURE_HEADER]: exposureMode };
      do {
        const result = (await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          signal,
          listHeaders,
        )) as { tools?: McpTool[]; nextCursor?: string } | undefined;
        if (!Array.isArray(result?.tools) || result.tools.some((tool) => typeof tool?.name !== "string" || !tool.name) ||
            (result.nextCursor !== undefined && typeof result.nextCursor !== "string")) {
          throw new Error("Invalid Exodus MCP tool catalog.");
        }
        tools.push(...result.tools);
        cursor = result.nextCursor;
      } while (cursor);
      return { tools, directTools: directToolsFromResponse };
    },
    async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, toolCallId?: string) {
      return request(
        "tools/call",
        { name, arguments: args },
        signal,
        toolCallId === undefined ? undefined : { "t3-tool-call-id": toolCallId },
      );
    },
  };
}

export default async function exodusMcpExtension(pi: ExtensionAPI) {
  const endpoint = env(URL_ENV);
  const requiresGuard = env(REQUIRE_GUARD_ENV) === "1";
  const guard = (globalThis as typeof globalThis & {
    __exodusTransportGuard?: {
      enableBridge(token: string): void;
      bridgeToken(): string;
      resource(body: Record<string, unknown>, signal?: AbortSignal): Promise<{
        status: number; root?: string; requestId?: string; reason: string; epoch: string; directory?: string; operationId?: string;
      }>;
      claimIdleCacheWarm?(sessionId: string): Promise<boolean>;
      isIdleCompaction?(): boolean;
      isMaintenanceSession?(): boolean;
    };
  }).__exodusTransportGuard;
  const token = guard?.bridgeToken() ?? env(TOKEN_ENV);
  if (requiresGuard && !guard) {
    process.stderr.write("Protected Pi execution requires the transport guard.\\n");
    process.exit(1);
  }
  const configuredSkills = env(ALLOWED_SKILLS_ENV);
  const allowedSkills = configuredSkills === undefined ? undefined : JSON.parse(configuredSkills);
  if (env(REQUIRE_MCP_ENV) === "1" && (!endpoint?.trim() || !token?.trim())) {
    // Pi logs extension factory and lifecycle failures and can keep running.
    process.stderr.write("Authorized Pi execution requires the Exodus MCP endpoint and bearer token.\\n");
    process.exit(1);
  }
  const ceiling = env(TOOL_CEILING_ENV);
  const allowedToolIds = ceiling === undefined ? undefined : new Set<string>(JSON.parse(ceiling));
  const bridgeOnly = (process.platform === "win32" || process.platform === "darwin") && (requiresGuard || guard !== undefined);
  const allows = (name: string) => (!bridgeOnly || (allowedToolIds !== undefined && HOST_CONVERSATION_TOOLS.has(name))) &&
    (allowedToolIds === undefined || isToolAllowed(allowedToolIds, name));
${MANAGED_BASH_EXTENSION_SOURCE}
  if (requiresGuard && !bridgeOnly) registerManagedFilesystemTools(pi, allows, async (path, tool, file) => {
    await guard!.resource({ action: "filesystem", tool, path, file, operation:projectScope?.getStore()?.operation });
  }, allowedSkills);
  pi.on("cache_warming_decision", async (event, ctx) => {
    if (
      event.action === "warm" &&
      ctx.isIdle() &&
      (await guard?.claimIdleCacheWarm?.(ctx.sessionManager.getSessionId())) === false
    ) {
      return { action: "stop" };
    }
  });
  pi.on("session_before_compact", ({ preparation }) => {
    if (
      guard?.isIdleCompaction?.() &&
      preparation.isSplitTurn &&
      preparation.turnPrefixMessages.length > 0 &&
      preparation.messagesToSummarize.length > 0
    ) {
      // Keep Pi's cut and file coverage. Send one checkpoint for both portions of the history.
      preparation.messagesToSummarize = [
        ...preparation.messagesToSummarize,
        ...preparation.turnPrefixMessages,
      ];
      preparation.turnPrefixMessages = [];
      preparation.isSplitTurn = false;
    }
  });
  if (guard?.isMaintenanceSession?.() && token !== undefined) {
    guard.enableBridge(token);
    return;
  }

  // RPC has no trust prompt, so Pi skips an untrusted folder's protected resources. Session
  // replacement reruns this factory without project_trust, and Exodus drops notices outside a turn,
  // so check each session's first turn. An explicit --no-approve is deliberate and stays quiet.
  let projectTrustChecked = false;
  pi.on("before_agent_start", (_event, ctx) => {
    if (projectTrustChecked) return;
    projectTrustChecked = true;
    if (ctx.isProjectTrusted() || process.argv.some((arg) => arg === "--no-approve" || arg === "-na")) return;
    ctx.ui.notify(
      \`Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files for \${ctx.cwd} because the folder is not trusted. To load them, run the configured Pi binary there with the same PI_CODING_AGENT_DIR (if set), trust the folder or its parent with /trust, then start a new thread in that same worktree. To trust every project, add --approve to Pi's launch arguments in Exodus settings; to keep them off without this notice, add --no-approve.\`,
      "warning",
    );
  });

  // Keep skill chips in the request. Pi expands only one leading /skill:
  // command, so use its own frontmatter loader for every selected chip here.
  pi.on("input", async (event, ctx) => {
    const commands = pi.getCommands().filter((command) => command.source === "skill" &&
      (allowedSkills === undefined || allowsSkillCommand(allowedSkills, command)));
    const nativeSkill = /^\\/skill:(\\S+)(?:\\s|$)/.exec(event.text)?.[1];
    if (allowedSkills !== undefined && nativeSkill !== undefined &&
        !commands.some((command) => command.name === "skill:" + nativeSkill)) {
      ctx.ui.notify("This skill is outside the Pi execution allowlist.", "warning");
      return { action: "handled" };
    }
    if (!event.text.includes("$")) return;
    const seen = new Set<string>(nativeSkill === undefined ? [] : [nativeSkill]);
    const blocks: string[] = [];
    for (const match of event.text.matchAll(/(^|\\s)\\$([^\\s]+)(?=\\s|$)/g)) {
      const name = match[2];
      if (name === undefined || seen.has(name)) continue;
      const command = commands.find((candidate) => candidate.name === "skill:" + name);
      if (command === undefined) continue;
      seen.add(name);
      const path = command.sourceInfo.path;
      try {
        const body = stripFrontmatter(await NodeFSP.readFile(path, "utf8")).trim();
        blocks.push(
          \`<skill name="\${name}" location="\${path}">\\nReferences are relative to \${NodePath.dirname(path)}.\\n\\n\${body}\\n</skill>\`,
        );
      } catch {
        ctx.ui.notify(\`Could not load skill \${name} from \${path}.\`, "error");
      }
    }
    if (blocks.length === 0) return;
    return {
      action: "transform",
      text: event.text + "\\n\\n" + blocks.join("\\n\\n"),
      images: event.images,
    };
  });

  // Pi has no service tier setting, so Exodus sets one through this command before each turn.
  // Only a tier the active model advertises is sent; Standard sends none.
  let serviceTier: string | undefined;
  pi.registerCommand(SERVICE_TIER_COMMAND, {
    description: "Set the service tier Exodus sends with provider requests",
    handler: async (args) => {
      serviceTier = args.trim() || undefined;
    },
  });

  pi.on("before_provider_request", (event, ctx) => {
    const payload = event.payload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return;
    const replacement = { ...payload } as Record<string, unknown>;
    let changed = false;
    // Workaround for an upstream Pi context-budgeting bug: pi-ai reuses the
    // previous response's usage even when a fork's instructions/tools differ,
    // then reserves almost all remaining context for output. OpenRouter can
    // reject even a short conversation. Remove this cap when Pi accounts for
    // the current request prefix reliably (api/simple-options + utils/estimate).
    if (ctx.model?.provider === "openrouter") {
      for (const key of ["max_tokens", "max_completion_tokens"]) {
        const limit = replacement[key];
        if (typeof limit === "number" && Number.isFinite(limit) && limit > 32_768) {
          replacement[key] = 32_768;
          changed = true;
        }
      }
    }
    const tiers = (ctx.model as { serviceTiers?: unknown } | undefined)?.serviceTiers;
    if (
      serviceTier !== undefined &&
      Array.isArray(tiers) &&
      tiers.some((tier) => tier?.id === serviceTier)
    ) {
      replacement.service_tier = serviceTier;
      changed = true;
    }
    if (changed) return replacement;
  });

  // Pi deliberately leaves permission policy to extensions. Exodus's injected
  // bridge uses Pi's public blocking tool hook so the shared runtime modes
  // keep their normal meaning without replacing or shadowing Pi's runtime.
  // Only Pi's own search is known to be read-only. An extension that replaces
  // it keeps the name, and cannot discover deferred tools either.
  // OmO reports Pi's builtin search with angle brackets around the same path.
  const BUILTIN_TOOL_SEARCH_PATHS = new Set(["builtin:tool-search", "<builtin:tool-search>"]);
  const hasBuiltinToolSearch = () => {
    if (!allows("tool_search") || typeof pi.getAllTools !== "function") return false;
    const matches = pi.getAllTools().filter((tool) => tool.name === "tool_search");
    return matches.length === 1 && BUILTIN_TOOL_SEARCH_PATHS.has(matches[0]?.sourceInfo?.path ?? "");
  };

  const readOnlyMcpTools = new Set<string>();
  const registeredPersonaTools = new Set<string>();
  const registeredBridgeSearch = new Set<string>();
  const registeredBridgeTools = new Set<string>();
  const isRegisteredBridgeTool = (name: string, registered: ReadonlySet<string>) => {
    const extensionPath = env(EXTENSION_PATH_ENV);
    if (extensionPath === undefined || !registered.has(name) || typeof pi.getAllTools !== "function") return false;
    // A user extension may own the same name. Only our registered HTTP bridge
    // may inherit the canonical Exodus server's read-only annotation.
    const matches = pi.getAllTools().filter((tool) => tool.name === name);
    if (matches.length !== 1) return false;
    return matches.some((tool) => tool.name === name &&
      typeof tool.sourceInfo?.path === "string" &&
      NodePath.resolve(tool.sourceInfo.path) === NodePath.resolve(extensionPath));
  };
  const hasTrustedToolSearch = () =>
    hasBuiltinToolSearch() ||
    (allows("tool_search") && isRegisteredBridgeTool("tool_search", registeredBridgeSearch));
  const trustedHostTool = (name: string) =>
    name === "tool_search" ? hasTrustedToolSearch() : isRegisteredBridgeTool(name, registeredBridgeTools);

  const supportsExposure = "registerMcpServer" in pi && typeof pi.registerMcpServer === "function";
  const FALLBACK_DEFERRED_TOOLS = new Set([
    "preview_snapshot",
    "preview_open",
    "exodus_start_worker",
    "html_preview",
    "html_render",
    "exodus_ui",
  ]);
  const TOOL_PREFIX = "mcp__exodus__";
  let serverDirectTools: ReadonlySet<string> | undefined;
  let discoveryEnabled = supportsExposure && allows("tool_search");
  let initialCatalogReconciled = false;
  let catalog: ReadonlyArray<McpTool> = [];

  const isDeclaredDirectTool = (name: string) =>
    serverDirectTools !== undefined
      ? serverDirectTools.has(name)
      : !FALLBACK_DEFERRED_TOOLS.has(name);

  const toolExposureFor = (
    name: string,
    searchEnabled: boolean,
  ): "direct" | "deferred" | "hidden" => {
    if (isDeclaredDirectTool(name)) return "direct";
    return searchEnabled ? "deferred" : "hidden";
  };

  ${TOOL_APPROVAL_EXTENSION_SOURCE}

  if (endpoint === undefined || token === undefined) {
    pi.on("session_start", async (_event, ctx) => {
      ctx.ui.notify(
        "exodus MCP unavailable: ${EXODUS_MCP_URL_ENV} or ${EXODUS_MCP_BEARER_ENV} is missing.",
        "warning",
      );
    });
    return;
  }

  const client = createMcpClient(endpoint, token);
  let started: Promise<void> | undefined;

  const ensureBridgeToolSearch = () => {
    if (!supportsExposure || !allows("tool_search")) return;
    const argv = Array.isArray(process.argv) ? process.argv : [];
    const noBuiltinExt = requiresGuard || argv.includes("--no-extensions") || argv.includes("-ne");
    if (!noBuiltinExt || registeredBridgeSearch.has("tool_search")) return;
    if (typeof pi.getAllTools === "function" && pi.getAllTools().some((t) => t.name === "tool_search")) {
      return;
    }
    registeredBridgeSearch.add("tool_search");
    pi.registerTool({
      name: "tool_search",
      label: "tool_search",
      description:
        "Search deferred Exodus tools by name or description and expose matching tools for the next model call.",
      exposure: "model-only",
      parameters: jsonSchemaToTypebox({
        type: "object",
        properties: {
          query: { type: "string", description: "Search query for deferred tools." },
          limit: { type: "number", description: "Maximum number of tools to return." },
        },
        required: ["query"],
      }),
      async execute(_toolCallId, params) {
        if (bridgeOnly && (!isRegisteredBridgeTool("tool_search", registeredBridgeSearch) || !pi.getActiveTools().includes("tool_search"))) throw new Error(CAPABILITY_NOTE);
        const record = (params ?? {}) as { readonly query?: unknown; readonly limit?: unknown };
        const query = typeof record.query === "string" ? record.query.trim() : "";
        if (query.length === 0) throw new Error("query must not be empty");
        const rawLimit = record.limit;
        const limit =
          typeof rawLimit === "number" && Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : 8;
        const terms = query.toLowerCase().split(/[^a-z0-9_]+/u).filter(Boolean);
        const active = new Set(pi.getActiveTools());
        const scoreTool = (tool: McpTool) => {
          const fullName = TOOL_PREFIX + tool.name;
          const lowerShort = tool.name.toLowerCase();
          const lowerFull = fullName.toLowerCase();
          const lowerDesc = (tool.description ?? "").toLowerCase();
          let total = 0;
          for (const term of terms) {
            if (term === lowerShort || term === lowerFull) total += 100;
            else if (lowerShort.includes(term) || lowerFull.includes(term)) total += 10;
            else if (lowerDesc.includes(term)) total += 2;
          }
          const props = tool.inputSchema && typeof tool.inputSchema.properties === "object" && tool.inputSchema.properties !== null
            ? Object.keys(tool.inputSchema.properties as Record<string, unknown>)
            : [];
          return { fullName, description: tool.description ?? tool.name, props, total };
        };
        const candidates = catalog
          .filter((tool) => {
            const fullName = TOOL_PREFIX + tool.name;
            return toolExposureFor(tool.name, discoveryEnabled) === "deferred" && allows(fullName) &&
              (!bridgeOnly || trustedHostTool(fullName)) && !active.has(fullName);
          })
          .map(scoreTool)
          .filter((entry) => entry.total > 0)
          .sort((a, b) => b.total - a.total)
          .slice(0, limit);
        if (candidates.length === 0) {
          const alreadyActive = catalog
            .filter((tool) => {
              const fullName = TOOL_PREFIX + tool.name;
              return allows(fullName) && (!bridgeOnly || trustedHostTool(fullName)) && active.has(fullName);
            })
            .map(scoreTool)
            .filter((entry) => entry.total > 0)
            .sort((a, b) => b.total - a.total)
            .slice(0, limit);
          if (alreadyActive.length > 0) {
            const lines = alreadyActive.map((m) =>
              \`[already active] \${m.fullName}(\${m.props.join(", ")}): \${m.description}\`,
            );
            return { content: [{ type: "text", text: lines.join("\\n") }], details: { tools: [] } };
          }
          return { content: [{ type: "text", text: "No matching tools found" }], details: { tools: [] } };
        }
        const nextActive = [...active].filter((name) => !bridgeOnly || (allows(name) && trustedHostTool(name)));
        for (const match of candidates) {
          if (!nextActive.includes(match.fullName)) nextActive.push(match.fullName);
        }
        pi.setActiveTools(nextActive);
        return {
          content: [{ type: "text", text: candidates.map((m) => \`\${m.fullName}: \${m.description}\`).join("\\n") }],
          details: { tools: candidates.map((match) => match.fullName) },
        };
      },
    });
  };

  const registerTools = () => {
    registeredBridgeTools.clear();
    readOnlyMcpTools.clear();
    registeredPersonaTools.clear();
    for (const tool of catalog) {
      const name = tool.name;
      const exposure = toolExposureFor(name, discoveryEnabled);
      if (!supportsExposure && exposure !== "direct") continue;
      const toolName = \`\${TOOL_PREFIX}\${name}\`;
      registeredBridgeTools.add(toolName);
      if (PERSONA_SELF_WRITE_TOOLS.has(toolName)) registeredPersonaTools.add(toolName);
      if (tool.annotations?.readOnlyHint === true) readOnlyMcpTools.add(toolName);
      pi.registerTool({
        name: toolName,
        label: name,
        description: tool.description ?? name,
        parameters: jsonSchemaToTypebox(tool.inputSchema),
        ...(supportsExposure ? { outputSchema: mcpOutputSchema(tool) } : {}),
        ...(supportsExposure ? { exposure } : {}),
        async execute(toolCallId, params, signal) {
          if (bridgeOnly && (!allows(toolName) || !trustedHostTool(toolName) || !pi.getActiveTools().includes(toolName)))
            throw new Error(CAPABILITY_NOTE);
          const args = (params ?? {}) as Record<string, unknown>;
          const result = await client.callTool(name, args, signal, toolCallId);
          const content = mcpModelContent(result);
          if (isMcpToolError(result) && !content.some((part) => part.type === "text" && part.text.length > 0)) {
            content.push({ type: "text", text: "MCP tool exodus/" + name + " returned an error" });
          }
          const terminate =
            name === CONTINUE_CONTEXT_TOOL_NAME &&
            isRegisteredBridgeTool(toolName, registeredBridgeTools) &&
            isContinueContextHandoffResult(result);
          return {
            content,
            structuredContent: mcpScriptResult(result),
            details: { server: "exodus", tool: name },
            ...(isMcpToolError(result) ? { isError: true } : {}),
            ...(terminate ? { terminate: true } : {}),
          };
        },
      });
    }
  };

  const ensureStarted = () => {
    if (started !== undefined) return started;
    const attempt = (async () => {
      const signal = AbortSignal.timeout(10_000);
      await client.connect(signal);
      const exposureRequest = supportsExposure && allows("tool_search") ? "catalog" : "direct";
      const listed = await client.listTools(signal, exposureRequest);
      serverDirectTools = listed.directTools ?? (bridgeOnly && exposureRequest === "catalog" ? new Set<string>() : undefined);
      catalog = listed.tools.filter((tool) => allows(TOOL_PREFIX + tool.name));
      registerTools();
    })();
    started = attempt;
    void attempt.catch(() => {
      if (started === attempt) started = undefined;
    });
    return attempt;
  };

  // CLI extensions load before builtins, and Pi keeps the first registration
  // of a tool name. Register now so the bridge owns the Exodus namespace even when
  // mcp.json configures it; retry a failed connection at session_start.
  if (requiresGuard) {
    try {
      await ensureStarted();
      guard!.enableBridge(token);
    } catch {
      process.stderr.write("Authorized Pi execution could not initialize its MCP bridge.\\n");
      process.exit(1);
    }
  } else {
    await ensureStarted().catch(() => undefined);
  }

  const collectSessionDiscoveredDeferred = (
    ctx: { readonly sessionManager?: { readonly getBranch?: () => ReadonlyArray<unknown> } } | undefined,
    hasToolSearch: boolean,
  ): ReadonlyArray<string> => {
    if (!hasToolSearch || typeof ctx?.sessionManager?.getBranch !== "function") return [];
    const discovered = new Set<string>();
    const consider = (name: unknown) => {
      if (typeof name !== "string" || !name.startsWith(TOOL_PREFIX) || !allows(name)) return;
      const shortName = name.slice(TOOL_PREFIX.length);
      if (catalog.some((t) => t.name === shortName) && toolExposureFor(shortName, hasToolSearch) === "deferred") {
        discovered.add(name);
      }
    };
    try {
      for (const raw of ctx.sessionManager.getBranch()) {
        const msg = (raw as { readonly message?: { readonly role?: unknown; readonly toolName?: unknown; readonly content?: unknown; readonly details?: { readonly tools?: unknown } } })?.message;
        if ((raw as { readonly type?: unknown })?.type !== "message" || !msg) continue;
        consider(msg.toolName);
        if (msg.role === "toolResult" && msg.toolName === "tool_search" && Array.isArray(msg.details?.tools)) {
          for (const name of msg.details.tools) consider(name);
        }
        if (Array.isArray(msg.content)) {
          for (const b of msg.content) if ((b as { readonly type?: unknown })?.type === "toolCall") consider((b as { readonly name?: unknown }).name);
        }
      }
    } catch { /* Ignore unavailable session branch reads. */ }
    return [...discovered];
  };

  const reconcileDiscovery = (
    ctx: Pick<ExtensionContext, "model"> & {
      readonly sessionManager?: { readonly getBranch?: () => ReadonlyArray<unknown> };
    },
    branchChanged = false,
  ) => {
    if (!supportsExposure) return;
    ensureBridgeToolSearch();
    // A disabled or replaced search builtin cannot discover deferred tools; keep search-off
    // strictly limited to declared direct tools and never dump deferred tools on any model API.
    const hasToolSearch = hasTrustedToolSearch();
    const exposureChanged = discoveryEnabled !== hasToolSearch;
    discoveryEnabled = hasToolSearch;
    if (exposureChanged) registerTools();
    const directNames = catalog
      .filter((tool) => toolExposureFor(tool.name, hasToolSearch) === "direct")
      .map((tool) => TOOL_PREFIX + tool.name);
    const resumedDeferred = collectSessionDiscoveredDeferred(ctx, hasToolSearch);
    // CLI --tools seeds initialActiveToolNames before any tool_search call, so scrub all
    // non-direct MCP tools on initial session reconciliation while preserving searched ones later.
    const settledCatalog = catalog.length > 0 || serverDirectTools !== undefined;
    const restoreFromBranch = (!initialCatalogReconciled || branchChanged) && settledCatalog;
    if (settledCatalog) initialCatalogReconciled = true;
    const shouldStripTool = (toolName: string) => {
      if (bridgeOnly && (!allows(toolName) || !trustedHostTool(toolName))) return true;
      if (!toolName.startsWith(TOOL_PREFIX)) return false;
      if (!allows(toolName)) return true;
      if (!settledCatalog) return false;
      const exposure = toolExposureFor(toolName.slice(TOOL_PREFIX.length), hasToolSearch);
      return restoreFromBranch ? exposure !== "direct" : exposure === "hidden";
    };
    const required = [
      ...(hasToolSearch ? ["tool_search"] : []),
      ...directNames,
      ...resumedDeferred,
    ].filter((name) => !bridgeOnly || (allows(name) && trustedHostTool(name)));
    const current = pi.getActiveTools();
    const filtered = current.filter((name) => !shouldStripTool(name));
    const next = [...filtered];
    for (const name of required) {
      if (!next.includes(name)) next.push(name);
    }
    const changed =
      next.length !== current.length || next.some((name, index) => name !== current[index]);
    if (changed) pi.setActiveTools(next);
  };

  // Tree navigation restores its saved loadout after session_start.
  pi.on("session_tree", (_event, ctx) => reconcileDiscovery(ctx, true));
  pi.on("model_select", (_event, ctx) => reconcileDiscovery(ctx));
  pi.on("session_start", async (_event, ctx) => {
    try {
      await ensureStarted();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(\`exodus MCP unavailable: \${message}\`, "warning");
    }
    // Pi can start a different session in this process without a session_tree event.
    reconcileDiscovery(ctx, true);
  });

${SYSTEM_PROMPT_EXTENSION_SOURCE}
}
`;
