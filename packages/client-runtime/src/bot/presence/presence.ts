import type {
  ProjectId,
  ThreadId,
  Bot,
  BotId,
  ConversationId,
  DeliveryId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import type { BotModelReadiness } from "@exodus/contracts/bot";

import {
  pendingAttentionItems,
  type PendingAttentionItem,
  type ThreadAttentionInput,
} from "../../work/attention/attention.ts";
import { selectAllBots, selectBotById, selectBotModelReadiness } from "../identity/selectors.ts";
import { selectMainBindingForBot } from "../../conversation/main/selectors.ts";
import type { ObservationProjectionState } from "../../observation/truth/state.ts";
import { selectUnviewedWorkDeliveriesForBot, selectWorkItemsForBot } from "../../protocol/projection/projection.ts";
import type { DomainProjectionState } from "../../protocol/projection/projectionReducer.ts";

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
}

export interface BotBackgroundWorkPresenceDimension {
  readonly openCount: number;
  readonly runningCount: number;
  readonly waitingCount: number;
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

export type BotPresencePrimaryHint =
  | { readonly kind: "lifecycle_anomaly"; readonly lifecycle: Exclude<Bot["lifecycle"], "active"> }
  | { readonly kind: "pending_attention"; readonly count: number }
  | { readonly kind: "failed"; readonly count: number }
  | { readonly kind: "in_progress"; readonly count: number }
  | { readonly kind: "new_outcome"; readonly count: number }
  | { readonly kind: "unread"; readonly count: number }
  | null;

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
  readonly primaryHint: BotPresencePrimaryHint;
  readonly dimensions: BotPresenceDimensions;
}

export interface BotPresenceSelectionInput {
  readonly domainState: DomainProjectionState;
  readonly observationState?: ObservationProjectionState;
  readonly providers?: ReadonlyArray<ServerProvider> | null;
  readonly threads?: Iterable<ThreadAttentionInput>;
  readonly attentionItems?: ReadonlyArray<PendingAttentionItem>;
  /** Optional unread count overrides by botId; when omitted, derived from `domainState.conversationReadStates`. */
  readonly unreadCountsByBotId?: Readonly<Record<string, number | undefined>>;
  readonly cwd?: string | null;
}

const ACTIVE_THREAD_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running"]);

function resolveConversationPresence(
  domainState: DomainProjectionState,
  botId: BotId,
  threadsById: ReadonlyMap<ThreadId, ThreadAttentionInput>,
): BotConversationPresenceDimension {
  const binding = selectMainBindingForBot(domainState, botId);
  if (binding === null) {
    return { state: "unbound", conversationId: null, threadId: null, projectId: null };
  }
  if (binding.status === "invalidated") {
    return {
      state: "invalidated",
      conversationId: binding.conversationId,
      threadId: binding.threadId,
      projectId: binding.projectId,
    };
  }
  const thread = threadsById.get(binding.threadId);
  if (thread === undefined) {
    return {
      state: "unknown",
      conversationId: binding.conversationId,
      threadId: binding.threadId,
      projectId: binding.projectId,
    };
  }
  let state: DirectConversationPresenceState = "idle";
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null ||
    thread.runtime?.status === "waiting" ||
    thread.latestRun?.status === "waiting"
  ) {
    state = "waiting";
  } else if (thread.runtime?.status === "failed" || thread.latestRun?.status === "failed") {
    state = "failed";
  } else if (
    (thread.runtime !== undefined &&
      thread.runtime !== null &&
      ACTIVE_THREAD_RUN_STATUSES.has(thread.runtime.status)) ||
    (thread.latestRun !== undefined &&
      thread.latestRun !== null &&
      ACTIVE_THREAD_RUN_STATUSES.has(thread.latestRun.status))
  ) {
    state = "active";
  }
  return {
    state,
    conversationId: binding.conversationId,
    threadId: binding.threadId,
    projectId: binding.projectId,
  };
}

