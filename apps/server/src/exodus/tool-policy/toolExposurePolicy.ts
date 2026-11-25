import type { ProjectId } from "@exodus/contracts";
import type { ExecutionCallerContext } from "@exodus/contracts/exodus";
import { isExodusMcpToolAllowed } from "@exodus/provider-pi/server/toolCeiling";

export const TOOL_SEARCH_NAME = "tool_search";
export const EXODUS_DIRECT_TOOLS_HEADER = "x-exodus-direct-tools";

export type ToolExposureTier = "direct" | "deferred" | "forbidden";

export type PolicySessionKind = ExecutionCallerContext["kind"] | "native_thread" | "outside_client";

export type McpToolExposureMode = "deferred" | "catalog" | "direct" | "default";

export type ToolCategory =
  | "discovery"
  | "persona_self_write"
  | "bot_management"
  | "worker_dispatch"
  | "conversation_core"
  | "conversation_rich"
  | "conversation_attachment"
  | "appearance_and_environment"
  | "project_orchestration"
  | "project_repository"
  | "project_pull_request"
  | "project_issue"
  | "project_preview"
  | "project_device";

export interface ToolExposureSessionContext {
  readonly kind: PolicySessionKind;
  readonly projectId: ProjectId | null;
  readonly isMainBot: boolean;
  readonly hasActiveProjectGrant: boolean;
  readonly deferredToolSearchEnabled: boolean;
  readonly allowedToolIds: ReadonlySet<string> | undefined;
  readonly failClosed?: boolean;
}

export const NATIVE_DIRECT_TOOLS: ReadonlySet<string> = new Set([
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
]);

const TOOL_GROUPS: Readonly<Record<ToolCategory, ReadonlyArray<string>>> = {
  discovery: [TOOL_SEARCH_NAME],
  persona_self_write: ["update_self_agreement", "update_self_habits"],
  bot_management: ["exodus_create_bots"],
  worker_dispatch: ["exodus_start_worker"],
  conversation_core: [
    "send_to_user",
    "request_secret",
    "exodus_submit_output",
    "exodus_pending_request",
  ],
  conversation_rich: ["html_preview", "html_render", "exodus_ui"],
  conversation_attachment: [
    "exodus_attachment_prepare_upload",
    "exodus_attachment_discard",
    "exodus_thread_send_attachments",
  ],
  appearance_and_environment: [
    "exodus_theme_read",
    "exodus_theme_set",
    "exodus_environment_read",
    "exodus_environment_preferences_update",
  ],
  project_orchestration: [
    "orchestrator_capabilities",
    "delegate_task",
    "task_status",
    "task_cancel",
    "exodus_workflow_stop",
    "exodus_background_wait",
    "schedule_task",
    "list_scheduled_tasks",
    "delete_scheduled_task",
    "run_scheduled_task_now",
    "create_threads",
    "exodus_thread_list",
    "exodus_thread_read",
    "exodus_thread_update",
    "exodus_thread_send",
    "exodus_thread_wait",
    "exodus_thread_interrupt",
    "exodus_thread_launch",
    "exodus_thread_search",
    "exodus_thread_configure",
    "exodus_thread_transfer",
    "exodus_thread_organize",
    "exodus_queue",
    "exodus_environment_links",
    "exodus_environment_link",
    "exodus_environment_unlink",
    "exodus_workflow",
  ],
  project_repository: [
    "exodus_project_list",
    "exodus_project_read",
    "exodus_project_create",
    "exodus_project_update",
    "exodus_project_delete",
    "exodus_project_clone",
    "exodus_worktree_handoff",
    "exodus_worktree_status",
    "exodus_worktree_list",
  ],
  project_pull_request: [
    "link_pull_request",
    "link_pull_requests",
    "unlink_pull_request",
    "unlink_pull_requests",
    "list_thread_pull_requests",
    "watch_pull_request",
    "unwatch_pull_request",
    "write_pull_request_guides",
    "read_pull_request_guide",
    "pull_request_read",
    "pull_request_list",
    "pull_request_create",
    "pull_request_update",
    "pull_request_respond",
    "pull_request_review",
    "pull_request_merge",
    "ci_logs",
    "ci_rerun",
  ],
  project_issue: [
    "list_issues",
    "read_issue",
    "create_issue",
    "comment_on_issue",
    "set_issue_state",
    "link_issue",
    "unlink_issue",
    "list_thread_issues",
  ],
  project_preview: [
    "preview_status",
    "preview_open",
    "preview_dialog",
    "preview_navigate",
    "preview_resize",
    "preview_set_appearance",
    "preview_snapshot",
    "preview_act",
    "preview_evaluate",
    "preview_wait_for",
    "preview_recording_start",
    "preview_recording_stop",
    "exodus_preview_list",
    "exodus_preview_close",
  ],
  project_device: ["device_list", "device_open", "device_screenshot", "device_close"],
};

