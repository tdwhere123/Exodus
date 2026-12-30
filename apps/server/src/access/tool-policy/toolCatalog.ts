import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const TOOL_SEARCH_NAME = "tool_search";
export const RoomInviteMemberToolName = "exodus_room_invite_member";
export const RoomInviteRosterToolName = "exodus_room_invite_recipients";
export const RoomReplyToInviterToolName = "exodus_room_reply_to_inviter";
export const StartWorkerToolName = "exodus_start_worker";
export const RequestProjectAccessToolName = "exodus_request_project_access";
export const ExtensionAssistantToolName = "exodus_extensions";
export const PublicFeedToolName = "exodus_follow_public_feed";
export const ContinueContextToolName = "exodus_continue_context";
export const MatterToolName = "exodus_matters";
export { ManagedSkillFileToolName } from "@exodus/contracts/bot";
export const ExternalMcpToolsName = "exodus_mcp_tools";
export const ExternalMcpCallName = "exodus_mcp_call";
export const OrganizeDocumentsToolName = "exodus_organize_documents";
export { EventSearchToolName, EventReadToolName } from "@exodus/contracts/observation";
export const FileDraftToolName = "exodus_file_draft";
export const HostsListToolName = "exodus_hosts_list";
export const RemoteWorkspaceReadToolName = "exodus_remote_workspace_read";
export const RemoteWorkspaceInspectToolName = "exodus_remote_workspace_inspect";
export const RemoteWorkerAcceptToolName = "exodus_remote_worker_accept";
export const RemoteWorkerStatusToolName = "exodus_remote_worker_status";
export const RemoteWorkerStopToolName = "exodus_remote_worker_stop";
export const RemoteWorkerAnswerToolName = "exodus_remote_worker_answer";
export const EXODUS_DIRECT_TOOLS_HEADER = "x-exodus-direct-tools";

export const EXODUS_TOOL_CATEGORIES = [
  "discovery",
  "persona_self_write",
  "bot_management",
  "worker_dispatch",
  "conversation_core",
  "conversation_history",
  "conversation_rich",
  "conversation_attachment",
  "appearance_and_environment",
  "project_orchestration",
  "project_repository",
  "project_pull_request",
  "project_issue",
  "project_preview",
  "project_device",
] as const;

export type ExodusToolCategory = (typeof EXODUS_TOOL_CATEGORIES)[number];

export interface ExodusToolExposureHints {
  /** Legacy non-Exodus threads receive these tools directly instead of behind tool_search. */
  readonly nativeDirect?: boolean;
  /** Whether ephemeral Workers are allowed to invoke this tool when otherwise permitted. */
  readonly allowEphemeralWorker?: boolean;
}

export class ExodusToolCategoryTag extends Context.Service<
  ExodusToolCategoryTag,
  ExodusToolCategory
>()("@exodus/server/access/tool-policy/toolCatalog/ExodusToolCategoryTag") {}

export class ExodusToolExposureHintsTag extends Context.Service<
  ExodusToolExposureHintsTag,
  ExodusToolExposureHints
>()("@exodus/server/access/tool-policy/toolCatalog/ExodusToolExposureHintsTag") {}

export interface ExodusToolRegistrationDescriptor {
  readonly name: string;
  readonly description?: string | undefined;
  readonly annotations: Context.Context<never>;
}

export interface ExodusToolCatalogEntry {
  readonly name: string;
  readonly description: string;
  readonly category: ExodusToolCategory;
  readonly nativeDirect: boolean;
  readonly allowEphemeralWorker: boolean;
}

export interface ExodusToolCatalog {
  readonly entries: ReadonlyArray<ExodusToolCatalogEntry>;
  readonly byName: ReadonlyMap<string, ExodusToolCatalogEntry>;
}

export class ToolCatalogValidationError extends Schema.TaggedError<
  ToolCatalogValidationError,
  { readonly brand: unique symbol }
