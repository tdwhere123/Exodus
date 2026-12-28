import { toMobilePendingItem } from "./mobileAttention";
import type { ResolvedMobileConversationTarget } from "./conversation/target";
import { useAtomValue } from "@effect/atom-react";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  selectActiveRoomMemberBindings,
  canRetryDelivery,
  selectActiveRoomMembers,
  selectDeliveriesForMessage,
  selectMainBindingForBot,
  selectRoomById,
  selectRoomCoordinator,
  selectRoomTimelineMessages,
} from "@exodus/client-runtime/conversation";
import {
  derivePendingThreadRequests,
  deriveThreadQueue,
  type EnvironmentThreadState,
  type ThreadPendingApproval,
} from "@exodus/client-runtime/execution";
import {
  selectThreadQueueRuns,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { createTurnDiffQuery } from "@exodus/client-runtime/workspace";
import type { RichViewRecord } from "@exodus/contracts/content";
import type { ExecutionRuntimeRequest } from "@exodus/contracts/execution";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type {
  BotId,
  EnvironmentId,
  ProjectId,
  RoomId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import {
  exodusStreams,
  makeConversationDomainSlice,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { isComposerThinking } from "~/domains/interaction/queue/queueController";
import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import type {
  ComposerTargetBinding,
  RoomRecipientQueue,
} from "~/domains/interaction/composer/composerTypes";
import type { ConversationQueueState } from "~/domains/interaction/queue/queueTypes";
import { useQuietEnvironmentThreads, environmentThreadDetails } from "~/environments/threads";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import {
  projectMobileApprovalTurnItem,
  type MobileApprovalStatusLabels,
  type MobileApprovalTurnItemInput,
} from "./mobileApprovals";
import type { MobileAttentionThreadEntry } from "./mobileAttention";
import { useMobileConversationHistory } from "./conversation/mobileConversationHistory";
import { createRoomTimelineContentRenderer } from "~/domains/conversation/timeline/ConversationTimelineView";
import type { MobileProjectEntry } from "./mobileContacts";
import {
  mergeMobileDiffFiles,
  projectMobileArtifacts,
  projectTurnDiffSnapshotToMobileDiffFiles,
  projectTurnItemsToDiffFiles,
  resolveBoundProjectName,
} from "./mobileProjections";
import type {
  MobileChatTimelineItem,
  MobilePendingCard,
  MobileRoomDeliveryStatus,
  MobileRunningTask,
} from "./mobileState";

const IDLE_THREAD_ATOM = Atom.make(null);
const IDLE_SLICE_ATOM = Atom.make(null);
const turnDiffQueryAtom = createTurnDiffQuery(connectionAtomRuntime);

const MOBILE_CONVERSATION_LOOKUP_FIELDS = [
  "bots",
  "conversations",
  "bindings",
  "currentBindings",
  "rooms",
  "roomMembers",
] as const;

const MOBILE_CONVERSATION_WORK_FIELDS = ["workItems"] as const;

const mobileConversationDomainSlice = makeConversationDomainSlice(
  "mobile-conversation-slice",
  (projection, conversationId) => {
    const conversation = projection.state.conversations[conversationId] ?? null;
    if (conversation?.kind === "room") {
      const room = selectRoomById(projection.state, conversation.roomId) ?? null;
      return {
        status: projection.status,
        conversation,
        room,
        roomMembers: room ? selectActiveRoomMembers(projection.state, room.roomId) : [],
        roomMessages: room ? selectRoomTimelineMessages(projection.state, room.roomId) : [],
        roomBindings: room ? selectActiveRoomMemberBindings(projection.state, room.roomId) : [],
        domainState: projection.state,
      };
    }
    return {
      status: projection.status,
      conversation,
      room: null,
      roomMembers: [],
      roomMessages: [],
      roomBindings: [],
      domainState: projection.state,
    };
  },
);

/**
 * Pure resolver separating Room conversations from Bot Main conversations.
 * Project binding is derived strictly from the active Room or Bot Main binding (null when unbound).
 */
export function resolveMobileActiveConversation(input: {
  readonly domainState: DomainProjectionState;
  readonly activeBotId: string | null;
  readonly activeRoomId: string | null;
  readonly projects: readonly MobileProjectEntry[];
  readonly pendingCards: readonly MobilePendingCard[];
  readonly runningTasks: readonly MobileRunningTask[];
  readonly runningThreadIds?: ReadonlySet<string> | undefined;
}): ResolvedMobileConversationTarget {
  const scratchIds = new Set(
    input.projects.filter((project) => project.isScratch === true).map((project) => project.id),
  );
  const isScratch = (projectId: ProjectId) => scratchIds.has(projectId);
  const unavailable: ResolvedMobileConversationTarget = {
    kind: input.activeRoomId ? "room" : "main",
    conversationId: null,
    botId: null,
    roomId: null,
    threadId: null,
    bindingVersion: null,
    botVersion: null,
    projectId: null,
    projectName: null,
    activeConversation: null,
    roomCoordinatorBotId: null,
    roomCoordinatorName: null,
    roomMemberBotIds: [],
  };

  if (input.activeRoomId) {
    const room = selectRoomById(input.domainState, input.activeRoomId as RoomId);
    if (room) {
      const members = selectActiveRoomMembers(input.domainState, room.roomId)
        .map((member) => selectBotById(input.domainState, member.botId))
        .filter((entry): entry is NonNullable<typeof entry> => entry?.lifecycle === "active");
      const coordinator = selectRoomCoordinator(input.domainState, room.roomId);
      const coordinatorBot = coordinator?.isValid ? coordinator.bot : null;
      const roomProjectId =
        room.projectId !== null && !isScratch(room.projectId) ? room.projectId : null;
      const roomProjectName = resolveBoundProjectName(roomProjectId, input.projects);
      const roomBindings = selectActiveRoomMemberBindings(input.domainState, room.roomId);
      const isRunning = roomBindings.some(
        (binding) => input.runningThreadIds?.has(binding.threadId) === true,
      );
      const pendingCount = input.pendingCards.filter(
        (card) => card.roomId === room.roomId || card.conversationId === room.conversationId,
      ).length;

      return {
        kind: "room",
        conversationId: room.conversationId,
        botId: coordinatorBot?.botId ?? null,
        roomId: room.roomId,
        threadId: null,
        bindingVersion: null,
        botVersion: null,
        projectId: roomProjectId,
        projectName: roomProjectName,
        roomCoordinatorBotId: coordinatorBot?.botId ?? null,
        roomCoordinatorName: coordinatorBot?.name ?? null,
        roomMemberBotIds: members.map((member) => member.botId),
        activeConversation: {
          kind: "room",
          conversationId: room.conversationId,
          roomId: room.roomId,
          title: room.name,
          coordinatorName: coordinatorBot?.name ?? null,
          memberAvatars: members.map((member) => ({
            id: member.botId,
            name: member.name,
            avatar: member.avatar ?? null,
          })),
          projectName: roomProjectName,
          pendingCount,
          isRunning,
        },
      };
    }
    return unavailable;
  }

  const resolvedBotId = input.activeBotId as BotId | null;
  if (!resolvedBotId) return unavailable;
  const bot = selectBotById(input.domainState, resolvedBotId);
  if (!bot || bot.lifecycle !== "active") return unavailable;
  const mainConversation = Object.values(input.domainState.conversations).find(
    (conv) => conv.kind === "main" && conv.botId === resolvedBotId,
  );
  const binding = selectMainBindingForBot(input.domainState, resolvedBotId, isScratch);
  const projectId =
    binding?.projectId != null && !isScratch(binding.projectId) ? binding.projectId : null;
  const projectName = resolveBoundProjectName(projectId, input.projects);
  const pendingCount = input.pendingCards.filter(
    (card) =>
      (mainConversation && card.conversationId === mainConversation.conversationId) ||
      (card.botId === resolvedBotId && card.roomId == null),
  ).length;
  const isRunning =
    input.runningTasks.some((task) => task.botId === resolvedBotId) ||
    (binding?.threadId != null && input.runningThreadIds?.has(binding.threadId) === true);

  return {
    kind: "main",
    conversationId: mainConversation?.conversationId ?? null,
    botId: resolvedBotId,
    roomId: null,
    threadId: binding?.threadId ?? null,
    bindingVersion: binding?.version ?? null,
    botVersion: bot?.version ?? null,
    projectId,
    projectName,
    roomCoordinatorBotId: null,
    roomCoordinatorName: null,
    roomMemberBotIds: [],
    activeConversation: bot
      ? {
          kind: "main",
          conversationId: mainConversation?.conversationId ?? null,
          botId: bot.botId,
          title: bot.name,
          avatar: bot.avatar ?? null,
          projectName,
          pendingCount,
          isRunning,
        }
      : null,
  };
}

/**
 * Pure timeline projector for a single Bot Main thread.
 * Shows ONLY messages, work logs, and approvals belonging to this thread — never injects
 * unrelated global pending cards from other Bots or Rooms.
 */
export function projectMainConversationTimeline(input: {
  readonly projection: {
    readonly messages: ReadonlyArray<{
      readonly id: string;
      readonly role: string;
      readonly text: string;
      readonly attachments?: readonly import("@exodus/contracts/content").ChatAttachment[];
      readonly streaming?: boolean;
    }>;
    readonly turnItems: Parameters<typeof derivePendingThreadRequests>[0]["turnItems"];
    readonly runtimeRequests?: readonly ExecutionRuntimeRequest[] | undefined;
  } | null;
  readonly liveApprovals: readonly ThreadPendingApproval[];
  readonly approvalLabels: MobileApprovalStatusLabels;
  readonly activeThreadRef?: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  } | null;
  readonly windowItems?: readonly TimelineWindowItem[];
}): readonly MobileChatTimelineItem[] {
  const { projection, liveApprovals, approvalLabels } = input;
  if (!projection && !input.windowItems) return [];
  const messages =
    input.windowItems?.flatMap(({ item }) =>
      item.type === "user_message" || item.type === "assistant_message"
        ? [
            {
              id: item.messageId,
              role: item.type === "user_message" ? "user" : "assistant",
              text: item.text,
              attachments: item.attachments,
              streaming: item.type === "assistant_message" && item.streaming,
            },
          ]
        : [],
    ) ?? projection!.messages;
  const turnItems = input.windowItems?.map(({ item }) => item) ?? projection!.turnItems;
  const assistantItems = new Map(
    turnItems.flatMap((item) =>
      item.type === "assistant_message" ? [[item.messageId, item] as const] : [],
    ),
  );
  const messageThreads = new Map(input.windowItems?.map((row) => [row.messageId, row.threadId]));

  const timelineItems: MobileChatTimelineItem[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      timelineItems.push({
        id: message.id,
        kind: "user",
        text: message.text,
        attachments: message.attachments,
      });
    } else if (
      message.role === "assistant" &&
      (message.text.trim() || message.streaming || message.attachments?.length)
    ) {
      const item = assistantItems.get(
        message.id as import("@exodus/contracts/protocol/identity").MessageId,
      );
      const ref = input.activeThreadRef && {
        ...input.activeThreadRef,
        threadId:
          messageThreads.get(
            message.id as import("@exodus/contracts/protocol/identity").MessageId,
          ) ?? input.activeThreadRef.threadId,
      };
      timelineItems.push({
        id: message.id,
        kind: "assistant",
        text: message.text,
        attachments: message.attachments,
        publicationStatus: message.streaming ? "publishing" : "committed",
        ...(message.streaming && ref && item ? { liveText: { ...ref, itemId: item.id } } : {}),
      });
    }
  }

  const workRows: Array<{ id: string; icon: "wrench" | "check" | "clock"; label: string }> = [];
  for (const turnItem of turnItems) {
    if (turnItem.type === "approval_request") {
      timelineItems.push({
        id: turnItem.id,
        kind: "approval",
        approval: projectMobileApprovalTurnItem(
          turnItem,
          liveApprovals,
          approvalLabels,
          projection?.runtimeRequests,
        ),
      });
    } else if (turnItem.type === "file_change") {
      workRows.push({
        id: turnItem.id,
        icon: "wrench",
        label: turnItem.title ?? turnItem.fileName,
      });
    } else if ("title" in turnItem && typeof turnItem.title === "string" && turnItem.title) {
      workRows.push({
        id: turnItem.id,
        icon: "check",
        label: turnItem.title,
      });
    }
  }

  if (workRows.length > 0) {
    timelineItems.push({ id: "thread-worklog", kind: "worklog", workRows: workRows.slice(-4) });
  }

  return timelineItems;
}

/**
 * Pure timeline projector for a Room conversation.
 * Renders Room messages, @mentions, versioned RecipientDeliveries,
 * and pending approvals scoped strictly to THIS Room's member threads.
 */
export function projectRoomConversationTimeline(input: {
  readonly environmentId?: EnvironmentId | null;
  readonly domainState: DomainProjectionState;
  readonly roomId: RoomId;
  readonly roomPendingCards: readonly MobilePendingCard[];
  readonly pendingBadgeLabel: string;
}): readonly MobileChatTimelineItem[] {
  const messages = selectRoomTimelineMessages(input.domainState, input.roomId);
  const timelineItems: MobileChatTimelineItem[] = [];

  for (const message of messages) {
    if (message.publicationStatus === "deleted") continue;
    const mentions = message.mentions.flatMap((mention) => {
      if (mention.kind === "bot") {
        const botName =
          mention.label ?? selectBotById(input.domainState, mention.botId)?.name ?? mention.botId;
        return [`@${botName}`];
      }
      const label = mention.label ?? mention.path ?? mention.sourceRef?.sourceId;
      return label ? [label] : [];
    });

    if (message.author.kind === "user") {
      const deliveries: MobileRoomDeliveryStatus[] = selectDeliveriesForMessage(
        input.domainState,
        message.messageId,
      )
        .filter((delivery) => delivery.roomId === input.roomId)
        .map((delivery) => ({
          deliveryId: delivery.deliveryId,
          canRetry: canRetryDelivery(delivery, input.domainState),
          version: delivery.version,
          recipientBotId: delivery.recipientBotId,
          recipientName:
            selectBotById(input.domainState, delivery.recipientBotId)?.name ??
            delivery.recipientBotId,
          status: delivery.status,
          errorMessage: delivery.errorMessage ?? null,
        }));
      timelineItems.push({
        id: message.messageId,
        kind: "user",
        text: message.bodyText,
        ...(message.recordOnly ? { recordOnly: true } : {}),
        ...(input.environmentId &&
        !input.domainState.replaying &&
        !input.domainState.resync &&
        !input.domainState.pendingSnapshot
          ? { roomDeliveryScope: { environmentId: input.environmentId, roomId: input.roomId } }
          : {}),
        ...(mentions.length > 0 ? { mentions } : {}),
        ...(deliveries.length > 0 ? { deliveries } : {}),
      });
    } else if (message.author.kind === "bot") {
      const bot = selectBotById(input.domainState, message.author.botId);
      if (
        message.bodyText.trim().length > 0 ||
        message.publicationStatus === "publishing" ||
        message.nativeSource !== null
      ) {
        timelineItems.push({
          id: message.messageId,
          kind: "assistant",
          text: message.bodyText,
          authorName: bot?.name ?? message.author.botId,
          authorAvatar: bot?.avatar ?? null,
          publicationStatus: message.publicationStatus,
          ...(mentions.length > 0 ? { mentions } : {}),
        });
      }
    } else if (message.bodyText.trim().length > 0) {
      timelineItems.push({
        id: message.messageId,
        kind: "system",
        text: message.bodyText,
      });
    }
  }

  for (const pending of input.roomPendingCards)
    timelineItems.push(toMobilePendingItem(pending, input.pendingBadgeLabel));
  return timelineItems;
}

export function useMobileConversationData(input: {
  readonly environmentId: EnvironmentId | null;
  readonly activeBotId: string | null;
  readonly activeRoomId: string | null;
  readonly projects: readonly MobileProjectEntry[];
  readonly pendingCards: readonly MobilePendingCard[];
  readonly runningTasks: readonly MobileRunningTask[];
  readonly runningThreadIds: ReadonlySet<string>;
  readonly threadsById: ReadonlyMap<ThreadId, MobileAttentionThreadEntry>;
}) {
  const gt = useGT();
  const resolveMessages = useMessages();
  const lookupDomain = useExodusDomainProjection(
    input.environmentId,
    MOBILE_CONVERSATION_LOOKUP_FIELDS,
  );
  const workDomain = useExodusDomainProjection(
    input.environmentId,
    MOBILE_CONVERSATION_WORK_FIELDS,
  );
  const listRichContent = useAtomCommand(exodusStreams.richContentList, { reportFailure: false });

  const target = resolveMobileActiveConversation({
    domainState: lookupDomain.state,
    activeBotId: input.activeBotId,
    activeRoomId: input.activeRoomId,
    projects: input.projects,
    pendingCards: input.pendingCards,
    runningTasks: input.runningTasks,
    runningThreadIds: input.runningThreadIds,
  });

  const conversationSlice = useAtomValue(
    input.environmentId && target.conversationId
      ? mobileConversationDomainSlice(input.environmentId, target.conversationId)
      : IDLE_SLICE_ATOM,
  );

  const activeThreadRef =
    input.environmentId && target.kind === "main" && target.threadId
      ? { environmentId: input.environmentId, threadId: target.threadId }
      : null;
  const threadDetail = useAtomValue(
    activeThreadRef ? environmentThreadDetails.quietThreadAtom(activeThreadRef) : IDLE_THREAD_ATOM,
  );
  const ready =
    conversationSlice?.status === "ready" &&
    !conversationSlice.domainState.replaying &&
    conversationSlice.domainState.resync === null &&
    conversationSlice.domainState.pendingSnapshot === null;
  const history = useMobileConversationHistory({
    environmentId: input.environmentId,
    target,
    state: conversationSlice?.domainState ?? lookupDomain.state,
    ready,
  });

  const [richViewsState, setRichViewsState] = useState<{
    readonly key: string;
    readonly views: readonly RichViewRecord[];
  }>({ key: "", views: [] });

  const richViewsKey =
    input.environmentId && target.conversationId
      ? `${input.environmentId}:${target.conversationId}`
      : "";

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- fetches persisted RichViewRecord list for active conversation artifacts
  useEffect(() => {
    if (!input.environmentId || !target.conversationId || !richViewsKey) return;
    let cancelled = false;
    void listRichContent({
      environmentId: input.environmentId,
      input: { conversationId: target.conversationId },
    }).then((result) => {
      if (cancelled || result._tag !== "Success") return;
      setRichViewsState({ key: richViewsKey, views: result.value.views });
    });
    return () => {
      cancelled = true;
    };
  }, [input.environmentId, listRichContent, richViewsKey, target.conversationId]);

  const activeRichViews = richViewsState.key === richViewsKey ? richViewsState.views : [];
  const projection = target.kind === "main" ? (threadDetail?.projection ?? null) : null;
  const userTurnCount =
    projection?.messages.filter((message) => message.role === "user").length ?? 0;

  const turnDiffQuery = useEnvironmentQuery(
    input.environmentId && target.kind === "main" && target.threadId && userTurnCount > 0
      ? turnDiffQueryAtom({
          environmentId: input.environmentId,
          input: {
            threadId: target.threadId,
            fromTurnCount: 0,
            toTurnCount: userTurnCount,
            ignoreWhitespace: false,
          },
        })
      : null,
    resolveMessages,
  );

  const activeThreadPendingRequests = projection ? derivePendingThreadRequests(projection) : null;
  const activeLiveApprovals = activeThreadPendingRequests?.approvals ?? [];

  const projectedTimeline: readonly MobileChatTimelineItem[] =
    target.kind === "room" && target.roomId && conversationSlice
      ? projectRoomConversationTimeline({
          environmentId: conversationSlice.status === "ready" ? input.environmentId : null,
          domainState: history.roomState,
          roomId: target.roomId,
          roomPendingCards: input.pendingCards.filter(
            (card) =>
              card.roomId === target.roomId || card.conversationId === target.conversationId,
          ),
          pendingBadgeLabel: gt("待审批"),
        })
      : projectMainConversationTimeline({
          projection,
          activeThreadRef,
          windowItems: history.nativeItems,
          liveApprovals: activeLiveApprovals,
          approvalLabels: {
            pending: gt("待审批"),
            completed: gt("已处理"),
            cancelled: gt("已取消"),
            expired: gt("已过期"),
            fallbackTitle: gt("等待审批确认"),
          },
        });

  const timelineItems: readonly MobileChatTimelineItem[] =
    target.kind === "main"
      ? [
          ...projectedTimeline,
          ...input.pendingCards
            .filter(
              (card) =>
                card.grantKind &&
                !card.roomId &&
                (card.conversationId
                  ? card.conversationId === target.conversationId
                  : card.botId === target.botId),
            )
            .map((card) => toMobilePendingItem(card, gt("待审批"))),
        ]
      : projectedTimeline;
  const turnItems = projection?.turnItems ?? [];
  const turnDiffFiles =
    target.kind === "main" && turnDiffQuery.data && turnDiffQuery.data.threadId === target.threadId
      ? projectTurnDiffSnapshotToMobileDiffFiles(
          turnDiffQuery.data,
          target.projectName ?? gt("工作区"),
        )
      : [];
  const diffFiles =
    target.kind === "main"
      ? mergeMobileDiffFiles(turnDiffFiles, projectTurnItemsToDiffFiles(turnItems))
      : [];

  const relevantWorkItems = Object.values(workDomain.state.workItems).filter(
    (item) =>
      item.artifacts.length > 0 &&
      (target.kind === "room"
        ? item.responsibleBotId !== null && target.roomMemberBotIds.includes(item.responsibleBotId)
        : !target.botId || item.responsibleBotId === target.botId) &&
      (target.projectId === null || item.projectId === null || item.projectId === target.projectId),
  );
  const artifacts = projectMobileArtifacts({
    turnItems,
    richViews: activeRichViews,
    workItems: relevantWorkItems,
  });

  const approvalTurnItems: ReadonlyArray<
    Pick<MobileApprovalTurnItemInput, "requestId" | "status">
  > = turnItems
    .filter((item) => item.type === "approval_request")
    .map((item) => ({ requestId: item.requestId, status: item.status }));

  const activeThreadRuntimeRequests: readonly ExecutionRuntimeRequest[] | undefined =
    projection?.runtimeRequests;

  return {
    target,
    ready,
    domainState: conversationSlice?.domainState ?? lookupDomain.state,
    timelineItems,
    history: history.history,
    roomMessages: history.roomState.roomMessages,
    renderRoomContent:
      input.environmentId && target.roomId && target.conversationId
        ? createRoomTimelineContentRenderer({
            state: history.roomState,
            roomId: target.roomId,
            environmentId: input.environmentId,
            conversationId: target.conversationId,
            readWindow: history.queries.windowAround,
            renderRichContent: undefined,
          })
        : undefined,
    diffFiles,
    artifacts,
    activeLiveApprovals,
    approvalTurnItems,
    activeThreadRuntimeRequests,
  };
}

function projectMobileQueues(
  target: ComposerTargetBinding | null,
  state: DomainProjectionState,
  threads: ReadonlyMap<ThreadId, EnvironmentThreadState>,
  online: boolean,
) {
  const project = (
    binding: ComposerTargetBinding | null,
    threadId: ThreadId | null,
    invalid = false,
  ): ConversationQueueState => {
    const base = createDefaultQueueState(binding, null, { status: "loading" });
    if (!binding) return { ...base, loadState: { status: "unbound" } };
    if (!online) return base;
    if (invalid) return { ...base, loadState: { status: "error" } };
    if (!threadId) {
      if (
        binding.kind === "room" &&
        binding.recipientBindings?.some(({ botId }) => botId === binding.recipientBotIds[0])
      )
        return base;
      return { ...base, loadState: { status: "no_thread" } };
    }
    const detail = threads.get(threadId);
    if (!detail) return base;
    if (detail.status === "deleted" || detail.error._tag === "Some")
      return { ...base, loadState: { status: "error" } };
    if (detail.status === "absent") return { ...base, loadState: { status: "no_thread" } };
    if (detail.status !== "live" || detail.data._tag === "None") return base;
    const thread = detail.data.value;
    const runs = selectThreadQueueRuns(state, threadId);
    if (thread.thread.id !== threadId || runs === null) return base;
    const { activeRun, activeRunCanSteer, entries, userPaused } = deriveThreadQueue({
      ...thread,
      runs,
    });
    return {
      ...base,
      threadId,
      loadState: { status: "ready" },
      activeRun: activeRun?.activeAttemptId
        ? {
            runId: activeRun.id,
            attemptVersion: activeRun.activeAttemptId,
            canSteer: activeRunCanSteer,
          }
        : null,
      pausedQueue: {
        isPaused: userPaused,
        pauseVersion: thread.thread.queuePause?.version ?? 1,
        heldCount: entries.length,
      },
      queuedItems: entries.map(({ run, message, hasEditableText, canSteer }) => ({
        runId: run.id,
        revision: run.queueRevision ?? 0,
        text: message?.text ?? "",
        status: "queued",
        hasEditableText,
        hasOutputSchema: run.outputSchema !== undefined,
        canSteer,
        attachmentsCount: message?.attachments?.length ?? 0,
      })),
    };
  };

  // A member can still be replying after the user selects different recipients.
  const members: RoomRecipientQueue[] =
    target?.kind === "room"
      ? target.activeMemberBotIds.map((botId) => {
          const bindingId =
            target.recipientBindings?.find((entry) => entry.botId === botId)?.bindingId ?? null;
          const threadId = bindingId ? (state.bindings[bindingId]?.threadId ?? null) : null;
          return {
            botId,
            bindingId,
            queueState: project({ ...target, recipientBotIds: [botId] }, threadId),
          };
        })
      : [];
  const roomRecipientQueues =
    target?.kind === "room"
      ? target.recipientBotIds.flatMap((id) => members.filter(({ botId }) => botId === id))
      : undefined;
  const main = target?.kind === "main" ? selectMainBindingForBot(state, target.botId) : null;
  const queueState =
    target?.kind === "room"
      ? (roomRecipientQueues?.[0]?.queueState ??
        createDefaultQueueState(target, null, { status: "unbound" }))
      : project(target, main?.threadId ?? null, main?.status === "invalidated");
  const queues = target?.kind === "room" ? members.map((entry) => entry.queueState) : [queueState];
  const addressed = roomRecipientQueues?.map((entry) => entry.queueState) ?? [queueState];
  return {
    queueState,
    roomRecipientQueues,
    paused: addressed.some((queue) => queue.pausedQueue.isPaused),
    unavailable: addressed.some(
      ({ loadState }) => loadState?.status === "error" || loadState?.status === "loading",
    ),
    controls: queues.flatMap((queue) => {
      if (!queue.activeRun && !queue.pausedQueue.isPaused) return [];
      const name =
        queue.scope.kind === "room_member"
          ? (state.bots[queue.scope.botId]?.name ?? queue.scope.botId)
          : null;
      const thread = queue.threadId ? threads.get(queue.threadId) : undefined;
      return [{ queue, name, thinking: thread !== undefined && isComposerThinking(thread, queue) }];
    }),
  };
}

export function useMobileQueues(
  environmentId: EnvironmentId | null,
  target: ComposerTargetBinding | null,
  state: DomainProjectionState,
  online: boolean,
) {
  const ids =
    target?.kind === "room"
      ? (target.recipientBindings?.map(({ bindingId }) => state.bindings[bindingId]?.threadId) ??
        [])
      : [target?.kind === "main" ? selectMainBindingForBot(state, target.botId)?.threadId : null];
  const threads = useQuietEnvironmentThreads(
    environmentId,
    ids.filter((id) => id != null),
  );
  return projectMobileQueues(target, state, threads, online);
}