const TOOL_CATEGORY_BY_NAME: ReadonlyMap<string, ToolCategory> = new Map(
  (
    Object.entries(TOOL_GROUPS) as ReadonlyArray<readonly [ToolCategory, ReadonlyArray<string>]>
  ).flatMap(([category, names]) => names.map((name) => [name, category] as const)),
);

const PROJECT_SCOPED_CATEGORIES: ReadonlySet<ToolCategory> = new Set([
  "project_orchestration",
  "project_repository",
  "project_pull_request",
  "project_issue",
  "project_preview",
  "project_device",
]);

const PERSONA_BEARING_KINDS: ReadonlySet<PolicySessionKind> = new Set([
  "bot_main",
  "room_member",
  "bot_fork",
]);

export function classifyMcpToolCategory(toolName: string): ToolCategory | undefined {
  return TOOL_CATEGORY_BY_NAME.get(toolName);
}

export function isExodusExecutionKind(kind: PolicySessionKind): boolean {
  return PERSONA_BEARING_KINDS.has(kind) || kind === "ephemeral_worker";
}

export function parseMcpToolExposureMode(
  headerValue: string | ReadonlyArray<string> | undefined,
): McpToolExposureMode {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  switch (raw?.trim()) {
    case "deferred":
      return "deferred";
    case "catalog":
      return "catalog";
    case "direct":
      return "direct";
    default:
      return "default";
  }
}

export function resolvePolicyTier(
  session: ToolExposureSessionContext,
  toolName: string,
): ToolExposureTier {
  if (session.failClosed === true) return "forbidden";
  const category = TOOL_CATEGORY_BY_NAME.get(toolName);
  if (category === "discovery") {
    if (session.kind === "outside_client" || !session.deferredToolSearchEnabled) {
      return "forbidden";
    }
    if (
      session.allowedToolIds !== undefined &&
      !isExodusMcpToolAllowed(session.allowedToolIds, toolName)
    ) {
      return "forbidden";
    }
    return "direct";
  }
  if (
    session.allowedToolIds !== undefined &&
    !isExodusMcpToolAllowed(session.allowedToolIds, toolName)
  ) {
    return "forbidden";
  }
  if (category === "persona_self_write") {
    return PERSONA_BEARING_KINDS.has(session.kind) ? "direct" : "forbidden";
  }
  if (category === "bot_management") {
    return session.kind === "bot_main" && session.isMainBot ? "direct" : "forbidden";
  }
  if (category === "worker_dispatch") {
    if (!PERSONA_BEARING_KINDS.has(session.kind)) return "forbidden";
    return session.projectId === null || session.hasActiveProjectGrant ? "deferred" : "forbidden";
  }
  if (session.kind === "outside_client") return "direct";
  if (session.kind === "native_thread") {
    return NATIVE_DIRECT_TOOLS.has(toolName) ? "direct" : "deferred";
  }
  if (category === undefined) return "forbidden";
  if (session.kind === "ephemeral_worker" && toolName === "send_to_user") return "forbidden";
  if (category === "conversation_core") return "direct";
  if (
    category === "conversation_rich" ||
    category === "conversation_attachment" ||
    category === "appearance_and_environment"
  ) {
    return "deferred";
  }
  if (PROJECT_SCOPED_CATEGORIES.has(category)) {
    return session.projectId !== null && session.hasActiveProjectGrant ? "deferred" : "forbidden";
  }
  return "forbidden";
}

export function isToolCallableByPolicy(
  session: ToolExposureSessionContext,
  toolName: string,
): boolean {
  return resolvePolicyTier(session, toolName) !== "forbidden";
}

export function isToolSearchableByPolicy(
  session: ToolExposureSessionContext,
  toolName: string,
): boolean {
  return toolName !== TOOL_SEARCH_NAME && resolvePolicyTier(session, toolName) !== "forbidden";
}

export function isToolListedByPolicy(
  session: ToolExposureSessionContext,
  toolName: string,
  options: {
    readonly mode: McpToolExposureMode;
    readonly isDeferredLoaded: boolean;
  },
): boolean {
  const tier = resolvePolicyTier(session, toolName);
  if (tier === "forbidden") return false;
  if (toolName === TOOL_SEARCH_NAME) {
    return options.mode === "deferred";
  }
  switch (options.mode) {
    case "direct":
      return tier === "direct";
    case "deferred":
      return tier === "direct" || options.isDeferredLoaded;
    case "catalog":
      return true;
    case "default":
      return isExodusExecutionKind(session.kind) ? tier === "direct" : true;
  }
}

export function listDirectToolNamesForSession(
  session: ToolExposureSessionContext,
  toolNames: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return toolNames.filter(
    (name) => name !== TOOL_SEARCH_NAME && resolvePolicyTier(session, name) === "direct",
  );
}
