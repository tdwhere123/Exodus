import { DEFAULT_NO_PROJECT_TOOL_IDS, ToolId } from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { StartWorkerPayload } from "@exodus/contracts/work";
import { readExecutionSnapshot } from "../binding/executionSnapshots.ts";
import type { BotId, ProjectId, RunId } from "@exodus/contracts/protocol/identity";
import {
  canonicalizeToolId,
  HOST_TOOL_GROUPS,
  isNativeShellTool,
  NATIVE_SHELL_TOOLS,
} from "@exodus/provider-core/server/toolCeiling";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { hasExternalMcpGrant, type WorkerMcpAdmission } from "../../access/external-mcp/grants.ts";
import { hasRemoteWorkspaceReadGrant } from "../../access/project-grants/remoteHostGrantLookup.ts";
import {
  applyWorkerToolCeiling,
  projectWorkTools,
  workerProjectReadTools,
} from "../../access/policy/PolicyEngine.ts";
import { StartWorkerToolName, TOOL_SEARCH_NAME } from "../../access/tool-policy/toolCatalog.ts";
import { ServerSettingsService } from "../../host/settings/serverSettings.ts";
import { hasManagedSkillFiles } from "../../host/settings/managedSkillPackages.ts";

const mcp = (name: string) => ToolId.make(`mcp__exodus__${name}`);
const hostIds = (group: keyof typeof HOST_TOOL_GROUPS) => HOST_TOOL_GROUPS[group].names.map(mcp);
export const managedSkillFileTool = mcp(HOST_TOOL_GROUPS.skillFile.names[0]);
const externalMcpTools = hostIds("externalMcp");
export const permitsExternalMcp = (ids: ReadonlyArray<ToolId>) =>
  [...discoveryTools, ...externalMcpTools].every((id) => ids.includes(id));
const discoveryTools = [...DEFAULT_NO_PROJECT_TOOL_IDS, mcp(TOOL_SEARCH_NAME)];
const nativeFileToolIds = ["read", "write", "edit", "grep", "find", "ls"].map((id) =>
  ToolId.make(id),
);
export const nativeProjectToolIds = [
  ...nativeFileToolIds,
  ...NATIVE_SHELL_TOOLS.map((id) => ToolId.make(id)),
];
const presentationTools = hostIds("presentation");
const workerBaseMcpTools = hostIds("workerBase");
const eventLookupTools = hostIds("eventLookup");
const conversationTools = [
  ...hostIds("organize"),
  ...hostIds("personaWrites"),
  ...hostIds("history"),
  ...eventLookupTools,
  ...hostIds("conversationHosts"),
  ...hostIds("coreAttachment"),
];
const conversationProjectTools = [
  ...workerProjectReadTools,
  ...hostIds("conversationProject"),
  ...projectWorkTools,
];
const linkedEnvironmentTools = hostIds("linkedEnvironment");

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
  if (!worker || input.hasConversation === true) tools.push(...hostIds("richUi"));
  if (!worker) tools.push(...conversationTools);
  if (input.kind === "bot_main" || input.kind === "room_member") {
    tools.push(...hostIds("projectAccess"));
  }
  if (input.kind === "bot_main") {
    tools.push(...hostIds("mainOnly"));
    if (input.canContinueContext) tools.push(...hostIds("continueContext"));
    if (input.publicFeedRequested === true) tools.push(...hostIds("publicFeed"));
  }
  if (input.botId) {
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    if (
      sql &&
      !worker &&
      (yield* hasRemoteWorkspaceReadGrant(input.botId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.orElseSucceed(() => false),
      ))
    )
      tools.push(...hostIds("remoteRead"));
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
    tools.push(...hostIds("roomInvites"));
  if (input.kind === "room_member" && input.canReplyToRoomInviter === true)
    tools.push(...hostIds("roomReply"));
  if (input.kind === "bot_main" && input.isMainBot === true) {
    tools.push(...hostIds("mainAdmin"));
  }
  if (input.grantedProjectId === null && input.kind === "bot_main") {
    // A direct conversation may name an absolute project path without changing its cwd.
    tools.push(...nativeFileToolIds);
  }
  if (input.grantedProjectId !== null) {
    const shell = (yield* HostProcess.Platform) === "win32" ? "powershell" : "bash";
    tools.push(...nativeProjectToolIds.filter((id) => !isNativeShellTool(id) || id === shell));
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

type WorkerSender = { readonly caller: ExecutionCallerContext; readonly runId: RunId };
const denied = { _tag: "permission_denied" } as const;
const readWorkerParent = Effect.fn("FrozenToolAdmission.readWorkerParent")(function* ({
  caller,
  runId,
}: WorkerSender) {
  const parent = yield* readExecutionSnapshot({ runId }).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(denied) }),
  );
  return parent?.bindingId === caller.bindingId && parent.bindingGeneration === caller.generation
    ? parent
    : undefined;
});

// A parent can narrow its own ceiling, never grant a Worker access to newly installed tools.
export const resolveWorkerCeiling = Effect.fn("FrozenToolAdmission.worker")(function* (
  payload: StartWorkerPayload,
  sender?: WorkerSender,
) {
  const task = payload.externalMcp;
  const bound = sender ? yield* readWorkerParent(sender) : undefined;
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

// A projectless conversation can delegate work without access to a local
// workspace. The receiving Host still intersects the request with its grant.
export const resolveRemoteWorkerCeiling = Effect.fn("FrozenToolAdmission.remoteWorker")(function* (
  payload: StartWorkerPayload,
  remoteProjectId: ProjectId | null,
  sender?: WorkerSender,
) {
  if (payload.externalMcp) return yield* Effect.fail(denied);
  if (remoteProjectId === null) return [];
  const parent = sender ? yield* readWorkerParent(sender) : undefined;
  if (sender && !parent) return [];
  const permitted = parent?.allowedToolIds.map(canonicalizeToolId);
  const canDelegateProject =
    parent?.projectId === null && permitted?.includes(mcp(StartWorkerToolName));
  const requested = payload.allowedToolIds?.map(canonicalizeToolId);
  return nativeProjectToolIds.filter(
    (id) =>
      (!permitted || canDelegateProject || permitted.includes(id)) &&
      (!requested || requested.includes(id)),
  );
});
