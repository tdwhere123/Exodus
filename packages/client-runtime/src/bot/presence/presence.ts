import type {
  ProjectId,
  ThreadId,
  Bot,
  BotId,
  ConversationId,
  DeliveryId,
  ExecutionBindingProjection,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import type { OrchestrationV2Run, OrchestrationV2QueuePause } from "@exodus/contracts/execution";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import type { WorkItemProjection } from "@exodus/contracts/work";

import {
  pendingAttentionItems,
  type PendingAttentionItem,
  type ThreadAttentionInput,
} from "../../work/attention/attention.ts";
import { selectAllBots, selectBotById, selectBotModelReadiness } from "../identity/selectors.ts";
import { selectMainBindingForBot } from "../../conversation/main/selectors.ts";
import type { PhysicalResourceWaitSummary } from "../../host/admission/subscription.ts";
import type { ObservationProjectionState } from "../../observation/truth/state.ts";
import {
  selectUnviewedWorkDeliveriesForBot,
  selectWorkItemsForBot,
  type UnviewedWorkDelivery,
} from "../../protocol/projection/projection.ts";
import {
  roomMemberKey,
  type DomainProjectionState,
} from "../../protocol/projection/projectionReducer.ts";

export type DirectConversationPresenceState =
  | "unbound"
  | "invalidated"
  | "idle"
  | "active"
  | "waiting"
  | "failed"
  | "unknown";

export interface BotConversationPresenceDimension {
  readonly state: DirectConversationPresenceState;
  readonly conversationId: ConversationId | null;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly isRunning: boolean;
  readonly queuedCount: number;
  readonly pausedQueueCount: number;
  readonly isPausedQueue: boolean;
  readonly resourceWaitReason: string | null;
}

export interface BotBackgroundWorkPresenceDimension {
  readonly openCount: number;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly waitingApprovalCount: number;
  readonly failedCount: number;
  readonly unknownOutcomeCount: number;
  readonly inProgress: boolean;
  readonly hasFailure: boolean;
}

export interface BotPendingAttentionPresenceDimension {
  readonly count: number;
  readonly hasPending: boolean;
  readonly items: ReadonlyArray<PendingAttentionItem>;
}

export interface BotNewOutcomesPresenceDimension {
  readonly count: number;
  readonly hasNew: boolean;
  readonly deliveryIds: ReadonlyArray<DeliveryId>;
  readonly workItemIds: ReadonlyArray<WorkItemId>;
}

export type BotUnreadPresenceDimension =
  | { readonly status: "known"; readonly count: number }
  | { readonly status: "unknown"; readonly count?: undefined };

export interface BotLifecyclePresenceDimension {
  readonly state: Bot["lifecycle"];
  readonly isAnomaly: boolean;
  readonly deletionBarrierAt: string | null;
  readonly modelReadiness: BotModelReadiness;
  readonly hasModelWarning: boolean;
}

type LifecycleAnomalyHint = {
  readonly kind: "lifecycle_anomaly";
  readonly lifecycle: Bot["lifecycle"];
  readonly reason: Exclude<Bot["lifecycle"], "active"> | "model_unready";
};

export type BotPresencePrimaryHint =
  | LifecycleAnomalyHint
  | { readonly kind: "pending_attention"; readonly count: number }
  | { readonly kind: "failed"; readonly count: number }
  | { readonly kind: "in_progress"; readonly count: number }
  | { readonly kind: "new_outcome"; readonly count: number }
  | { readonly kind: "unread"; readonly count: number }
  | null;

export type BotPresenceJumpTarget =
  | (LifecycleAnomalyHint & {
      readonly botId: BotId;
      readonly target: "bot_config" | "model_settings";
    })
  | {
      readonly kind: "pending_attention";
      readonly attentionItemId: PendingAttentionItem["id"];
      readonly conversationId: ConversationId | null;
      readonly workItemId: WorkItemId | null;
      readonly target: ResourceRef;
    }
  | {
      readonly kind: "paused_queue";
      readonly conversationId: ConversationId;
      readonly threadId: ThreadId;
      readonly pausedCount: number;
    }
  | {
      readonly kind: "resource_wait";
      readonly conversationId: ConversationId;
      readonly threadId: ThreadId;
      readonly reason: string;
    }
  | { readonly kind: "failed_work"; readonly workItemId: WorkItemId }
  | { readonly kind: "background_work"; readonly workItemId: WorkItemId }
  | {
      readonly kind: "failed_conversation";
      readonly conversationId: ConversationId;
      readonly threadId: ThreadId;
    }
  | { readonly kind: "unread"; readonly conversationId: ConversationId; readonly count: number }
  | {
      readonly kind: "new_outcome";
      readonly deliveryId: DeliveryId;
      readonly workItemId: WorkItemId;
    };

export interface BotPresenceDimensions {
  readonly conversation: BotConversationPresenceDimension;
  readonly backgroundWork: BotBackgroundWorkPresenceDimension;
  readonly pendingAttention: BotPendingAttentionPresenceDimension;
  readonly newOutcomes: BotNewOutcomesPresenceDimension;
  readonly unread: BotUnreadPresenceDimension;
  readonly lifecycle: BotLifecyclePresenceDimension;
}

export interface BotPresenceSummary {
  readonly bot: Bot;
  readonly mainConversation: BotConversationPresenceDimension;
  readonly primaryHint: BotPresencePrimaryHint;
  readonly dimensions: BotPresenceDimensions;
  readonly jumpTargets: ReadonlyArray<BotPresenceJumpTarget>;
}

export interface BotPresenceThreadInput extends ThreadAttentionInput {
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly pendingSubagentRequest?: unknown | null;
  readonly queuePause?: OrchestrationV2QueuePause;
  readonly runs?: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>;
  readonly latestRun?:
    | (NonNullable<ThreadAttentionInput["latestRun"]> & {
        readonly runId?: string;
      })
    | null;
}

export interface BotPresenceSelectionInput {
  readonly domainState: DomainProjectionState;
  readonly observationState?: ObservationProjectionState;
  readonly providers?: ReadonlyArray<ServerProvider> | null;
  readonly threads?: Iterable<BotPresenceThreadInput>;
  readonly attentionItems?: ReadonlyArray<PendingAttentionItem>;
  readonly physicalResourceWait?: PhysicalResourceWaitSummary | null;
  readonly physicalResourceAdmission?: Pick<
    PhysicalResourceAdmissionProjectionSnapshotSchema,
    "operations"
  > | null;
  /** Optional unread count overrides by botId; when omitted, derived from `domainState.conversationReadStates`. */
  readonly unreadCountsByBotId?: Readonly<Record<string, number | undefined>>;
  readonly cwd?: string | null;
}

const RUNNING_STATUSES = new Set(["preparing", "starting", "running"]);
const LIVE_RUN_STATUSES = new Set([...RUNNING_STATUSES, "queued", "waiting"]);

function resolveResourceWaitReason(
  input: BotPresenceSelectionInput,
  threadId: ThreadId,
  thread: BotPresenceThreadInput | undefined,
): string | null {
  const operations = input.physicalResourceAdmission?.operations;
  if (operations !== undefined) {
    const runIds = new Set<string>();
    if (thread?.runtime?.activeRunId != null) runIds.add(thread.runtime.activeRunId);
    if (thread?.latestRun?.runId !== undefined && LIVE_RUN_STATUSES.has(thread.latestRun.status)) {
      runIds.add(thread.latestRun.runId);
    }
    for (const run of thread?.runs ?? []) {
      if (LIVE_RUN_STATUSES.has(run.status)) runIds.add(run.id);
    }
    return (
      operations.find(
        ({ phase, executionRef }) =>
          phase === "waiting" &&
          executionRef !== null &&
          executionRef.workItemId === undefined &&
          (executionRef.threadId !== undefined
            ? executionRef.threadId === threadId
            : executionRef.runId !== undefined && runIds.has(executionRef.runId)),
      )?.waitReason ?? null
    );
  }
  // Host pressure alone does not establish that this conversation is blocked.
  return input.physicalResourceWait?.status === "constrained" &&
    thread?.runtime?.status === "waiting" &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput &&
    thread.pendingSubagentRequest == null
    ? "host_constrained"
    : null;
}

type ConversationBinding = Pick<
  ExecutionBindingProjection,
  "conversationId" | "threadId" | "projectId" | "status"
>;

function resolveBindingPresence(
  input: BotPresenceSelectionInput,
  binding: ConversationBinding | null,
  thread: BotPresenceThreadInput | undefined,
): BotConversationPresenceDimension {
  const statuses = [thread?.runtime?.status ?? "idle", thread?.latestRun?.status ?? "idle"];
  const isRunning =
    thread?.runs?.some(({ status }) => RUNNING_STATUSES.has(status)) ??
    statuses.some((status) => RUNNING_STATUSES.has(status));
  const queuedCount =
    thread?.runs?.filter((run) => run.status === "queued").length ??
    (statuses.includes("queued") ? 1 : 0);
  const isPausedQueue = thread?.queuePause?.hold != null;
  const resourceWaitReason =
    binding?.status === "valid" ? resolveResourceWaitReason(input, binding.threadId, thread) : null;

  let state: DirectConversationPresenceState = "unbound";
  if (binding?.status === "invalidated") state = "invalidated";
  else if (binding !== null && thread === undefined)
    state = resourceWaitReason === null ? "unknown" : "waiting";
  else if (thread !== undefined) {
    if (
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest != null ||
      statuses.includes("waiting")
    )
      state = "waiting";
    else if (statuses.includes("failed")) state = "failed";
    else if (isRunning) state = "active";
    else if (resourceWaitReason !== null) state = "waiting";
    else state = queuedCount > 0 ? "active" : "idle";
  }
  return {
    state,
    conversationId: binding?.conversationId ?? null,
    threadId: binding?.threadId ?? null,
    projectId: binding?.projectId ?? null,
    isRunning,
    queuedCount,
    pausedQueueCount: isPausedQueue ? queuedCount : 0,
    isPausedQueue,
    resourceWaitReason,
  };
}

function resolveConversationPresence(
  input: BotPresenceSelectionInput,
  botId: BotId,
  threadsById: ReadonlyMap<ThreadId, BotPresenceThreadInput>,
) {
  const { domainState } = input;
  const mainBinding = selectMainBindingForBot(domainState, botId);
  const mainThread =
    mainBinding?.status === "valid" ? threadsById.get(mainBinding.threadId) : undefined;
  const main = resolveBindingPresence(input, mainBinding, mainThread);
  const bindings = [main];
  for (const { scope, bindingId } of Object.values(domainState.currentBindings)) {
    if (bindingId === mainBinding?.bindingId) continue;
    const binding = domainState.bindings[bindingId];
    if (binding?.botId !== botId || binding.status !== "valid" || binding.conversationId === null)
      continue;
    if (scope.kind === "conversation") {
      if (
        binding.kind !== "bot_fork" ||
        domainState.forks[binding.conversationId]?.status !== "active"
      )
        continue;
    } else if (
      binding.kind !== "room_member" ||
      domainState.roomMembers[roomMemberKey(scope.roomId, botId)]?.status !== "active"
    )
      continue;
    bindings.push(resolveBindingPresence(input, binding, threadsById.get(binding.threadId)));
  }
  const anchor = bindings.find(({ state }) => state === "failed") ?? main;
  const conversation: BotConversationPresenceDimension = {
    ...anchor,
    isRunning: bindings.some(({ isRunning }) => isRunning),
    queuedCount: bindings.reduce((count, binding) => count + binding.queuedCount, 0),
    pausedQueueCount: bindings.reduce((count, binding) => count + binding.pausedQueueCount, 0),
    isPausedQueue: bindings.some(({ isPausedQueue }) => isPausedQueue),
    resourceWaitReason:
      bindings.find(({ resourceWaitReason }) => resourceWaitReason !== null)?.resourceWaitReason ??
      null,
  };
  return { conversation, main, bindings };
}

function resolveBackgroundWorkPresence(
  workItems: ReadonlyArray<WorkItemProjection>,
): BotBackgroundWorkPresenceDimension {
  let openCount = 0;
  let runningCount = 0;
  let waitingCount = 0;
  let waitingApprovalCount = 0;
  let failedCount = 0;
  let unknownOutcomeCount = 0;
  for (const item of workItems) {
    if (item.status === "open") openCount += 1;
    else if (item.status === "running") runningCount += 1;
    else if (item.status === "waiting") {
      waitingCount += 1;
      if (item.waitingReason === "project_grant_approval") waitingApprovalCount += 1;
      if (item.waitingReason === "failed") failedCount += 1;
      if (item.waitingReason === "unknown_outcome") unknownOutcomeCount += 1;
    }
  }
  return {
    openCount,
    runningCount,
    waitingCount,
    waitingApprovalCount,
    failedCount,
    unknownOutcomeCount,
    inProgress: openCount + runningCount > 0,
    hasFailure: failedCount > 0,
  };
}

function resolvePrimaryHint(dimensions: BotPresenceDimensions): BotPresencePrimaryHint {
  const { state: lifecycle, isAnomaly } = dimensions.lifecycle;
  if (isAnomaly) {
    return {
      kind: "lifecycle_anomaly",
      lifecycle,
      reason: lifecycle === "active" ? "model_unready" : lifecycle,
    };
  }
  if (dimensions.pendingAttention.count > 0) {
    return { kind: "pending_attention", count: dimensions.pendingAttention.count };
  }
  const failedCount =
    dimensions.backgroundWork.failedCount + (dimensions.conversation.state === "failed" ? 1 : 0);
  if (failedCount > 0) {
    return { kind: "failed", count: failedCount };
  }
  if (dimensions.unread.status === "known" && dimensions.unread.count > 0) {
    return { kind: "unread", count: dimensions.unread.count };
  }
  const conversation = dimensions.conversation;
  const inProgressCount =
    (conversation.state === "active" || conversation.isRunning || conversation.queuedCount > 0
      ? 1
      : 0) +
    dimensions.backgroundWork.openCount +
    dimensions.backgroundWork.runningCount;
  if (inProgressCount > 0) {
    return { kind: "in_progress", count: inProgressCount };
  }
  if (dimensions.newOutcomes.count > 0) {
    return { kind: "new_outcome", count: dimensions.newOutcomes.count };
  }
  return null;
}

function indexThreads(
  threads: Iterable<BotPresenceThreadInput> | undefined,
): ReadonlyMap<ThreadId, BotPresenceThreadInput> {
  const byId = new Map<ThreadId, BotPresenceThreadInput>();
  if (threads === undefined) return byId;
  for (const thread of threads) {
    byId.set(thread.id, thread);
  }
  return byId;
}

function collectBotConversationIds(
  domainState: DomainProjectionState,
  botId: BotId,
): ReadonlySet<ConversationId> {
  const ids = new Set<ConversationId>();
  for (const conversation of Object.values(domainState.conversations)) {
    if (conversation.kind === "main" && conversation.botId === botId) {
      ids.add(conversation.conversationId);
    } else if (conversation.kind === "fork" && conversation.botId === botId) {
      const fork = domainState.forks[conversation.conversationId];
      if (fork === undefined || fork.status === "active") {
        ids.add(conversation.conversationId);
      }
    }
  }
  for (const fork of Object.values(domainState.forks)) {
    if (fork.botId === botId && fork.status === "active") {
      ids.add(fork.forkConversationId);
    }
  }
  return ids;
}

function resolveBotUnreadPresence(
  domainState: DomainProjectionState,
  botId: BotId,
  unreadCountsByBotId: BotPresenceSelectionInput["unreadCountsByBotId"],
): {
  readonly unread: BotUnreadPresenceDimension;
  readonly unreadTargets: ReadonlyArray<Extract<BotPresenceJumpTarget, { kind: "unread" }>>;
} {
  const rawUnread = unreadCountsByBotId?.[botId];
  const unreadTargets: Array<Extract<BotPresenceJumpTarget, { kind: "unread" }>> = [];
  const conversationIds = collectBotConversationIds(domainState, botId);
  let hasReadState = false;
  let hasMissingReadState = false;
  let totalUnread = 0;
  for (const conversationId of conversationIds) {
    const readState = domainState.conversationReadStates[conversationId];
    if (readState === undefined) {
      hasMissingReadState = true;
      continue;
    }
    hasReadState = true;
    const count = Math.max(0, Math.floor(readState.unreadCount));
    totalUnread += count;
    if (count > 0) unreadTargets.push({ kind: "unread", conversationId, count });
  }
  const count = rawUnread === undefined ? totalUnread : Math.max(0, Math.floor(rawUnread));
  const allReadStatesKnown = hasReadState && !hasMissingReadState;
  return {
    unread:
      allReadStatesKnown || rawUnread !== undefined
        ? { status: "known", count }
        : { status: "unknown" },
    unreadTargets: count > 0 ? unreadTargets : [],
  };
}

function resolveJumpTargets(
  botId: BotId,
  domainState: DomainProjectionState,
  dimensions: BotPresenceDimensions,
  primaryHint: BotPresencePrimaryHint,
  bindings: ReadonlyArray<BotConversationPresenceDimension>,
  workItems: ReadonlyArray<WorkItemProjection>,
  unreadTargets: ReadonlyArray<BotPresenceJumpTarget>,
  unviewed: ReadonlyArray<UnviewedWorkDelivery>,
): ReadonlyArray<BotPresenceJumpTarget> {
  const targets: BotPresenceJumpTarget[] = [];
  if (primaryHint?.kind === "lifecycle_anomaly") {
    targets.push({
      ...primaryHint,
      botId,
      target: primaryHint.reason === "model_unready" ? "model_settings" : "bot_config",
    });
  }
  for (const item of dimensions.pendingAttention.items) {
    const conversationId =
      item.target.kind === "conversation"
        ? item.target.conversationId
        : item.workItemId === null
          ? null
          : (domainState.workItems[item.workItemId]?.origin.conversationId ?? null);
    targets.push({
      kind: "pending_attention",
      attentionItemId: item.id,
      conversationId,
      workItemId: item.workItemId,
      target: item.target,
    });
  }
  const resourceTargets: BotPresenceJumpTarget[] = [];
  const conversationFailures: BotPresenceJumpTarget[] = [];
  for (const {
    conversationId,
    threadId,
    isPausedQueue,
    pausedQueueCount,
    resourceWaitReason,
    state,
  } of bindings) {
    if (conversationId === null || threadId === null) continue;
    if (isPausedQueue) {
      targets.push({
        kind: "paused_queue",
        conversationId,
        threadId,
        pausedCount: pausedQueueCount,
      });
    }
    if (resourceWaitReason !== null) {
      resourceTargets.push({
        kind: "resource_wait",
        conversationId,
        threadId,
        reason: resourceWaitReason,
      });
    }
    if (state === "failed")
      conversationFailures.push({ kind: "failed_conversation", conversationId, threadId });
  }
  targets.push(...resourceTargets);
  const backgroundTargets: BotPresenceJumpTarget[] = [];
  for (const item of workItems) {
    const { status, workItemId } = item;
    if (status === "waiting" && item.waitingReason === "failed") {
      targets.push({ kind: "failed_work", workItemId });
    } else if (
      status === "open" ||
      status === "running" ||
      (status === "waiting" && item.waitingReason !== "unknown_outcome")
    ) {
      backgroundTargets.push({ kind: "background_work", workItemId });
    }
  }
  const outcomeTargets = unviewed.map(({ delivery, workItem }): BotPresenceJumpTarget => ({
    kind: "new_outcome",
    deliveryId: delivery.deliveryId,
    workItemId: workItem.workItemId,
  }));
  return [
    ...targets,
    ...conversationFailures,
    ...unreadTargets,
    ...backgroundTargets,
    ...outcomeTargets,
  ];
}

function buildBotPresence(
  bot: Bot,
  input: BotPresenceSelectionInput,
  threadsById: ReadonlyMap<ThreadId, BotPresenceThreadInput>,
  allAttentionItems: ReadonlyArray<PendingAttentionItem>,
): BotPresenceSummary {
  const { conversation, main, bindings } = resolveConversationPresence(
    input,
    bot.botId,
    threadsById,
  );
  const workItems = selectWorkItemsForBot(input.domainState, bot.botId);
  const backgroundWork = resolveBackgroundWorkPresence(workItems);
  const botAttentionItems = allAttentionItems.filter((item) => item.botId === bot.botId);
  const unviewed = selectUnviewedWorkDeliveriesForBot(input.domainState, bot.botId);
  const { unread, unreadTargets } = resolveBotUnreadPresence(
    input.domainState,
    bot.botId,
    input.unreadCountsByBotId,
  );
  const storedReadiness = input.domainState.botReadiness[bot.botId];
  const modelReadiness = selectBotModelReadiness(bot, input.providers, {
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    ...(storedReadiness === undefined ? {} : { fallbackReadiness: storedReadiness }),
  });
  const hasModelWarning = modelReadiness.status === "unready";

  const dimensions: BotPresenceDimensions = {
    conversation,
    backgroundWork,
    pendingAttention: {
      count: botAttentionItems.length,
      hasPending: botAttentionItems.length > 0,
      items: botAttentionItems,
    },
    newOutcomes: {
      count: unviewed.length,
      hasNew: unviewed.length > 0,
      deliveryIds: unviewed.map((entry) => entry.delivery.deliveryId),
      workItemIds: unviewed.map((entry) => entry.workItem.workItemId),
    },
    unread,
    lifecycle: {
      state: bot.lifecycle,
      isAnomaly: bot.lifecycle !== "active" || hasModelWarning,
      deletionBarrierAt: bot.deletionBarrierAt,
      modelReadiness,
      hasModelWarning,
    },
  };

  const primaryHint = resolvePrimaryHint(dimensions);
  return {
    bot,
    mainConversation: main,
    primaryHint,
    dimensions,
    jumpTargets: resolveJumpTargets(
      bot.botId,
      input.domainState,
      dimensions,
      primaryHint,
      bindings,
      workItems,
      unreadTargets,
      unviewed,
    ),
  };
}

export function selectBotPresence(
  input: BotPresenceSelectionInput & { readonly botId: BotId },
): BotPresenceSummary | undefined {
  const bot = selectBotById(input.domainState, input.botId);
  if (bot === undefined) return undefined;
  const threadsById = indexThreads(input.threads);
  const stableThreads = input.threads === undefined ? undefined : [...threadsById.values()];
  const attention =
    input.attentionItems ??
    pendingAttentionItems({
      domainState: input.domainState,
      ...(input.observationState === undefined ? {} : { observationState: input.observationState }),
      ...(stableThreads === undefined ? {} : { threads: stableThreads }),
      botId: input.botId,
    });
  return buildBotPresence(bot, input, threadsById, attention);
}

export function selectAllBotsPresence(
  input: BotPresenceSelectionInput,
): ReadonlyArray<BotPresenceSummary> {
  const threadsById = indexThreads(input.threads);
  const stableThreads = input.threads === undefined ? undefined : [...threadsById.values()];
  const attention =
    input.attentionItems ??
    pendingAttentionItems({
      domainState: input.domainState,
      ...(input.observationState === undefined ? {} : { observationState: input.observationState }),
      ...(stableThreads === undefined ? {} : { threads: stableThreads }),
    });
  return selectAllBots(input.domainState).map((bot) =>
    buildBotPresence(bot, input, threadsById, attention),
  );
}
