import {
  OrchestratorMcpEnvironmentLinkInput,
  OrchestratorMcpEnvironmentLinkResult,
  OrchestratorMcpEnvironmentLinksResult,
  OrchestratorMcpEnvironmentUnlinkInput,
  OrchestratorMcpEnvironmentUnlinkResult,
  OrchestratorMcpDelegateTaskResult,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  OrchestratorMcpTaskStatusInput,
  OrchestratorMcpThreadInterruptInput,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadListInput,
  OrchestratorMcpThreadListResult,
  OrchestratorMcpThreadReadInput,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadSendInput,
  OrchestratorMcpThreadSendResult,
  OrchestratorMcpThreadWaitInput,
  OrchestratorMcpThreadWaitResult,
  ThreadMetadataMcpUpdateInput,
  ThreadMetadataMcpUpdateResult,
} from "@exodus/contracts/protocol/mcp";
import { TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import {
  ExodusToolCategoryTag,
  ExodusToolExposureHintsTag,
} from "../../../../../access/tool-policy/toolExposurePolicy.ts";
import * as ThreadManagementService from "../../../../../execution/engine/threads/ThreadManagementService.ts";
import * as PeerForwarding from "../../../../../host/connection/peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../../../../host/connection/peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../../../host/connection/peer/PeerLinks.ts";
import * as RemoteDelegation from "../../../../../host/connection/peer/RemoteDelegation.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../../services/OrchestratorMcpService.ts";
import * as ThreadMetadataMcpService from "../../../services/ThreadMetadataMcpService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  OrchestratorMcpService.OrchestratorMcpService,
];
/** Listing this environment's links. */
const linkDependencies = [...dependencies, PeerForwarding.PeerForwarding];
/** Making and forgetting links. */
const linkingDependencies = [
  ...dependencies,
  PeerLinkRequests.PeerLinkRequests,
  PeerLinks.PeerLinks,
];
/** A send there may record a follow-up to a remote task. */
const sendDependencies = [...dependencies, RemoteDelegation.RemoteDelegation];
const threadMetadataDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ThreadMetadataMcpService.ThreadMetadataMcpService,
];

