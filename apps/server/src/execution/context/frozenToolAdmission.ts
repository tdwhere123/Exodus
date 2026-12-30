import {
  CreateBotsToolName,
  ListBotModelsToolName,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@exodus/contracts/bot";
import { BotHistoryToolNames } from "@exodus/contracts/conversation";
import { DEFAULT_NO_PROJECT_TOOL_IDS, ToolId } from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { StartWorkerPayload } from "@exodus/contracts/work";
import { publicFeedToolId, readExecutionSnapshot } from "../binding/executionSnapshots.ts";
import type { BotId, ProjectId, RunId } from "@exodus/contracts/protocol/identity";
import { canonicalizeToolId } from "@exodus/provider-core/server/toolCeiling";
import { HTML_RENDER_TOOL_NAME } from "@exodus/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { hasExternalMcpGrant, type WorkerMcpAdmission } from "../../access/external-mcp/grants.ts";
import {
  applyWorkerToolCeiling,
  projectWorkTools,
  workerProjectReadTools,
} from "../../access/policy/PolicyEngine.ts";
import {
  EventReadToolName,
  EventSearchToolName,
  ExtensionAssistantToolName,
  MatterToolName,
  ContinueContextToolName,
  ManagedSkillFileToolName,
  ExternalMcpToolsName,
  ExternalMcpCallName,
  OrganizeDocumentsToolName,
  HostsListToolName,
  RemoteWorkspaceReadToolName,
  RequestProjectAccessToolName,
  RoomInviteMemberToolName,
  RoomInviteRosterToolName,
  RoomReplyToInviterToolName,
  StartWorkerToolName,
  TOOL_SEARCH_NAME,
} from "../../access/tool-policy/toolCatalog.ts";
import { ServerSettingsService } from "../../host/settings/serverSettings.ts";
import { hasManagedSkillFiles } from "../../host/settings/managedSkillPackages.ts";

const mcp = (name: string) => ToolId.make(`mcp__exodus__${name}`);
export const managedSkillFileTool = mcp(ManagedSkillFileToolName);
const externalMcpTools = [mcp(ExternalMcpToolsName), mcp(ExternalMcpCallName)];
export const permitsExternalMcp = (ids: ReadonlyArray<ToolId>) =>
  [...discoveryTools, ...externalMcpTools].every((id) => ids.includes(id));
const discoveryTools = [...DEFAULT_NO_PROJECT_TOOL_IDS, mcp(TOOL_SEARCH_NAME)];
const nativeProjectTools = ["read", "write", "edit", "grep", "find", "ls", "bash"].map((id) =>
  ToolId.make(id),
);
const presentationTools = [mcp(HTML_RENDER_TOOL_NAME), mcp("html_preview")];
const workerBaseMcpTools = [mcp("request_secret"), mcp("exodus_submit_output")];
const conversationCoreAndAttachmentTools = [
  mcp("send_to_user"),
  mcp("exodus_pending_request"),
  mcp("exodus_attachment_prepare_upload"),
  mcp("exodus_attachment_discard"),
  mcp("exodus_thread_send_attachments"),
  mcp("exodus_theme_read"),
  mcp("exodus_theme_set"),
  mcp("exodus_environment_read"),
  mcp("exodus_environment_preferences_update"),
];
const eventLookupTools = [mcp(EventSearchToolName), mcp(EventReadToolName)];
const conversationTools = [
  mcp(OrganizeDocumentsToolName),
  mcp(UpdateSelfAgreementToolName),
  mcp(UpdateSelfHabitsToolName),
  ...BotHistoryToolNames.map(mcp),
  ...eventLookupTools,
  mcp(StartWorkerToolName),
  mcp(HostsListToolName),
  mcp(RemoteWorkspaceReadToolName),
  ...conversationCoreAndAttachmentTools,
];
const conversationProjectTools = [
  ...workerProjectReadTools,
  mcp("list_thread_pull_requests"),
  mcp("list_thread_issues"),
  ...projectWorkTools,
];
const linkedEnvironmentTools = [
  mcp("exodus_environment_links"),
  mcp("exodus_environment_link"),
  mcp("exodus_environment_unlink"),
];

export const resolveFrozenToolIds = Effect.fn("FrozenToolAdmission.resolve")(function* (input: {
  readonly kind: ExecutionCallerContext["kind"];
  /** Only pass a project after checking its grant at the trusted admission entry. */
  readonly grantedProjectId: ProjectId | null;
  readonly botId?: BotId;
  readonly isMainBot?: boolean;
  readonly canContinueContext?: boolean;
  readonly publicFeedRequested?: boolean;
  readonly isHumanRoomCoordinator?: boolean;
  readonly canReplyToRoomInviter?: boolean;
  readonly hasConversation?: boolean;
  readonly workerMcp?: WorkerMcpAdmission;
  readonly requestedToolIds?: ReadonlyArray<ToolId> | undefined;
}) {
  // task_status stays out of this set. systemWakeSnapshot is the only writer that adds it.
  const worker = input.kind === "ephemeral_worker";
  const tools = [...discoveryTools, ...presentationTools, ...workerBaseMcpTools];
  if (!worker || input.hasConversation === true) tools.push(mcp("exodus_ui"));
  if (!worker) tools.push(...conversationTools);
  if (input.kind === "bot_main" || input.kind === "room_member") {
    tools.push(mcp(RequestProjectAccessToolName));
  }
  if (input.kind === "bot_main") {
    tools.push(mcp(ExtensionAssistantToolName), mcp(MatterToolName));
    if (input.canContinueContext) tools.push(mcp(ContinueContextToolName));
    if (input.publicFeedRequested === true) tools.push(publicFeedToolId);
  }
  if (input.botId) {
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    if (
      sql &&
      (yield* hasManagedSkillFiles(sql, input.botId).pipe(Effect.orElseSucceed(() => false)))
    )
      tools.push(managedSkillFileTool);
    if (
      sql &&
      (!worker || input.workerMcp !== undefined) &&
      (yield* hasExternalMcpGrant(sql, input.botId, input.workerMcp, input.grantedProjectId))
    ) {
      tools.push(...externalMcpTools);
    }
  }
  if (input.kind === "room_member" && input.isHumanRoomCoordinator === true)
    tools.push(mcp(RoomInviteRosterToolName), mcp(RoomInviteMemberToolName));
  if (input.kind === "room_member" && input.canReplyToRoomInviter === true)
    tools.push(mcp(RoomReplyToInviterToolName));
  if (input.kind === "bot_main" && input.isMainBot === true) {
    tools.push(mcp(CreateBotsToolName), mcp(ListBotModelsToolName));
  }
  if (input.grantedProjectId === null && input.kind === "bot_main") {
    // A direct conversation may name an absolute project path without changing its cwd.
    tools.push(...nativeProjectTools.filter((id) => id !== "bash"));
  }
  if (input.grantedProjectId !== null) {
    tools.push(...nativeProjectTools);
    if (worker) {
      tools.push(...workerProjectReadTools);
    } else {
      tools.push(...conversationProjectTools);
      const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
      const linksEnabled = yield* (
        settings?.getSettings.pipe(
          Effect.map((current) => current.linkedEnvironmentsEnabled),
          Effect.orElseSucceed(() => false),
        ) ?? Effect.succeed(false)
      );
      if (linksEnabled) tools.push(...linkedEnvironmentTools);
    }
  }
  const requested = input.requestedToolIds?.map(canonicalizeToolId);
  return requested === undefined ? tools : tools.filter((tool) => requested.includes(tool));
});

// A parent can narrow its own ceiling, never grant a Worker access to newly installed tools.
export const resolveWorkerCeiling = Effect.fn("FrozenToolAdmission.worker")(function* (
  payload: StartWorkerPayload,
  sender?: { readonly caller: ExecutionCallerContext; readonly runId: RunId },
) {
  const task = payload.externalMcp;
  const denied = { _tag: "permission_denied" } as const;
  const parent = sender
    ? yield* readExecutionSnapshot({ runId: sender.runId }).pipe(
        Effect.catchTags({ SchemaError: () => Effect.fail(denied) }),
      )
    : undefined;
  const bound =
    parent &&
    sender &&
    parent.bindingId === sender.caller.bindingId &&
    parent.bindingGeneration === sender.caller.generation
      ? parent
      : undefined;
  if (task && sender && (!bound || !permitsExternalMcp(bound.allowedToolIds)))
    return yield* Effect.fail(denied);
  const mode =
    payload.origin.initiator.kind === "bot" ? ("delegated" as const) : ("automation" as const);
  const resolvedToolIds = yield* resolveFrozenToolIds({
    kind: "ephemeral_worker",
    botId: payload.responsibleBotId,
    grantedProjectId: payload.projectId,
    hasConversation: payload.origin.conversationId !== null,
    requestedToolIds: payload.allowedToolIds,
    ...(task ? { workerMcp: { mode, task } } : {}),
  });
  const baseAllowedToolIds = yield* applyWorkerToolCeiling({
    resolvedToolIds,
    parentAllowedToolIds: bound?.allowedToolIds,
    parentProjectId: bound?.projectId,
    targetProjectId: payload.projectId,
    responsibleBotId: payload.responsibleBotId,
  });
  const allowedToolIds =
    payload.origin.initiator.kind === "automation" && sender === undefined
      ? [
          ...baseAllowedToolIds,
          ...eventLookupTools.filter((tool) => !baseAllowedToolIds.includes(tool)),
        ]
      : baseAllowedToolIds;
  if (task && !permitsExternalMcp(allowedToolIds)) return yield* Effect.fail(denied);
  return {
    senderSkills: bound?.allowedSkillIds ?? [],
    senderSkillVersions: bound?.managedSkillVersions ?? {},
    allowedToolIds,
  };
});
