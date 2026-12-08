import {
  selectAllBotsPresence,
  selectMainBot,
  type BotPresenceJumpTarget,
  type BotPresenceSummary,
  type BotPresenceThreadInput,
} from "@exodus/client-runtime/bot";
import {
  selectActiveRoomMembers,
  selectMainConversationForBot,
  selectRoomCoordinator,
  selectRoomTimelineMessages,
  selectRooms,
} from "@exodus/client-runtime/conversation";
import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import {
  selectWorkItemsForBot,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { pendingAttentionItems, type PendingAttentionItem } from "@exodus/client-runtime/work";
import type { ServerProvider } from "@exodus/contracts/host";
import type { BotId, ConversationId, ProjectId, RoomId } from "@exodus/contracts/protocol/identity";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { resolveNeighborPortrait } from "../avatar/NeighborAvatar";
import type { BotContact, BotLifecycle, ContactIdentity, RoomContact } from "./contactsTypes";

export interface ContactsProjectLike {
  readonly id: ProjectId;
  readonly title: string;
}

export interface ContactsThreadInput extends BotPresenceThreadInput {
  readonly latestVisibleMessage?: {
    readonly text: string;
    readonly updatedAt?: unknown;
  } | null;
  readonly source?: {
    readonly latestVisibleMessage?: {
      readonly text: string;
      readonly updatedAt?: unknown;
    } | null;
  };
}

export interface MapDomainProjectionToContactsInput {
  readonly domainState: DomainProjectionState;
  readonly observationState?: ObservationProjectionState | undefined;
  readonly providers?: ReadonlyArray<ServerProvider> | null | undefined;
  readonly threads?: Iterable<ContactsThreadInput> | undefined;
  readonly physicalResourceWait?: PhysicalResourceWaitSummary | null | undefined;
  readonly physicalResourceAdmission?:
    | Pick<PhysicalResourceAdmissionProjectionSnapshotSchema, "operations">
    | null
    | undefined;
  readonly projects?: ReadonlyArray<ContactsProjectLike> | undefined;
  readonly latestMessagePreviewByConversationId?:
    | Readonly<Record<string, string | null | undefined>>
    | undefined;
  readonly bioByBotId?: Readonly<Record<string, string | undefined>> | undefined;
  readonly resolve?: MessageResolver | undefined;
}

export interface MappedContactsProjection {
  readonly bots: ReadonlyArray<BotContact>;
  readonly activeBots: ReadonlyArray<BotContact>;
  readonly archivedBots: ReadonlyArray<BotContact>;
  readonly rooms: ReadonlyArray<RoomContact>;
  readonly mainBotId: BotId | null;
  readonly botIdByConversationId: ReadonlyMap<ConversationId, BotId>;
  readonly roomIdByConversationId: ReadonlyMap<ConversationId, RoomId>;
  readonly conversationIdByBotId: ReadonlyMap<BotId, ConversationId>;
  readonly conversationIdByRoomId: ReadonlyMap<RoomId, ConversationId>;
}

export type PresenceDimensionTone = "default" | "warning" | "error" | "muted";

export interface PresenceDimensionRow {
  readonly key:
    | "conversation"
    | "backgroundWork"
    | "pendingAttention"
    | "newOutcomes"
    | "unread"
    | "lifecycle";
  readonly label: string;
  readonly value: string;
  readonly tone?: PresenceDimensionTone | undefined;
}

function botSortRank(summary: BotPresenceSummary, mainBotId: BotId | null): number {
  if (summary.bot.botId === mainBotId) return 0;
  if (summary.bot.lifecycle === "active") return 1;
  return summary.bot.lifecycle === "deleting" ? 2 : 3;
}

function mapBotLifecycle(summary: BotPresenceSummary): BotLifecycle {
  if (summary.dimensions.lifecycle.state === "archived") return "archived";
  if (summary.dimensions.lifecycle.state === "deleting") return "deleting";
  return summary.dimensions.lifecycle.hasModelWarning ? "unready" : "ready";
}

function resolveBotFailedReason(
  domainState: DomainProjectionState,
  summary: BotPresenceSummary,
  resolve: MessageResolver,
): string | undefined {
  if (summary.dimensions.backgroundWork.hasFailure) {
    const failedWork = selectWorkItemsForBot(domainState, summary.bot.botId).find(
      (item) => item.status === "waiting" && item.waitingReason === "failed",
    );
    return failedWork?.title ?? failedWork?.goal ?? resolve(msg("Background task failed"));
  }
  return summary.dimensions.conversation.state === "failed"
    ? resolve(msg("Last turn failed"))
    : undefined;
}

function resolveBotRunningPreview(
  domainState: DomainProjectionState,
  summary: BotPresenceSummary,
  resolve: MessageResolver,
): string | undefined {
  const { backgroundWork } = summary.dimensions;
  const conversation = summary.mainConversation;
  const activeWorkers = backgroundWork.runningCount + backgroundWork.openCount;
  if (conversation.isRunning && activeWorkers > 0) {
    return resolve(msg("Replying · {count} working", { count: activeWorkers }));
  }
  if (conversation.isRunning) return resolve(msg("Replying…"));
  if (backgroundWork.runningCount > 0) {
    const runningWork = selectWorkItemsForBot(domainState, summary.bot.botId).find(
      (item) => item.status === "running",
    );
    return runningWork?.title ?? runningWork?.goal ?? resolve(msg("Working in background…"));
  }
  if (backgroundWork.openCount > 0) return resolve(msg("Starting background task…"));
  if (conversation.queuedCount > 0) {
    return resolve(msg("{count} queued", { count: conversation.queuedCount }));
  }
  return undefined;
}

function resolveBotResultPreview(
  domainState: DomainProjectionState,
  summary: BotPresenceSummary,
  resolve: MessageResolver,
): string | undefined {
  const { newOutcomes } = summary.dimensions;
  if (!newOutcomes.hasNew) return undefined;
  const firstWorkItemId = newOutcomes.workItemIds[0];
  const workItem = firstWorkItemId ? domainState.workItems[firstWorkItemId] : undefined;
  return workItem
    ? (workItem.title ?? workItem.goal)
    : resolve(msg("{count} new outcomes", { count: newOutcomes.count }));
}

function deriveThreadMessagePreviewByConversationId(
  domainState: DomainProjectionState,
  threads: Iterable<ContactsThreadInput> | undefined,
): ReadonlyMap<ConversationId, string> {
  const previews = new Map<ConversationId, string>();
  if (threads === undefined) return previews;
  const threadById = new Map<string, ContactsThreadInput>();
  for (const thread of threads) {
    threadById.set(thread.id, thread);
  }
  for (const current of Object.values(domainState.currentBindings)) {
    const binding = domainState.bindings[current.bindingId];
    if (!binding?.conversationId) continue;
    const thread = threadById.get(binding.threadId);
    const text = (thread?.latestVisibleMessage ?? thread?.source?.latestVisibleMessage)?.text
      .replace(/\s+/g, " ")
      .trim();
    if (text) {
      previews.set(binding.conversationId, text);
    }
  }
  return previews;
}

function resolveRoomBlockingReason(
  domainState: DomainProjectionState,
  room: ReturnType<typeof selectRooms>[number],
  attentionItems: ReadonlyArray<PendingAttentionItem>,
  resolve: MessageResolver,
): string | null {
  for (const item of attentionItems) {
    if (item.target.kind === "conversation" && item.target.conversationId === room.conversationId) {
      return item.title.trim() || resolve(msg("Waiting for you"));
    }
    if (item.workItemId !== null) {
      const workItem = domainState.workItems[item.workItemId];
      if (workItem?.origin.conversationId === room.conversationId) {
        return item.title.trim() || resolve(msg("Waiting for you"));
      }
    }
    if (item.projectGrantRequestId !== undefined) {
      const request = domainState.projectGrantRequests[item.projectGrantRequestId];
      if (request?.conversationId === room.conversationId) {
        return item.title.trim() || resolve(msg("Waiting for you"));
      }
    }
  }
  return null;
}

function mapBotPresenceToContact(
  domainState: DomainProjectionState,
  summary: BotPresenceSummary,
  input: MapDomainProjectionToContactsInput,
  fallbackPreviews: ReadonlyMap<ConversationId, string>,
  resolve: MessageResolver,
): BotContact {
  const { bot, dimensions, mainConversation: privateConversation } = summary;
  const portrait = resolveNeighborPortrait(bot.avatar, "headshot");
  const mainConversation = selectMainConversationForBot(domainState, bot.botId);
  const conversationId = mainConversation?.conversationId ?? dimensions.conversation.conversationId;
  const lifecycle = mapBotLifecycle(summary);
  const blockingReason = dimensions.pendingAttention.hasPending
    ? (dimensions.pendingAttention.items[0]?.title ?? resolve(msg("Waiting for you")))
    : null;
  const failedReason = resolveBotFailedReason(domainState, summary, resolve);
  const unreadCount = dimensions.unread.status === "known" ? dimensions.unread.count : null;
  const running =
    privateConversation.isRunning ||
    privateConversation.queuedCount > 0 ||
    dimensions.backgroundWork.inProgress;
  const runningPreview = running
    ? resolveBotRunningPreview(domainState, summary, resolve)
    : undefined;
  const resultPreview = resolveBotResultPreview(domainState, summary, resolve);
  const latestMessagePreview =
    conversationId !== null
      ? (input.latestMessagePreviewByConversationId?.[conversationId] ??
        fallbackPreviews.get(conversationId) ??
        null)
      : null;

  return {
    id: bot.botId,
    displayName: bot.name,
    ...(portrait.src ? { portraitSrc: portrait.src } : {}),
    ...(portrait.opticalCenter ? { opticalCenter: portrait.opticalCenter } : {}),
    conversationId,
    bio: input.bioByBotId?.[bot.botId] ?? "",
    chatting: privateConversation.isRunning || privateConversation.state === "active",
    lifecycleState: lifecycle,
    lifecycle,
    blockingReason,
    ...(failedReason ? { failedReason } : {}),
    unreadCount,
    latestMessagePreview,
    running,
    ...(runningPreview ? { runningPreview } : {}),
    ...(resultPreview ? { resultPreview } : {}),
    presence: summary,
  };
}

function mapRoomToContact(
  domainState: DomainProjectionState,
  room: ReturnType<typeof selectRooms>[number],
  projectById: ReadonlyMap<ProjectId, ContactsProjectLike>,
  attentionItems: ReadonlyArray<PendingAttentionItem>,
  input: MapDomainProjectionToContactsInput,
  runningThreadIds: ReadonlySet<string>,
  resolve: MessageResolver,
): RoomContact {
  const members: ContactIdentity[] = selectActiveRoomMembers(domainState, room.roomId).map(
    (member) => {
      const bot = domainState.bots[member.botId];
      const portrait = resolveNeighborPortrait(bot?.avatar, "headshot");
      return {
        id: member.botId,
        displayName: bot?.name ?? member.botId,
        ...(portrait.src ? { portraitSrc: portrait.src } : {}),
        ...(portrait.opticalCenter ? { opticalCenter: portrait.opticalCenter } : {}),
      };
    },
  );
  const coordinator = selectRoomCoordinator(domainState, room.roomId);
  const readState = domainState.conversationReadStates[room.conversationId];
  const unreadCount =
    readState === undefined ? null : Math.max(0, Math.floor(readState.unreadCount));
  const latestMessage = [...selectRoomTimelineMessages(domainState, room.roomId)]
    .reverse()
    .find((entry) => entry.publicationStatus !== "deleted" && entry.bodyText.trim().length > 0);
  const latestMessagePreview =
    input.latestMessagePreviewByConversationId?.[room.conversationId] ??
    latestMessage?.bodyText.trim() ??
    null;

  let running = false;
  let failedReason: string | undefined;
  for (const delivery of Object.values(domainState.recipientDeliveries)) {
    const deliveryRoomId =
      delivery.roomId ?? domainState.roomMessages[delivery.messageId]?.roomId ?? null;
    if (deliveryRoomId !== room.roomId) continue;
    if (
      delivery.status === "native_accepted" &&
      delivery.nativeAcceptance !== null &&
      runningThreadIds.has(delivery.nativeAcceptance.threadId)
    ) {
      running = true;
    } else if (delivery.status === "rejected" && failedReason === undefined) {
      failedReason = delivery.errorMessage?.trim() || resolve(msg("Delivery failed"));
    }
  }

  const blockingReason = resolveRoomBlockingReason(domainState, room, attentionItems, resolve);
  const projectName = room.projectId ? projectById.get(room.projectId)?.title : undefined;
  return {
    id: room.roomId,
    displayName: room.name,
    conversationId: room.conversationId,
    members,
    coordinatorId: coordinator?.isValid ? coordinator.botId : null,
    projectId: room.projectId,
    ...(projectName ? { projectName } : {}),
    blockingReason,
    ...(failedReason ? { failedReason } : {}),
    unreadCount,
    latestMessagePreview,
    running,
  };
}

export function mapDomainProjectionToContacts(
  input: MapDomainProjectionToContactsInput,
): MappedContactsProjection {
  const resolve = input.resolve ?? m;
  const mainBotId = selectMainBot(input.domainState)?.botId ?? null;
  const threadsList = input.threads ? [...input.threads] : undefined;
  const fallbackPreviews = deriveThreadMessagePreviewByConversationId(
    input.domainState,
    threadsList,
  );
  const attentionItems = pendingAttentionItems({
    domainState: input.domainState,
    ...(input.observationState === undefined ? {} : { observationState: input.observationState }),
    ...(threadsList === undefined ? {} : { threads: threadsList }),
    resolve,
  });
  const summaries = selectAllBotsPresence({
    domainState: input.domainState,
    ...(input.observationState === undefined ? {} : { observationState: input.observationState }),
    ...(input.providers === undefined ? {} : { providers: input.providers }),
    ...(threadsList === undefined ? {} : { threads: threadsList }),
    attentionItems,
    ...(input.physicalResourceWait === undefined
      ? {}
      : { physicalResourceWait: input.physicalResourceWait }),
    ...(input.physicalResourceAdmission === undefined
      ? {}
      : { physicalResourceAdmission: input.physicalResourceAdmission }),
  })
    .filter((summary) => summary.bot.lifecycle !== "deleted")
    .sort((left, right) => botSortRank(left, mainBotId) - botSortRank(right, mainBotId));

  const activeBots: BotContact[] = [];
  const archivedBots: BotContact[] = [];
  const botIdByConversationId = new Map<ConversationId, BotId>();
  const conversationIdByBotId = new Map<BotId, ConversationId>();

  for (const summary of summaries) {
    const contact = mapBotPresenceToContact(
      input.domainState,
      summary,
      input,
      fallbackPreviews,
      resolve,
    );
    (summary.bot.lifecycle === "active" ? activeBots : archivedBots).push(contact);
    const mainConv = selectMainConversationForBot(input.domainState, summary.bot.botId);
    if (mainConv !== null) {
      botIdByConversationId.set(mainConv.conversationId, summary.bot.botId);
      conversationIdByBotId.set(summary.bot.botId, mainConv.conversationId);
    }
  }
  for (const conversation of Object.values(input.domainState.conversations)) {
    if (conversation.kind === "fork" && !botIdByConversationId.has(conversation.conversationId)) {
      botIdByConversationId.set(conversation.conversationId, conversation.botId);
    }
  }

  const projectById = new Map<ProjectId, ContactsProjectLike>(
    (input.projects ?? []).map((project) => [project.id, project]),
  );
  // A native delivery receipt is durable, including after its run completes.
  // Derive live activity from the thread instead of treating the receipt as live.
  const runningStatuses = new Set(["preparing", "starting", "running"]);
  const runningThreadIds = new Set(
    (threadsList ?? [])
      .filter(
        (thread) =>
          thread.runs?.some(({ status }) => runningStatuses.has(status)) ??
          (runningStatuses.has(thread.runtime?.status ?? "") ||
            runningStatuses.has(thread.latestRun?.status ?? "")),
      )
      .map((thread) => thread.id),
  );
  const roomIdByConversationId = new Map<ConversationId, RoomId>();
  const conversationIdByRoomId = new Map<RoomId, ConversationId>();
  const rooms = selectRooms(input.domainState).map((room) => {
    roomIdByConversationId.set(room.conversationId, room.roomId);
    conversationIdByRoomId.set(room.roomId, room.conversationId);
    return mapRoomToContact(
      input.domainState,
      room,
      projectById,
      attentionItems,
      input,
      runningThreadIds,
      resolve,
    );
  });

  return {
    bots: [...activeBots, ...archivedBots],
    activeBots,
    archivedBots,
    rooms,
    mainBotId,
    botIdByConversationId,
    roomIdByConversationId,
    conversationIdByBotId,
    conversationIdByRoomId,
  };
}

function formatConversationDimension(
  presence: BotPresenceSummary,
  resolve: MessageResolver,
): { readonly value: string; readonly tone: PresenceDimensionTone } {
  const conv = presence.dimensions.conversation;
  const parts: string[] = [];
  if (conv.isRunning) parts.push(resolve(msg("Replying")));
  else if (conv.state === "waiting") parts.push(resolve(msg("Waiting")));
  else if (conv.state === "failed") parts.push(resolve(msg("Failed")));
  else if (conv.state === "invalidated") parts.push(resolve(msg("Binding invalidated")));
  else if (conv.state === "unbound") parts.push(resolve(msg("Not started")));
  else if (conv.state === "unknown") parts.push(resolve(msg("Unknown")));

  if (conv.queuedCount > 0) parts.push(resolve(msg("{count} queued", { count: conv.queuedCount })));
  if (conv.isPausedQueue) {
    parts.push(
      conv.pausedQueueCount > 0
        ? resolve(msg("Queue paused ({count})", { count: conv.pausedQueueCount }))
        : resolve(msg("Queue paused")),
    );
  }
  if (conv.resourceWaitReason !== null) parts.push(resolve(msg("Waiting on resource")));
  if (parts.length === 0) return { value: resolve(msg("Idle")), tone: "muted" };
  const tone: PresenceDimensionTone =
    conv.state === "failed"
      ? "error"
      : conv.isPausedQueue || conv.resourceWaitReason !== null || conv.state === "invalidated"
        ? "warning"
        : "default";
  return { value: parts.join(" · "), tone };
}

function formatBackgroundWorkDimension(
  presence: BotPresenceSummary,
  resolve: MessageResolver,
): { readonly value: string; readonly tone: PresenceDimensionTone } {
  const work = presence.dimensions.backgroundWork;
  const otherWaiting =
    work.waitingCount - work.waitingApprovalCount - work.failedCount - work.unknownOutcomeCount;
  const parts = [
    work.runningCount > 0 && resolve(msg("{count} running", { count: work.runningCount })),
    work.openCount > 0 && resolve(msg("{count} starting", { count: work.openCount })),
    work.waitingApprovalCount > 0 &&
      resolve(msg("{count} awaiting approval", { count: work.waitingApprovalCount })),
    otherWaiting > 0 && resolve(msg("{count} waiting", { count: otherWaiting })),
    work.failedCount > 0 && resolve(msg("{count} failed", { count: work.failedCount })),
    work.unknownOutcomeCount > 0 &&
      resolve(msg("{count} unknown", { count: work.unknownOutcomeCount })),
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0) return { value: resolve(msg("Idle")), tone: "muted" };
  return {
    value: parts.join(" · "),
    tone: work.hasFailure ? "error" : work.waitingCount > 0 ? "warning" : "default",
  };
}

function formatLifecycleDimension(
  presence: BotPresenceSummary,
  resolve: MessageResolver,
): { readonly value: string; readonly tone: PresenceDimensionTone } {
  const { state, modelReadiness, hasModelWarning } = presence.dimensions.lifecycle;
  if (state === "archived") return { value: resolve(msg("Archived")), tone: "muted" };
  if (state === "deleting") return { value: resolve(msg("Deleting…")), tone: "warning" };
  if (state === "deleted") return { value: resolve(msg("Deleted")), tone: "muted" };
  if (hasModelWarning && modelReadiness.status === "unready") {
    const reasonLabel = {
      unconfigured: resolve(msg("Model not configured")),
      provider_unavailable: resolve(msg("Provider unavailable")),
      model_unavailable: resolve(msg("Model unavailable")),
      effort_unavailable: resolve(msg("Effort unavailable")),
    }[modelReadiness.reason];
    return { value: reasonLabel, tone: "warning" };
  }
  return { value: resolve(msg("Ready")), tone: "default" };
}

export function formatBotPresenceDimensions(
  presence: BotPresenceSummary,
  resolve: MessageResolver = m,
): ReadonlyArray<PresenceDimensionRow> {
  const conv = formatConversationDimension(presence, resolve);
  const work = formatBackgroundWorkDimension(presence, resolve);
  const lifecycle = formatLifecycleDimension(presence, resolve);
  const { pendingAttention, newOutcomes, unread } = presence.dimensions;
  const pendingValue = pendingAttention.hasPending
    ? pendingAttention.items[0]?.title
      ? `${pendingAttention.count} · ${pendingAttention.items[0].title}`
      : resolve(msg("{count} pending", { count: pendingAttention.count }))
    : resolve(msg("None"));

  return [
    { key: "conversation", label: resolve(msg("Conversation")), ...conv },
    { key: "backgroundWork", label: resolve(msg("Background work")), ...work },
    {
      key: "pendingAttention",
      label: resolve(msg("Waiting for you")),
      value: pendingValue,
      tone: pendingAttention.hasPending ? "warning" : "muted",
    },
    {
      key: "newOutcomes",
      label: resolve(msg("New outcomes")),
      value: newOutcomes.hasNew
        ? resolve(msg("{count} new", { count: newOutcomes.count }))
        : resolve(msg("None")),
      tone: newOutcomes.hasNew ? "default" : "muted",
    },
    {
      key: "unread",
      label: resolve(msg("Unread")),
      value: unread.status === "known" ? String(unread.count) : resolve(msg("Unknown")),
      tone: unread.status === "known" && unread.count > 0 ? "default" : "muted",
    },
    { key: "lifecycle", label: resolve(msg("Lifecycle")), ...lifecycle },
  ];
}

export function presenceJumpKey(target: BotPresenceJumpTarget, index: number): string {
  switch (target.kind) {
    case "lifecycle_anomaly":
      return `${target.kind}:${target.botId}:${target.reason}`;
    case "pending_attention":
      return `${target.kind}:${target.attentionItemId}`;
    case "paused_queue":
    case "resource_wait":
    case "failed_conversation":
      return `${target.kind}:${target.conversationId}:${target.threadId}:${index}`;
    case "failed_work":
    case "background_work":
      return `${target.kind}:${target.workItemId}`;
    case "unread":
      return `${target.kind}:${target.conversationId}`;
    case "new_outcome":
      return `${target.kind}:${target.deliveryId}`;
  }
}

export function describePresenceJumpTarget(
  presence: BotPresenceSummary,
  target: BotPresenceJumpTarget,
  resolve: MessageResolver = m,
): string {
  switch (target.kind) {
    case "lifecycle_anomaly":
      return target.target === "model_settings"
        ? resolve(msg("Configure model"))
        : resolve(msg("Open Bot settings"));
    case "pending_attention": {
      const item = presence.dimensions.pendingAttention.items.find(
        (entry) => entry.id === target.attentionItemId,
      );
      return item?.title ?? resolve(msg("Review pending item"));
    }
    case "paused_queue":
      return target.pausedCount > 0
        ? resolve(msg("Paused queue ({count})", { count: target.pausedCount }))
        : resolve(msg("Paused queue"));
    case "resource_wait":
      return resolve(msg("Inspect resource wait"));
    case "failed_work":
      return resolve(msg("Inspect failed worker"));
    case "background_work":
      return resolve(msg("Open background worker"));
    case "failed_conversation":
      return resolve(msg("Open failed conversation"));
    case "unread":
      return resolve(msg("Jump to unread ({count})", { count: target.count }));
    case "new_outcome":
      return resolve(msg("View new outcome"));
  }
}