const TaskStatusTool = Tool.make("task_status", {
  description:
    "Read one background Worker or child task result. Do not call it on a running task before its completion wakes you. `workState`: working, waiting_for_children, result_available. A finished turn with live child work is not done. `summary`: final result. Reading it marks it delivered.",
  parameters: OrchestratorMcpTaskStatusInput,
  success: OrchestratorMcpDelegateTaskResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Get task status")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(ExodusToolExposureHintsTag, { nativeDirect: true })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BackgroundWaitTool = Tool.make("exodus_background_wait", {
  description:
    "Keep this thread in Working while background work runs. Pass its task ID once started. Not for work left running (dev server, watcher). `waiting=false` clears. Doesn't stop tasks.",
  parameters: Schema.Struct({
    taskIds: Schema.Array(TrimmedNonEmptyString).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(20),
    ),
    waiting: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    matched: Schema.Array(Schema.String),
    unmatched: Schema.Array(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Wait on background work")
  // Only marks which tasks keep the thread Working; Claude Plan mode blocks tools without this.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBackgroundWait);

const ThreadListTool = Tool.make("exodus_thread_list", {
  description:
    "List threads newest first, in one project or with `allProjects`. Page with `cursor`.",
  parameters: OrchestratorMcpThreadListInput,
  success: OrchestratorMcpThreadListResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List Exodus threads")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration");

const ThreadReadTool = Tool.make("exodus_thread_read", {
  description:
    "Read any thread by id. View `messages` (default) or `activity` (all items). Newest first; older: `beforePosition=earlierPosition`; from the start: `afterPosition=-1`, then `nextPosition`. Cut-off text: `itemId`, `textOffset=nextTextOffset`. Reading a child's final result marks it delivered. In your reply, name it as its `link` verbatim.",
  parameters: OrchestratorMcpThreadReadInput,
  success: OrchestratorMcpThreadReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read an Exodus thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration");

const ThreadUpdateTool = Tool.make("exodus_thread_update", {
  description:
    "Rename a thread (`action:'rename'` with `title`) or regenerate its title. Omit `threadId` for this thread. Workspace and branch cannot change here.",
  // Keeps the input's action/field check, which rebuilding the struct would drop.
  parameters: ThreadMetadataMcpUpdateInput.mapFields(
    Struct.assign({ environmentId: OrchestratorMcpEnvironmentTarget }),
    { unsafePreserveChecks: true },
  ),
  success: ThreadMetadataMcpUpdateResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: threadMetadataDependencies,
})
  .annotate(Tool.Title, "Update Exodus thread metadata")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(ExodusToolCategoryTag, "project_orchestration");

const ThreadSendTool = Tool.make("exodus_thread_send", {
  description:
    "Send a message to any thread. The target cannot run with broader modes than yours. `mode:'auto'` starts an idle thread, steers a running turn, or queues. `queue`: new turn. `steer`: mid-turn update. `restart`: request Stop and queue the message as the next turn. A send to a finished child thread starts a fresh task and returns its `taskId`. In your reply, name it as its `link` verbatim.",
  parameters: OrchestratorMcpThreadSendInput,
  success: OrchestratorMcpThreadSendResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: sendDependencies,
})
  .annotate(Tool.Title, "Send to an Exodus thread")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration");

const ThreadWaitTool = Tool.make("exodus_thread_wait", {
  description:
    "Wait for a thread's run to finish. No `runId`: latest. Idle: at once. On timeout, with `next` end your turn; without, call again.",
  parameters: OrchestratorMcpThreadWaitInput,
  success: OrchestratorMcpThreadWaitResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Wait for an Exodus thread")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration");

const ThreadInterruptTool = Tool.make("exodus_thread_interrupt", {
  description:
    "Interrupt a top-level thread's running turn. No `runId`: newest running turn. No effect when idle.",
  parameters: OrchestratorMcpThreadInterruptInput,
  success: OrchestratorMcpThreadInterruptResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Interrupt an Exodus thread")
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration");

const EnvironmentLinksTool = Tool.make("exodus_environment_links", {
  description:
    "List linked environments (the user's other machines) and whether each answers now. Pass one's `environmentId` to a tool to act there. Expired: link it again with `exodus_environment_link`.",
  success: OrchestratorMcpEnvironmentLinksResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: linkDependencies,
})
  .annotate(Tool.Title, "List linked environments")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileLinksOff);

const EnvironmentLinkTool = Tool.make("exodus_environment_link", {
  description:
    "Ask the user to link another machine, in a card. For a machine the user names that is not linked. Pass `hint` from their words, `environmentId` when one names it (already linked: returns `linked`), `url` only when the user gave an address. Returns `pending`; the outcome arrives as a message in this thread. Do not wait, poll, or call it again to check. Never ask for a pairing code in chat.",
  parameters: OrchestratorMcpEnvironmentLinkInput,
  success: OrchestratorMcpEnvironmentLinkResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: linkingDependencies,
})
  .annotate(Tool.Title, "Link another environment")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileLinksOff);

const EnvironmentUnlinkTool = Tool.make("exodus_environment_unlink", {
  description:
    "Forget a linked environment. Its session on that machine ends too when the machine answers.",
  parameters: OrchestratorMcpEnvironmentUnlinkInput,
  success: OrchestratorMcpEnvironmentUnlinkResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: linkingDependencies,
})
  .annotate(Tool.Title, "Forget a linked environment")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileLinksOff);

export const OrchestratorToolkit = Toolkit.make(
  TaskStatusTool,
  BackgroundWaitTool,
  ThreadListTool,
  ThreadReadTool,
  ThreadUpdateTool,
  ThreadSendTool,
  ThreadWaitTool,
  ThreadInterruptTool,
  EnvironmentLinksTool,
  EnvironmentLinkTool,
  EnvironmentUnlinkTool,
);