>()("ToolCatalogValidationError", {
  code: Schema.Literals([
    "invalid_tool_id",
    "missing_category",
    "invalid_category",
    "duplicate_tool_id",
  ]),
  toolName: Schema.String,
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const VALID_EXODUS_TOOL_CATEGORIES: ReadonlySet<string> = new Set(EXODUS_TOOL_CATEGORIES);

export function isValidExodusToolCategory(value: unknown): value is ExodusToolCategory {
  return typeof value === "string" && VALID_EXODUS_TOOL_CATEGORIES.has(value);
}

export function readDeclaredExodusToolCategory(
  annotations: Context.Context<never>,
): ExodusToolCategory | undefined {
  const category = Context.getOrUndefined(annotations, ExodusToolCategoryTag);
  return isValidExodusToolCategory(category) ? category : undefined;
}

export function validateToolCatalogEntry(
  existingToolNames: ReadonlySet<string>,
  descriptor: ExodusToolRegistrationDescriptor,
): ExodusToolCatalogEntry {
  if (descriptor.name.trim().length === 0) {
    throw new ToolCatalogValidationError({
      code: "invalid_tool_id",
      toolName: descriptor.name,
      detail: "MCP tool registration requires a non-empty tool ID.",
    });
  }
  if (existingToolNames.has(descriptor.name)) {
    throw new ToolCatalogValidationError({
      code: "duplicate_tool_id",
      toolName: descriptor.name,
      detail: `Duplicate MCP tool ID "${descriptor.name}" is already registered.`,
    });
  }
  const declaredCategory: unknown = Context.getOrUndefined(
    descriptor.annotations,
    ExodusToolCategoryTag,
  );
  if (declaredCategory === undefined) {
    throw new ToolCatalogValidationError({
      code: "missing_category",
      toolName: descriptor.name,
      detail: `MCP tool "${descriptor.name}" is missing a required ExodusToolCategory annotation.`,
    });
  }
  if (!isValidExodusToolCategory(declaredCategory)) {
    throw new ToolCatalogValidationError({
      code: "invalid_category",
      toolName: descriptor.name,
      detail: `MCP tool "${descriptor.name}" declared invalid ExodusToolCategory "${String(declaredCategory)}".`,
    });
  }
  const hints = Context.getOrUndefined(descriptor.annotations, ExodusToolExposureHintsTag);
  return {
    name: descriptor.name,
    description: descriptor.description ?? "",
    category: declaredCategory,
    nativeDirect: hints?.nativeDirect === true,
    allowEphemeralWorker: hints?.allowEphemeralWorker ?? true,
  };
}

export function buildToolCatalog(
  descriptors: Iterable<ExodusToolRegistrationDescriptor>,
): ExodusToolCatalog {
  const seenNames = new Set<string>();
  const entries: Array<ExodusToolCatalogEntry> = [];
  const byName = new Map<string, ExodusToolCatalogEntry>();
  for (const descriptor of descriptors) {
    const entry = validateToolCatalogEntry(seenNames, descriptor);
    seenNames.add(entry.name);
    entries.push(entry);
    byName.set(entry.name, entry);
  }
  return { entries, byName };
}

const isToolCatalogValidationError = Schema.is(ToolCatalogValidationError);

export function validateToolCatalog(
  descriptors: Iterable<ExodusToolRegistrationDescriptor>,
): Effect.Effect<ExodusToolCatalog, ToolCatalogValidationError> {
  return Effect.try({
    try: () => buildToolCatalog(descriptors),
    catch: (error) =>
      isToolCatalogValidationError(error)
        ? error
        : new ToolCatalogValidationError({
            code: "invalid_tool_id",
            toolName: "",
            detail: error instanceof Error ? error.message : String(error),
          }),
  });
}

export function getCatalogToolCategory(
  catalog: ExodusToolCatalog,
  toolName: string,
): ExodusToolCategory | undefined {
  return catalog.byName.get(toolName)?.category;
}