function resolveBackgroundWorkPresence(
  domainState: DomainProjectionState,
  botId: BotId,
): BotBackgroundWorkPresenceDimension {
  let openCount = 0;
  let runningCount = 0;
  let waitingCount = 0;
  let failedCount = 0;
  let unknownOutcomeCount = 0;
  for (const item of selectWorkItemsForBot(domainState, botId)) {
    if (item.status === "open") openCount += 1;
    else if (item.status === "running") runningCount += 1;
    else if (item.status === "waiting") {
      waitingCount += 1;
      if (item.waitingReason === "failed") failedCount += 1;
      if (item.waitingReason === "unknown_outcome") unknownOutcomeCount += 1;
    }
  }
  return {
    openCount,
    runningCount,
    waitingCount,
    failedCount,
    unknownOutcomeCount,
    inProgress: openCount + runningCount > 0,
    hasFailure: failedCount > 0,
  };
}

function resolvePrimaryHint(
  bot: Bot,
  dimensions: BotPresenceDimensions,
): BotPresencePrimaryHint {
  if (bot.lifecycle !== "active") {
    return { kind: "lifecycle_anomaly", lifecycle: bot.lifecycle };
  }
  if (dimensions.pendingAttention.count > 0) {
    return { kind: "pending_attention", count: dimensions.pendingAttention.count };
  }
  const failedCount =
    dimensions.backgroundWork.failedCount + (dimensions.conversation.state === "failed" ? 1 : 0);
  if (failedCount > 0) {
    return { kind: "failed", count: failedCount };
  }
  const inProgressCount =
    (dimensions.conversation.state === "active" ? 1 : 0) +
    dimensions.backgroundWork.openCount +
    dimensions.backgroundWork.runningCount;
  if (inProgressCount > 0) {
    return { kind: "in_progress", count: inProgressCount };
  }
  if (dimensions.newOutcomes.count > 0) {
    return { kind: "new_outcome", count: dimensions.newOutcomes.count };
  }
  if (dimensions.unread.status === "known" && dimensions.unread.count > 0) {
    return { kind: "unread", count: dimensions.unread.count };
  }
  return null;
}

function indexThreads(
  threads: Iterable<ThreadAttentionInput> | undefined,
): ReadonlyMap<ThreadId, ThreadAttentionInput> {
  const byId = new Map<ThreadId, ThreadAttentionInput>();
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
): BotUnreadPresenceDimension {
  const rawUnread = unreadCountsByBotId?.[botId];
  if (rawUnread !== undefined) {
    return { status: "known", count: Math.max(0, Math.floor(rawUnread)) };
  }
  let hasReadState = false;
  let totalUnread = 0;
  for (const conversationId of collectBotConversationIds(domainState, botId)) {
    const readState = domainState.conversationReadStates[conversationId];
    if (readState === undefined) continue;
    hasReadState = true;
    totalUnread += Math.max(0, Math.floor(readState.unreadCount));
  }
  return hasReadState ? { status: "known", count: totalUnread } : { status: "unknown" };
}

function buildBotPresence(
  bot: Bot,
  input: BotPresenceSelectionInput,
  threadsById: ReadonlyMap<ThreadId, ThreadAttentionInput>,
  allAttentionItems: ReadonlyArray<PendingAttentionItem>,
): BotPresenceSummary {
  const conversation = resolveConversationPresence(input.domainState, bot.botId, threadsById);
  const backgroundWork = resolveBackgroundWorkPresence(input.domainState, bot.botId);
  const botAttentionItems = allAttentionItems.filter((item) => item.botId === bot.botId);
  const unviewed = selectUnviewedWorkDeliveriesForBot(input.domainState, bot.botId);
  const unread = resolveBotUnreadPresence(input.domainState, bot.botId, input.unreadCountsByBotId);
  const storedReadiness = input.domainState.botReadiness[bot.botId];
  const modelReadiness = selectBotModelReadiness(bot, input.providers, {
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    ...(storedReadiness === undefined ? {} : { fallbackReadiness: storedReadiness }),
  });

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
      isAnomaly: bot.lifecycle !== "active",
      deletionBarrierAt: bot.deletionBarrierAt,
      modelReadiness,
      hasModelWarning: modelReadiness.status === "unready",
    },
  };

  return {
    bot,
    primaryHint: resolvePrimaryHint(bot, dimensions),
    dimensions,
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
