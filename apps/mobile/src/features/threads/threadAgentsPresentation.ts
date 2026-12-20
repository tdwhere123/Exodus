import { resolveLinkedThreadOpen } from "@exodus/client-runtime/host/connection";
import {
  formatSubagentDisplayTitle,
  subagentDetailPreview,
} from "@exodus/client-runtime/execution";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
} from "@exodus/contracts/execution";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

const PROMPT_TITLE_LIMIT = 80;

export type SubagentRowTone = "working" | "completed" | "failed" | "stopped";

export interface SubagentRowPresentation {
  readonly title: string;
  readonly detail: string | null;
  readonly statusLabel: string;
  readonly tone: SubagentRowTone;
  readonly live: boolean;
  readonly canOpenThread: boolean;
  /** The linked environment the task runs in, when it runs in one. */
  readonly runsOn: string | null;
}

export interface SubagentThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Set when the thread is read through the environment that links to it, not opened there. */
  readonly linked?: { readonly viaEnvironmentId: EnvironmentId; readonly label: string };
}

/**
 * Where an agent's thread opens: here, in the linked environment that runs it when this app is
 * connected there, or read-only through this environment's link. Once the link is gone a saved
 * environment opens in place, where the app can reconnect to it; with neither, the read-only view
 * says what to link again. Null when there is no thread.
 */
export function subagentThreadTarget(
  subagent: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">,
  environmentId: EnvironmentId,
  ownConnection: (environmentId: EnvironmentId) => { readonly connected: boolean } | undefined,
  /** Whether `environmentId` still holds a link to the given environment. */
  isLinked: (environmentId: EnvironmentId) => boolean,
): SubagentThreadTarget | null {
  if (subagent.childThreadId !== null) {
    return { environmentId, threadId: subagent.childThreadId };
  }
  const remote = subagent.remoteChild;
  if (remote === undefined) return null;
  const target = { environmentId: remote.environmentId, threadId: remote.threadId };
  const open = resolveLinkedThreadOpen({
    environmentId: remote.environmentId,
    viaEnvironmentId: environmentId,
    own: ownConnection(remote.environmentId),
    linked: isLinked(remote.environmentId),
  });
  return open === "direct"
    ? target
    : { ...target, linked: { viaEnvironmentId: environmentId, label: remote.label } };
}

function rowTitle(
  subagent: Pick<OrchestrationV2Subagent, "title" | "prompt">,
  resolve: MessageResolver,
): string {
  const title = subagent.title?.trim();
  if (title) return formatSubagentDisplayTitle(title);
  const prompt = subagent.prompt.trim();
  if (prompt.length === 0) return resolve(msg("Subagent"));
  if (prompt.length <= PROMPT_TITLE_LIMIT) return prompt;
  let end = PROMPT_TITLE_LIMIT - 3;
  if ((prompt.codePointAt(end - 1) ?? 0) > 0xffff) end--;
  return prompt.slice(0, end) + "...";
}

function rowTone(status: OrchestrationV2Subagent["status"]): SubagentRowTone {
  if (isOrchestrationV2WorkActive(status)) return "working";
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return "stopped";
}

function rowStatusLabel(
  status: OrchestrationV2Subagent["status"],
  resolve: MessageResolver,
): string {
  switch (status) {
    case "pending":
    case "running":
      return resolve(msg("Working", { $context: "agent status" }));
    case "waiting":
      return resolve(msg("Waiting", { $context: "agent status" }));
    case "idle":
      return resolve(msg("Idle", { $context: "agent status" }));
    case "completed":
      return resolve(msg("Completed", { $context: "agent status" }));
    case "failed":
      return resolve(msg("Failed", { $context: "agent status" }));
    case "cancelled":
      return resolve(msg("Cancelled", { $context: "agent status" }));
    case "interrupted":
      return resolve(msg("Interrupted", { $context: "agent status" }));
  }
}

export function resolveSubagentRowPresentation(
  subagent: Pick<
    OrchestrationV2Subagent,
    "title" | "prompt" | "status" | "progress" | "result" | "childThreadId" | "remoteChild"
  >,
  canOpenRemote = false,
  resolve: MessageResolver = m,
): SubagentRowPresentation {
  const live = isOrchestrationV2WorkActive(subagent.status);
  return {
    title: rowTitle(subagent, resolve),
    detail: subagentDetailPreview(subagent),
    statusLabel: rowStatusLabel(subagent.status, resolve),
    tone: rowTone(subagent.status),
    live,
    canOpenThread:
      subagent.childThreadId !== null || (subagent.remoteChild !== undefined && canOpenRemote),
    runsOn: subagent.remoteChild?.label ?? null,
  };
}

export function resolveSubagentStopTarget(
  subagent: Pick<
    OrchestrationV2Subagent,
    "id" | "threadId" | "childThreadId" | "status" | "origin"
  >,
) {
  if (!isOrchestrationV2WorkActive(subagent.status)) return null;
  if (subagent.origin === "app_owned" && subagent.childThreadId !== null) {
    return {
      kind: "subagent" as const,
      input: { threadId: subagent.threadId, subagentId: subagent.id },
    };
  }
  return null;
}
