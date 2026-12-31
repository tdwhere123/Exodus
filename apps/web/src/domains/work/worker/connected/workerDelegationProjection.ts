import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  isUiDelivered,
  isUserViewed,
  selectCurrentWorkAttempt,
  selectLatestWorkDeliveryForItem,
  selectWorkDelegationRowsL1,
  workerRequestAction,
} from "@exodus/client-runtime/work";
import type {
  ExecutionRun,
  ExecutionRuntimeRequest,
  ExecutionConversationMessage,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { PhysicalResourceOperationProjection } from "@exodus/contracts/host";
import type {
  BindingId,
  Bot,
  BotId,
  ConversationId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import type {
  WorkAttemptProjection,
  WorkDelegationRowL1,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";
import { msg } from "gt-react";

import { formatUtilizationRatioPercent } from "~/domains/environment/resources/hostCapacity";
import { resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import { m, type MessageResolver } from "~/i18n/messages";

import type { WorkerStatus } from "../workerTypes";
import { canRetryWorker } from "./workerCommands";

export type WorkerDispatcherKind = "bot" | "automation" | "workflow";
export type BackgroundWorkGroupKey = "needs_you" | "running" | "completed";
export type BackgroundWorkDispatcherFilter = "all" | "bot" | "automation";

export interface WorkerThreadDetailInput {
  readonly runs?: ReadonlyArray<Pick<ExecutionRun, "id" | "threadId" | "executionLocation">>;
  readonly messages?:
    | ReadonlyArray<
        Pick<
          ExecutionConversationMessage,
          "id" | "threadId" | "createdBy" | "creationSource" | "role" | "workerQuestionOverride"
        >
      >
    | undefined;
  readonly turnItems?: ReadonlyArray<ExecutionTurnItem> | undefined;
  readonly runtimeRequests?: ReadonlyArray<ExecutionRuntimeRequest> | undefined;
  readonly model?: string | null | undefined;
  readonly workspaceCopyLabel?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
}

export interface ProjectWorkerDelegationsInput {
  readonly workItemIds?: ReadonlySet<WorkItemId> | undefined;
  readonly domainState: DomainProjectionState;
  readonly conversationId?: ConversationId | undefined;
  readonly bindingId?: BindingId | undefined;
  readonly physicalResourceWait?: PhysicalResourceWaitSummary | null | undefined;
  readonly physicalResourceAdmission?:
    | Pick<PhysicalResourceAdmissionProjectionSnapshotSchema, "operations">
    | null
    | undefined;
  readonly threadDetailsByThreadId?:
    | Readonly<Record<string, WorkerThreadDetailInput | undefined>>
    | undefined;
  readonly nowMs?: number | undefined;
  readonly resolve?: MessageResolver | undefined;
}

export interface ProjectedWorkerDelegation {
  readonly id: WorkItemId;
  readonly row: WorkDelegationRowL1;
  readonly workItem: WorkItemProjection;
  readonly currentAttempt: WorkAttemptProjection | null;
  readonly latestDelivery: WorkDeliveryProjection | null;
  readonly status: WorkerStatus;
  readonly group: BackgroundWorkGroupKey;
  readonly hasNewOutcome: boolean;
  readonly needsUiDeliveredReceipt: boolean;
  readonly dispatcherKind: WorkerDispatcherKind;
  readonly dispatcherBotId: BotId | null;
  readonly dispatchedByName: string;
  readonly responsibleBotId: BotId;
  readonly responsibleBotName: string;
  readonly responsibleBotPortraitSrc?: string | undefined;
  readonly modelLabel?: string | undefined;
  readonly workspaceCopyLabel?: string | undefined;
  readonly worktreePath?: string;
  readonly waitingResourceNotice?: string | undefined;
  readonly unknownOutcomeNotice?: string | undefined;
  readonly restrictedReason?: string | undefined;
  readonly canCancel: boolean;
  readonly canRetry: boolean;
  readonly elapsedLabel?: string | undefined;
  readonly detail?: string | undefined;
}

function resolveBotPortraitSrc(bot: Bot | undefined): string | undefined {
  return resolveNeighborPortrait(bot?.avatar, "headshot").src ?? undefined;
}

function formatMemoryGib(bytes: number): string {
  const gib = bytes / (1024 * 1024 * 1024);
  return gib >= 10 ? `${Math.round(gib)} GB` : `${gib.toFixed(1)} GB`;
}

function formatElapsedLabel(
  startedAtIso: string,
  nowMs: number,
  resolve: MessageResolver,
): string | undefined {
  const startedMs = Date.parse(startedAtIso);
  if (!Number.isFinite(startedMs)) return undefined;
  const elapsedSec = Math.max(0, Math.floor((nowMs - startedMs) / 1_000));
  if (elapsedSec < 60) return resolve(msg("{count}s", { count: elapsedSec }));
  const elapsedMin = Math.floor(elapsedSec / 60);
  if (elapsedMin < 60) return resolve(msg("{count}m", { count: elapsedMin }));
  return resolve(msg("{count}h", { count: Math.floor(elapsedMin / 60) }));
}

function findWaitingResourceOperation(
  workItem: WorkItemProjection,
  attempt: WorkAttemptProjection | null,
  operations: ReadonlyArray<PhysicalResourceOperationProjection> | undefined,
): PhysicalResourceOperationProjection | null {
  if (!operations || operations.length === 0) return null;
  return (
    operations.find((operation) => {
      if (operation.phase !== "waiting" || operation.executionRef === null) return false;
      const ref = operation.executionRef;
      if (ref.workItemId !== undefined) return ref.workItemId === workItem.workItemId;
      if (attempt !== null && ref.attemptId !== undefined) {
        return ref.attemptId === attempt.attemptId;
      }
      if (attempt !== null && ref.threadId !== undefined) {
        return ref.threadId === attempt.childThreadId;
      }
      if (attempt !== null && attempt.runId !== null && ref.runId !== undefined) {
        return ref.runId === attempt.runId;
      }
      return false;
    }) ?? null
  );
}

function formatWaitReasonLabel(
  reason: PhysicalResourceOperationProjection["waitReason"],
  resolve: MessageResolver,
): string {
  switch (reason) {
    case "memory_headroom":
      return resolve(msg("Low available host memory headroom"));
    case "slot_busy":
      return resolve(msg("All host execution slots are currently busy"));
    case "fresh_sample_pending":
      return resolve(msg("Waiting for a fresh host resource sample"));
    case "workspace_conflict":
      return resolve(msg("Waiting for an active workspace lock to clear"));
    case "cgroup_unverified":
      return resolve(msg("Waiting to verify container resource limits"));
    default:
      return resolve(msg("Waiting for host resources to become available"));
  }
}

export interface GlobalHostResourceNotice {
  readonly status: "constrained" | "stale";
  readonly title: string;
  readonly detail: string | null;
}

export function describeGlobalHostResourceNotice(
  summary: PhysicalResourceWaitSummary | null | undefined,
  resolve: MessageResolver = m,
): GlobalHostResourceNotice | null {
  if (!summary) return null;
  if (summary.status === "stale") {
    return {
      status: "stale",
      title: resolve(msg("Host telemetry sample is stale")),
      detail: resolve(
        msg(
          "Showing the last recorded host sample; sampling pauses while idle and does not indicate a blocked Worker.",
        ),
      ),
    };
  }
  if (summary.status !== "constrained") return null;

  const parts: string[] = [];
  if (summary.containment === "unknown") {
    parts.push(resolve(msg("Host resource limits are unknown")));
  }
  if (summary.limitingHeadroomBytes !== null && summary.totalBytes !== null) {
    parts.push(
      resolve(
        msg("{available} free of {total}", {
          available: formatMemoryGib(summary.limitingHeadroomBytes),
          total: formatMemoryGib(summary.totalBytes),
        }),
      ),
    );
  }
  const cpuPercent = formatUtilizationRatioPercent(summary.cpuUtilization, 0);
  if (cpuPercent !== null) {
    parts.push(resolve(msg("CPU {percent}%", { percent: cpuPercent })));
  }
  return {
    status: "constrained",
    title: resolve(msg("Host resources constrained")),
    detail: parts.length > 0 ? parts.join(" · ") : null,
  };
}

function formatWaitingResourceNotice(input: {
  readonly operation: PhysicalResourceOperationProjection;
  readonly physicalResourceWait?: PhysicalResourceWaitSummary | null | undefined;
  readonly resolve?: MessageResolver | undefined;
}): string {
  const resolve = input.resolve ?? m;
  const summary = input.physicalResourceWait;
  const parts: string[] = [formatWaitReasonLabel(input.operation.waitReason, resolve)];
  if (input.operation.waitReason === "memory_headroom") {
    parts.push(
      resolve(
        msg("Required capacity: {capacity}", {
          capacity: formatMemoryGib(input.operation.requestedBytes),
        }),
      ),
    );
    if (input.operation.linuxHardLimitBytes !== null) {
      parts.push(
        resolve(
          msg("Configured Linux limit: {limit}", {
            limit: formatMemoryGib(input.operation.linuxHardLimitBytes),
          }),
        ),
      );
    }
  }

  if (summary?.status === "stale") {
    parts.push(resolve(msg("Host telemetry sample is stale")));
  } else if (summary?.status === "unavailable") {
    parts.push(resolve(msg("Host resource telemetry is currently unavailable")));
  } else {
    if (summary && summary.limitingHeadroomBytes !== null && summary.totalBytes !== null) {
      parts.push(
        resolve(
          msg("{available} free of {total}", {
            available: formatMemoryGib(summary.limitingHeadroomBytes),
            total: formatMemoryGib(summary.totalBytes),
          }),
        ),
      );
    }
    const cpuPercent = formatUtilizationRatioPercent(summary?.cpuUtilization, 0);
    if (cpuPercent !== null) {
      parts.push(resolve(msg("CPU {percent}%", { percent: cpuPercent })));
    }
  }

  return parts.join(" · ");
}

function deriveWorkerStatus(input: {
  readonly workItem: WorkItemProjection;
  readonly currentAttempt: WorkAttemptProjection | null;
  readonly waitingOperation: PhysicalResourceOperationProjection | null;
  readonly threadDetail?: WorkerThreadDetailInput | undefined;
  readonly hasPendingHumanRequest: boolean;
}): WorkerStatus {
  const { workItem, currentAttempt, waitingOperation, threadDetail } = input;
  const requests = threadDetail?.runtimeRequests ?? [];
  const hasPendingApproval =
    input.hasPendingHumanRequest &&
    requests.some((request) => workerRequestAction(workItem, request) === "approval");
  if (workItem.status === "completed") return "completed";
  if (workItem.status === "cancelled") return "cancelled";
  if (workItem.status === "rejected") return "failed";

  if (workItem.status === "waiting") {
    switch (workItem.waitingReason) {
      case "project_grant_approval":
      case "host_grant_approval":
        return "waiting_approval";
      case "user_decision":
        return hasPendingApproval ? "waiting_approval" : "waiting_question";
      case "unknown_outcome":
        return "unknown";
      case "failed":
        return "failed";
    }
  }

  if (currentAttempt?.phase === "dispatch_unknown") return "unknown";
  if (waitingOperation !== null) return "waiting_resource";
  if (hasPendingApproval) return "waiting_approval";
  if (input.hasPendingHumanRequest) return "waiting_question";
  // Accepting a WorkItem is not evidence that its Worker has a native Run.
  if (!currentAttempt?.runId || currentAttempt.phase === "accepted") return "queued";
  return "running";
}

function deriveBackgroundGroup(
  status: WorkerStatus,
  hasPendingHumanRequest: boolean,
): BackgroundWorkGroupKey {
  if (
    status === "waiting_approval" ||
    status === "waiting_question" ||
    status === "failed" ||
    status === "unknown" ||
    hasPendingHumanRequest
  ) {
    return "needs_you";
  }
  return status === "running" || status === "queued" || status === "waiting_resource"
    ? "running"
    : "completed";
}

function resolveDispatcherInfo(
  workItem: WorkItemProjection,
  domainState: DomainProjectionState,
  resolve: MessageResolver,
): {
  readonly kind: WorkerDispatcherKind;
  readonly botId: BotId | null;
  readonly name: string;
} {
  const { initiator } = workItem.origin;
  switch (initiator.kind) {
    case "bot": {
      const bot = domainState.bots[initiator.botId];
      return { kind: "bot", botId: initiator.botId, name: bot?.name ?? resolve(msg("Bot")) };
    }
    case "automation":
      return { kind: "automation", botId: null, name: resolve(msg("Automation")) };
    case "workflow_step":
      return {
        kind: "workflow",
        botId: null,
        name: resolve(msg("Workflow · {step}", { step: initiator.stepName })),
      };
  }
}

function resolveRestrictedReason(
  workItem: WorkItemProjection,
  domainState: DomainProjectionState,
  resolve: MessageResolver,
): string | undefined {
  if (workItem.status === "rejected") {
    if (workItem.rejectionReason === "host_grant_rejected")
      return resolve(msg("Remote host access was denied. This Worker did not start."));
    return (
      workItem.rejectionReason ??
      resolve(msg("This Worker request was rejected before execution could begin."))
    );
  }
  if (workItem.origin.audience.kind === "restricted_work") {
    return resolve(
      msg("Restricted scope: this Worker can only inspect explicitly granted sources."),
    );
  }
  if (
    workItem.origin.conversationId !== null &&
    domainState.conversations[workItem.origin.conversationId] === undefined
  ) {
    return resolve(msg("The originating conversation is no longer accessible."));
  }
  const responsibleBot = domainState.bots[workItem.responsibleBotId];
  if (responsibleBot && responsibleBot.lifecycle !== "active") {
    return resolve(msg("The responsible Bot is archived or unavailable for new actions."));
  }
  return undefined;
}

function hasAuthoritativeUnviewedOutcome(
  workItem: WorkItemProjection,
  latestDelivery: WorkDeliveryProjection | null,
): boolean {
  if (latestDelivery === null || latestDelivery.kind === "archived_late_result") return false;
  if (isUserViewed(latestDelivery)) return false;
  return (
    workItem.status === "completed" ||
    workItem.status === "cancelled" ||
    workItem.status === "waiting" ||
    latestDelivery.kind === "result_published"
  );
}

export function projectWorkerDelegations(
  input: ProjectWorkerDelegationsInput,
): ReadonlyArray<ProjectedWorkerDelegation> {
  const resolve = input.resolve ?? m;
  const nowMs = input.nowMs ?? Date.now();
  const rows = selectWorkDelegationRowsL1(input.domainState, {
    ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
    ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
    ...(input.threadDetailsByThreadId === undefined
      ? {}
      : { threadDetailsByThreadId: input.threadDetailsByThreadId }),
  });

  return rows.flatMap((row): ProjectedWorkerDelegation[] => {
    if (input.workItemIds && !input.workItemIds.has(row.workItemId)) return [];
    const workItem = input.domainState.workItems[row.workItemId];
    if (!workItem) return [];

    const currentAttempt = selectCurrentWorkAttempt(input.domainState, workItem.workItemId);
    const latestDelivery = selectLatestWorkDeliveryForItem(input.domainState, workItem.workItemId);
    const threadDetail = currentAttempt
      ? input.threadDetailsByThreadId?.[currentAttempt.childThreadId]
      : undefined;
    const waitingOperation = findWaitingResourceOperation(
      workItem,
      currentAttempt,
      input.physicalResourceAdmission?.operations,
    );
    const status = deriveWorkerStatus({
      workItem,
      currentAttempt,
      waitingOperation,
      threadDetail,
      hasPendingHumanRequest: row.hasPendingHumanRequest,
    });
    const dispatcher = resolveDispatcherInfo(workItem, input.domainState, resolve);
    const responsibleBot = input.domainState.bots[workItem.responsibleBotId];
    const responsibleBotName = responsibleBot?.name ?? resolve(msg("Worker"));
    const responsibleBotPortraitSrc = resolveBotPortraitSrc(responsibleBot);
    const modelLabel = threadDetail?.model ?? responsibleBot?.defaultModel?.model ?? undefined;
    const hasNewOutcome = hasAuthoritativeUnviewedOutcome(workItem, latestDelivery);
    const needsUiDeliveredReceipt =
      latestDelivery !== null &&
      latestDelivery.kind !== "archived_late_result" &&
      !isUiDelivered(latestDelivery);

    const waitingResourceNotice =
      status === "waiting_resource" && waitingOperation !== null
        ? formatWaitingResourceNotice({
            operation: waitingOperation,
            physicalResourceWait: input.physicalResourceWait,
            resolve,
          })
        : undefined;
    const unknownOutcomeNotice =
      status === "unknown"
        ? resolve(msg("Verifying outcome... Reconciling Worker status before allowing retry."))
        : undefined;
    const restrictedReason = resolveRestrictedReason(workItem, input.domainState, resolve);

    const canCancel =
      workItem.status === "open" || workItem.status === "running" || workItem.status === "waiting";
    const dispatchUnconfirmed =
      (workItem.status === "waiting" && workItem.waitingReason === "unknown_outcome") ||
      currentAttempt?.phase === "dispatch_unknown";
    const canRetry = !dispatchUnconfirmed && status !== "unknown" && canRetryWorker(workItem);

    const workspaceCopyLabel =
      threadDetail?.workspaceCopyLabel ??
      (threadDetail?.branch
        ? threadDetail.worktreePath
          ? resolve(msg("Isolated copy · {branch}", { branch: threadDetail.branch }))
          : resolve(msg("Git branch · {branch}", { branch: threadDetail.branch }))
        : undefined);
    const elapsedLabel = formatElapsedLabel(
      currentAttempt?.createdAt ?? workItem.createdAt,
      nowMs,
      resolve,
    );
    const detail =
      status === "unknown"
        ? (currentAttempt?.failureReason ?? undefined)
        : status === "waiting_resource"
          ? waitingResourceNotice
          : hasNewOutcome && status === "completed"
            ? resolve(msg("New outcome ready"))
            : (currentAttempt?.failureReason ?? undefined);

    return [
      {
        id: workItem.workItemId,
        row,
        workItem,
        currentAttempt,
        latestDelivery,
        status,
        group: deriveBackgroundGroup(status, row.hasPendingHumanRequest),
        hasNewOutcome,
        needsUiDeliveredReceipt,
        dispatcherKind: dispatcher.kind,
        dispatcherBotId: dispatcher.botId,
        dispatchedByName: dispatcher.name,
        responsibleBotId: workItem.responsibleBotId,
        responsibleBotName,
        ...(responsibleBotPortraitSrc ? { responsibleBotPortraitSrc } : {}),
        ...(modelLabel ? { modelLabel } : {}),
        ...(workspaceCopyLabel ? { workspaceCopyLabel } : {}),
        ...(threadDetail?.worktreePath ? { worktreePath: threadDetail.worktreePath } : {}),
        ...(waitingResourceNotice ? { waitingResourceNotice } : {}),
        ...(unknownOutcomeNotice ? { unknownOutcomeNotice } : {}),
        ...(restrictedReason ? { restrictedReason } : {}),
        canCancel,
        canRetry,
        ...(elapsedLabel ? { elapsedLabel } : {}),
        ...(detail ? { detail } : {}),
      },
    ];
  });
}
