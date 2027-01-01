import { AuthAccessWriteScope, AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { useEnvironmentScope } from "~/environments/access";
import { useAtomValue } from "@effect/atom-react";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  derivePendingThreadRequests,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@exodus/client-runtime/execution";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import {
  selectThreadBindingIndex,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  activityFeedItems,
  pendingAttentionItems,
  type PendingAttentionItem,
  type ThreadAttentionInput,
} from "@exodus/client-runtime/work";
import type {
  ExecutionRuntimeRequest,
  ExecutionThreadShell,
  ProviderApprovalDecision,
} from "@exodus/contracts/execution";
import type { EnvironmentId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";

import type { InboxActivityEntry, InboxObservedKind } from "~/domains/work/inbox/inboxTypes";
import { dispatchOrchestrationCommand } from "~/environments/access";
import {
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/environments/exodus";
import { environmentShell } from "~/environments/shell";
import { environmentThreadDetails } from "~/environments/threads";
import { randomUUID } from "~/host/identity/clientIds";
import { useAtomCommand } from "~/rpc/atomHooks";
import {
  buildMobileApprovalDispatch,
  canApproveMobilePendingItem,
  resolveMobileAutomationApproval,
  type MobileApprovalTurnItemInput,
} from "./mobileApprovals";
import { resolveBoundProjectName } from "./mobileProjections";
import type {
  MobileAutomationGrantOption,
  MobilePendingCard,
  MobileChatTimelineItem,
  MobileRunningTask,
} from "./mobileState";

const MOBILE_ATTENTION_DOMAIN_FIELDS = [
  "bots",
  "bindings",
  "conversations",
  "forks",
  "rooms",
  "roomMembers",
  "projectGrantRequests",
  "workItems",
  "workAttempts",
  "workDeliveries",
  "automationReports",
] as const;

const MOBILE_ATTENTION_OBSERVATION_FIELDS = [
  "subscriptions",
  "cursors",
  "coverageIntervals",
  "events",
  "correlations",
  "rules",
  "deliveries",
  "automationGrants",
] as const;

const IDLE_SHELL_ATOM = Atom.make(null);

const attentionThreadDetailsAtom = Atom.family((key: string) => {
  const [environmentId, ...threadIds] = JSON.parse(key) as [EnvironmentId, ...ThreadId[]];
  return Atom.make((get) =>
    threadIds.map((threadId) => {
      const ref = { environmentId, threadId };
      const status = get(environmentThreadDetails.statusAtom(ref));
      return status === "live"
        ? (get(environmentThreadDetails.quietThreadAtom(ref))?.projection ?? null)
        : null;
    }),
  ).pipe(Atom.setIdleTTL(0));
});

const NO_ATTENTION_DETAILS_ATOM = Atom.make<
  ReadonlyArray<Parameters<typeof derivePendingThreadRequests>[0] | null>
>([]);

export interface MobileAttentionThreadEntry extends ThreadAttentionInput {
  readonly approvals: readonly ThreadPendingApproval[];
  readonly userInputs: readonly ThreadPendingUserInput[];
  readonly runtimeRequests: readonly ExecutionRuntimeRequest[];
  readonly turnItems: ReadonlyArray<Pick<MobileApprovalTurnItemInput, "requestId" | "status">>;
}

function buildMobileAttentionThread(
  shellThread: Pick<ExecutionThreadShell, "id" | "title" | "updatedAt" | "pendingRuntimeRequest">,
  detail: Parameters<typeof derivePendingThreadRequests>[0] & {
    readonly runtimeRequests: readonly ExecutionRuntimeRequest[];
  },
): MobileAttentionThreadEntry {
  const { approvals, userInputs } = derivePendingThreadRequests(detail);
  const summary = shellThread.pendingRuntimeRequest;
  let pendingCard = null;
  const approvalTurnItems: Array<Pick<MobileApprovalTurnItemInput, "requestId" | "status">> = [];
  for (const item of detail.turnItems) {
    if (item.type === "approval_request") {
      approvalTurnItems.push({ requestId: item.requestId, status: item.status });
    } else if (
      summary?.userOnly &&
      String(summary.id) === item.id &&
      item.nodeId !== null &&
      ((item.type === "secret_request" && item.secretStatus === "pending") ||
        (item.type === "link_request" && item.linkStatus === "pending"))
    ) {
      pendingCard = summary;
    }
  }

  return {
    id: shellThread.id,
    title: shellThread.title,
    updatedAt: DateTime.formatIso(shellThread.updatedAt),
    source: { pendingRuntimeRequest: pendingCard },
    runtimeRequests: detail.runtimeRequests,
    approvals,
    userInputs,
    turnItems: approvalTurnItems,
  };
}

function resolveObservedKind(sourceKind: string | undefined): InboxObservedKind | undefined {
  if (!sourceKind) return undefined;
  const lower = sourceKind.toLowerCase();
  if (lower.includes("imap")) return "imap";
  if (lower.includes("mail") || lower.includes("gmail")) return "gmail";
  if (lower.includes("pr") || lower.includes("github") || lower.includes("pull")) {
    return "pull-request";
  }
  if (lower.includes("issue")) return "issue";
  if (lower.includes("calendar")) return "calendar";
  if (lower.includes("rss") || lower.includes("feed")) return "rss";
  return "environment";
}

export interface MobileAttentionLabels {
  readonly justNow: string;
  readonly allow: string;
  readonly running: string;
  readonly workspaceTask: string;
  readonly fallbackSource: string;
}

/**
 * Pure cross-Bot / cross-Room attention projection backed by @exodus/client-runtime/work.
 * Collects pending items across ALL valid active threads (Main, Fork, Room members, Workers).
 */
export function projectMobileAttention(input: {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
  readonly threads: readonly MobileAttentionThreadEntry[];
  readonly projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly title: string;
    readonly isScratch?: boolean | undefined;
  }>;
  readonly labels: MobileAttentionLabels;
  readonly canDecideHostGrants?: boolean;
}) {
  const bindingByThread = selectThreadBindingIndex(input.domainState);
  const threadsById = new Map(input.threads.map((thread) => [thread.id, thread]));

  const rawPendingAttention = pendingAttentionItems({
    domainState: input.domainState,
    observationState: input.observationState,
    threads: input.threads,
  }).filter((item) => item.kind !== "host_grant_required" || input.canDecideHostGrants);

  const pendingCards: readonly MobilePendingCard[] = rawPendingAttention.map((item) => {
    const bot = item.botId ? selectBotById(input.domainState, item.botId) : null;
    const binding = item.threadId ? bindingByThread.get(item.threadId) : undefined;
    const conversationId =
      item.target.kind === "conversation"
        ? item.target.conversationId
        : (binding?.conversationId ?? null);
    const conversation = conversationId
      ? input.domainState.conversations[conversationId]
      : undefined;
    const roomId = conversation?.kind === "room" ? conversation.roomId : null;
    const room = roomId ? input.domainState.rooms[roomId] : undefined;
    const itemProjectName = resolveBoundProjectName(item.projectId, input.projects);

    const sourceParts = [room?.name ?? bot?.name ?? null, itemProjectName].filter(
      (part): part is string => Boolean(part),
    );
    const sourceLabel =
      sourceParts.length > 0 ? sourceParts.join(" · ") : input.labels.fallbackSource;

    const projectRequest = item.projectGrantRequestId
      ? input.domainState.projectGrantRequests[item.projectGrantRequestId]
      : undefined;
    const summaryText = projectRequest
      ? [
          projectRequest.requestedWorkspaceRoot ?? itemProjectName ?? item.detail,
          projectRequest.reason,
        ]
          .filter(Boolean)
          .join("\n")
      : (item.detail ?? item.title);
    const [firstLine, ...restLines] = summaryText.split("\n");
    const automationContext =
      item.kind === "automation_approval"
        ? resolveMobileAutomationApproval(item, input.observationState)
        : null;
    const itemThread = item.threadId ? threadsById.get(item.threadId) : undefined;
    const canApprove = canApproveMobilePendingItem(
      item,
      input.observationState,
      itemThread?.approvals ?? [],
      item.threadId,
    );

    return {
      id: item.runtimeRequestId ?? item.id,
      botId: bot?.botId ?? null,
      roomId,
      conversationId,
      botName: room?.name ?? bot?.name ?? sourceLabel,
      botAvatar: bot?.avatar ?? null,
      sourceLabel,
      timestampLabel: item.occurredAt ? item.occurredAt.slice(11, 16) : input.labels.justNow,
      title: projectRequest ? item.title : firstLine?.trim() || item.title,
      body: projectRequest ? summaryText : restLines.join(" ").trim() || summaryText,
      ...(projectRequest
        ? {
            grantKind: projectRequest.requestedAccess ?? "read",
            allowOnce:
              !!projectRequest.operation &&
              !projectRequest.approvalScope &&
              projectRequest.projectId !== null &&
              projectRequest.requestedAccess === "work",
          }
        : item.kind === "host_grant_required"
          ? { grantKind: "host" as const }
          : {}),
      pathSummary: null,
      canApprove,
      canDeny: item.kind === "automation_approval" ? automationContext !== null : canApprove,
      ...(automationContext
        ? {
            automationGrants: automationContext.grants.map((grant) => ({
              grantId: grant.grantId,
              revision: grant.revision,
            })),
          }
        : {}),
      canDismiss: true,
      primaryActionLabel: input.labels.allow,
      hasDiff: item.kind === "runtime_approval",
    };
  });

  const runningTasks: readonly MobileRunningTask[] = Object.values(input.domainState.workItems)
    .filter((item) => item.status === "running" || item.status === "open")
    .map((item) => {
      const bot = item.responsibleBotId
        ? selectBotById(input.domainState, item.responsibleBotId)
        : null;
      return {
        id: item.workItemId,
        botId: bot?.botId ?? null,
        botName: bot?.name ?? input.labels.workspaceTask,
        botAvatar: bot?.avatar ?? null,
        statusLabel: input.labels.running,
        elapsedLabel: item.updatedAt.slice(11, 16),
        title: item.goal,
      };
    });

  const rawActivityFeed = activityFeedItems({
    domainState: input.domainState,
    observationState: input.observationState,
    limit: 40,
  });

  const activityEntries: readonly InboxActivityEntry[] = rawActivityFeed.map((entry) => {
    const sub = entry.subscriptionId
      ? input.observationState.subscriptions[entry.subscriptionId]
      : undefined;
    const sourceKind = sub?.sourceKind;
    const kind = resolveObservedKind(sourceKind);
    const scope = entry.subscriptionId ?? sourceKind ?? entry.id;
    const label = sourceKind ?? input.labels.fallbackSource;
    return {
      id: entry.id,
      summary: entry.title,
      sourceLabel: label,
      timestampLabel: entry.occurredAt ? entry.occurredAt.slice(11, 16) : "",
      ...(kind
        ? {
            observedSource: {
              kind,
              scope,
              label,
            },
          }
        : {}),
    };
  });

  return {
    rawPendingAttention,
    pendingCards,
    runningTasks,
    activityEntries,
  };
}

export function useMobileAttentionData(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly title: string;
    readonly isScratch?: boolean | undefined;
  }>;
}) {
  const gt = useGT();
  const domain = useExodusDomainProjection(input.environmentId, MOBILE_ATTENTION_DOMAIN_FIELDS);
  const observation = useExodusObservationProjection(
    input.environmentId,
    undefined,
    MOBILE_ATTENTION_OBSERVATION_FIELDS,
  );
  const shell = useAtomValue(
    input.environmentId === null
      ? IDLE_SHELL_ATOM
      : environmentShell.stateValueAtom(input.environmentId),
  );
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });
  const dispatchOrchestration = useAtomCommand(dispatchOrchestrationCommand, {
    reportFailure: false,
  });

  const bindings = selectThreadBindingIndex(domain.state);
  const shellSnapshot = shell === null ? null : Option.getOrNull(shell.snapshot);
  const candidates =
    shellSnapshot?.threads.filter(
      (thread) =>
        thread.pendingRuntimeRequest !== null && bindings.get(thread.id)?.status === "valid",
    ) ?? [];
  const candidateDetails = useAtomValue(
    input.environmentId === null || candidates.length === 0
      ? NO_ATTENTION_DETAILS_ATOM
      : attentionThreadDetailsAtom(
          JSON.stringify([input.environmentId, ...candidates.map((thread) => thread.id)]),
        ),
  );

  const threads: MobileAttentionThreadEntry[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const shellThread = candidates[i];
    const detail = candidateDetails[i];
    if (shellThread && detail) {
      threads.push(buildMobileAttentionThread(shellThread, detail));
    }
  }

  const runningThreadIds = new Set<string>(
    (shellSnapshot?.threads ?? [])
      .filter(
        (thread) =>
          thread.activeRunId !== null ||
          thread.status === "running" ||
          thread.status === "starting" ||
          thread.status === "preparing" ||
          thread.status === "queued",
      )
      .map((thread) => thread.id),
  );

  const canOperate = useEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope);
  const canWriteAccess = useEnvironmentScope(input.environmentId, AuthAccessWriteScope);
  const projected = projectMobileAttention({
    canDecideHostGrants: canOperate && canWriteAccess,
    domainState: domain.state,
    observationState: observation.state,
    threads,
    projects: input.projects,
    labels: {
      justNow: gt("Just now"),
      allow: gt("Allow"),
      running: gt("Running"),
      workspaceTask: gt("Workspace task"),
      fallbackSource: gt("Workspace"),
    },
  });

  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));

  const dispatchApprovalDecision = (
    requestId: string,
    decision: ProviderApprovalDecision,
    selectedGrant?: MobileAutomationGrantOption,
    activeContext?: {
      readonly activeThreadId: ThreadId | null;
      readonly liveApprovals: readonly ThreadPendingApproval[];
      readonly turnItems: ReadonlyArray<Pick<MobileApprovalTurnItemInput, "requestId" | "status">>;
      readonly runtimeRequests?: readonly ExecutionRuntimeRequest[];
    },
  ) => {
    if (!input.environmentId) return;
    const matched = projected.rawPendingAttention.find(
      (item: PendingAttentionItem) => item.runtimeRequestId === requestId || item.id === requestId,
    );
    const matchedThread = matched?.threadId ? threadsById.get(matched.threadId) : undefined;
    const resolvedThreadId = matched?.threadId ?? activeContext?.activeThreadId ?? null;
    const resolvedLiveApprovals = matchedThread?.approvals ?? activeContext?.liveApprovals ?? [];
    const resolvedTurnItems = matchedThread?.turnItems ?? activeContext?.turnItems ?? [];
    const resolvedRuntimeRequests =
      matchedThread?.runtimeRequests ?? activeContext?.runtimeRequests;

    const command = buildMobileApprovalDispatch({
      requestId,
      decision,
      rawPendingAttention: projected.rawPendingAttention,
      domainState: domain.state,
      observationState: observation.state,
      activeThreadId: resolvedThreadId,
      liveApprovals: resolvedLiveApprovals,
      turnItems: resolvedTurnItems,
      ...(resolvedRuntimeRequests ? { runtimeRequests: resolvedRuntimeRequests } : {}),
      selectedGrant,
      newId: randomUUID,
    });
    if (!command) return;
    if (command.channel === "exodus") {
      void dispatchExodus(input.environmentId, command.envelope);
      return;
    }
    void dispatchOrchestration({
      environmentId: input.environmentId,
      input: command.input,
    });
  };

  return {
    ...projected,
    threadsById,
    runningThreadIds,
    dispatchApprovalDecision,
  };
}

export function toMobilePendingItem(
  pending: MobilePendingCard,
  badge: string,
): MobileChatTimelineItem {
  return {
    id: pending.roomId ? `room-pending-${pending.id}` : pending.id,
    kind: "approval",
    approval: {
      id: pending.id,
      title: pending.title,
      badge: badge,
      command: pending.pathSummary ?? pending.body,
      canApprove: pending.canApprove,
      ...(pending.grantKind
        ? { grantKind: pending.grantKind, allowOnce: !!pending.allowOnce }
        : {}),
      ...(pending.canDeny !== undefined ? { canDeny: pending.canDeny } : {}),
      ...(pending.automationGrants !== undefined
        ? { automationGrants: pending.automationGrants }
        : {}),
    },
  };
}
