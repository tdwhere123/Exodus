import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { CreateBotsToolName } from "@exodus/contracts/bot";
import { ToolId } from "@exodus/contracts/execution";
import type { BotId, BotProjectGrant, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  canonicalizeToolId,
  NATIVE_READ_TOOLS,
  NATIVE_SHELL_TOOLS,
} from "@exodus/provider-core/server/toolCeiling";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { readGrant } from "../../project-grants/ProjectGrants.ts";
import { FileDraftToolName } from "../../tool-policy/toolCatalog.ts";

const mcp = (name: string) => ToolId.make(`mcp__exodus__${name}`);

export const projectWorkTools = [
  mcp(FileDraftToolName),
  ...[
    "pull_request_create",
    "pull_request_update",
    "pull_request_respond",
    "pull_request_review",
    "pull_request_merge",
    "ci_rerun",
    "link_pull_request",
    "link_pull_requests",
    "unlink_pull_request",
    "unlink_pull_requests",
    "write_pull_request_guides",
    "create_issue",
    "comment_on_issue",
    "set_issue_state",
    "link_issue",
    "unlink_issue",
    "preview_open",
    "preview_dialog",
    "preview_navigate",
    "preview_resize",
    "preview_set_appearance",
    "preview_act",
    "preview_evaluate",
    "preview_wait_for",
    "preview_recording_start",
    "preview_recording_stop",
    "exodus_preview_close",
    "device_open",
    "device_close",
    "exodus_worktree_handoff",
  ].map(mcp),
];

export const workerProjectReadTools = [
  "pull_request_read",
  "pull_request_list",
  "ci_logs",
  "read_pull_request_guide",
  "list_issues",
  "read_issue",
  "preview_status",
  "preview_snapshot",
  "exodus_preview_list",
  "device_list",
  "device_screenshot",
  "exodus_worktree_status",
  "exodus_worktree_list",
  "exodus_project_list",
  "exodus_project_read",
].map(mcp);

const projectEdits = new Set<string>(["edit", "write", mcp(FileDraftToolName)]);
const projectExecution = new Set<string>([
  ...NATIVE_SHELL_TOOLS,
  ...projectWorkTools.filter((tool) => !projectEdits.has(tool)),
]);

const workerProjectReadOnlyTools = new Set(
  [...NATIVE_READ_TOOLS.map((id) => ToolId.make(id)), ...workerProjectReadTools].map(
    canonicalizeToolId,
  ),
);
const workerProjectWriteTools = new Set(
  ["write", "edit", ...NATIVE_SHELL_TOOLS].map((id) => canonicalizeToolId(ToolId.make(id))),
);

export function restrictProjectTools(tools: readonly ToolId[], grant: BotProjectGrant | undefined) {
  if (grant?.status !== "active") return [];
  const canEdit = grant.access === "work";
  const canExecute = grant.access === "work";
  return tools.filter((tool) => {
    const id = canonicalizeToolId(tool);
    if (projectEdits.has(id)) return canEdit;
    if (projectExecution.has(id)) return canExecute;
    return true;
  });
}

export function restrictLiveTools(
  frozen: readonly ToolId[],
  live: {
    readonly caller: ExecutionCallerContext;
    readonly isMain: number;
    readonly deletionBarrierAt: string | null;
  },
  grant: BotProjectGrant | undefined,
) {
  const tools =
    live.caller.projectId === null
      ? frozen.filter((id) => {
          const tool = canonicalizeToolId(id);
          // Candidate only; the native operation guard still authorizes the exact path.
          return (
            !workerProjectWriteTools.has(tool) ||
            (live.caller.kind === "bot_main" && (tool === "write" || tool === "edit"))
          );
        })
      : restrictProjectTools(frozen, grant);
  const createBotsId = canonicalizeToolId(CreateBotsToolName);
  if (!tools.some((id) => canonicalizeToolId(id) === createBotsId)) {
    return tools;
  }
  return live.isMain === 1 &&
    live.deletionBarrierAt === null &&
    live.caller.kind !== "ephemeral_worker"
    ? tools
    : tools.filter((id) => canonicalizeToolId(id) !== createBotsId);
}

const hasActiveWorkProjectGrant = Effect.fn("PolicyEngine.hasActiveWorkProjectGrant")(function* (
  botId: BotId,
  projectId: ProjectId,
) {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (sql === undefined) return false;
  const grant = yield* readGrant(botId, projectId).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.orElseSucceed(() => undefined),
  );
  return grant?.status === "active" && grant.access === "work";
});

/** Worker ceiling option 1: project-bound parents intersect strictly; projectless parents add read-only tools (plus writes and commands only on active "work" grant). */
export const applyWorkerToolCeiling = Effect.fn("PolicyEngine.applyWorkerToolCeiling")(
  function* (input: {
    readonly resolvedToolIds: ReadonlyArray<ToolId>;
    readonly parentAllowedToolIds: ReadonlyArray<ToolId> | undefined;
    readonly parentProjectId: ProjectId | null | undefined;
    readonly targetProjectId: ProjectId | null;
    readonly responsibleBotId: BotId;
  }) {
    const parentAllowed =
      input.parentAllowedToolIds && new Set(input.parentAllowedToolIds.map(canonicalizeToolId));
    const parentIsProjectlessForGrantedProject =
      input.parentProjectId === null && input.targetProjectId !== null;
    const allowProjectWriteTools =
      input.targetProjectId !== null &&
      (yield* hasActiveWorkProjectGrant(input.responsibleBotId, input.targetProjectId));
    return input.resolvedToolIds.filter((tool) => {
      const canonical = canonicalizeToolId(tool);
      // A Main can request a one-off edit. Its tool list is not a work grant for the Worker.
      if (workerProjectWriteTools.has(canonical)) {
        if (!allowProjectWriteTools) return false;
        if (parentIsProjectlessForGrantedProject) return true;
      }
      return (
        !parentAllowed ||
        parentAllowed.has(canonical) ||
        (parentIsProjectlessForGrantedProject && workerProjectReadOnlyTools.has(canonical))
      );
    });
  },
);
