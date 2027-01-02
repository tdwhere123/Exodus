import { toMobilePendingItem } from "./mobileAttention";
import type { ResolvedMobileConversationTarget } from "./conversation/target";
import { useAtomValue } from "@effect/atom-react";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  selectActiveRoomMemberBindings,
  selectActiveRoomMembers,
  selectMainBindingForBot,
  selectRoomById,
  selectRoomCoordinator,
  selectRoomTimelineMessages,
} from "@exodus/client-runtime/conversation";
import {
  derivePendingThreadRequests,
  deriveThreadQueue,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import {
  selectThreadQueueRuns,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { createTurnDiffQuery } from "@exodus/client-runtime/workspace";
import type { ExecutionRuntimeRequest } from "@exodus/contracts/execution";
import type {
  BotId,
  EnvironmentId,
  ProjectId,
  RoomId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { makeConversationDomainSlice, useExodusDomainProjection } from "~/environments/exodus";
import { isComposerThinking } from "~/domains/interaction/queue/queueController";
import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import type {
  ComposerTargetBinding,
  RoomRecipientQueue,
} from "~/domains/interaction/composer/composerTypes";
import type { ConversationQueueState } from "~/domains/interaction/queue/queueTypes";
import { useQuietEnvironmentThreads, environmentThreadDetails } from "~/environments/threads";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { type MobileApprovalTurnItemInput } from "./mobileApprovals";
import {
  buildTimelineRows,
  createRoomTimelineContentRenderer,
  projectRoomTimelineMessages,
  renderTimelineRichContent,
  roomTimelineRows,
  useConversationRichViews,
  useAcceptedComposerHandoffs,
  deriveViewportReadTarget,
  timelineRequestArrivalSnapshot,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import type { MobileAttentionThreadEntry } from "./mobileAttention";
import { useMainBotPresence } from "~/domains/relations/avatar/neighborPresence";
import { useMobileArtifactHistory } from "./conversation/mobileArtifactHistory";
import { useMobileConversationHistory } from "./conversation/mobileConversationHistory";
import type { MobileProjectEntry } from "./mobileContacts";
import {
  mergeMobileDiffFiles,
  projectMobileArtifacts,
  projectTurnDiffSnapshotToMobileDiffFiles,
  projectTurnItemsToDiffFiles,
  resolveBoundProjectName,
} from "./mobileProjections";
import type { MobileChatTimelineItem, MobilePendingCard, MobileRunningTask } from "./mobileState";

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
const MOBILE_ARTIFACT_HISTORY_FIELDS = [
  ...MOBILE_CONVERSATION_WORK_FIELDS,
  "workAttempts",
  "workDeliveries",
  "workRevision",
  "bindings",
  "bots",
  "conversations",
  "projectGrantRequests",
] as const;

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

export function useMobileConversationData(input: {
  readonly environmentId: EnvironmentId | null;
  readonly artifactHistoryVisible: boolean;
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
    input.artifactHistoryVisible ? MOBILE_ARTIFACT_HISTORY_FIELDS : MOBILE_CONVERSATION_WORK_FIELDS,
  );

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
  const threadStatus = useAtomValue(
    activeThreadRef ? environmentThreadDetails.statusAtom(activeThreadRef) : IDLE_THREAD_ATOM,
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

  const mainPresence = useMainBotPresence(
    input.environmentId,
    conversationSlice?.domainState ?? lookupDomain.state,
    target.kind === "main" ? target.botId : null,
    ready,
  );
  const richViews = useConversationRichViews(input.environmentId, target.conversationId);
  const renderRichContentSlot = (
    row: import("@exodus/contracts/conversation").TimelineWindowItem,
  ) =>
    renderTimelineRichContent({
      row,
      environmentId: input.environmentId,
      conversationId: target.conversationId ?? undefined,
      persistedViewsById: richViews.viewsById,
      persistedViewsStatus: richViews.status,
      actionReceipts: richViews.actionReceipts,
      onReconcileActionReceipts: richViews.reloadActionReceipts,
      replayingViewIds: richViews.replayingViewIds,
      failedViewIds: richViews.failedViewIds,
      onRequestViewReplay: richViews.requestReplay,
      onSaveView: richViews.saveView,
    });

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

  const roomMessages =
    target.kind === "room" && target.roomId
      ? projectRoomTimelineMessages(history.roomState, target.roomId)
      : [];
  const acceptedHandoffs = useAcceptedComposerHandoffs(
    input.environmentId,
    input.environmentId !== null &&
      (target.kind === "main" || (target.kind === "room" && target.roomId !== null))
      ? target.conversationId
      : null,
    target.kind === "room" && target.roomId
      ? { kind: "room", roomId: target.roomId, messages: roomMessages }
      : { kind: "native", items: history.nativeWindow.items },
  );
  const timelineRows =
    target.kind === "room" && target.roomId
      ? roomTimelineRows(roomMessages)
      : buildTimelineRows(
          history.nativeWindow,
          (id) => input.projects.find((project) => project.id === id)?.title,
          true,
        );
  const readContext =
    ready && input.environmentId !== null && target.conversationId !== null
      ? {
          environmentId: input.environmentId,
          conversationId: target.conversationId,
          target: deriveViewportReadTarget(
            target.kind === "main" ? history.nativeWindow.items : [],
            roomMessages,
            history.readState,
            history.cursorItem,
          ),
          isViewingHistory: history.isViewingHistory,
          isReadBlocked: history.isReadBlocked,
          returnToLatest: history.returnToLatest,
        }
      : undefined;
  const timelineItems: readonly MobileChatTimelineItem[] = input.pendingCards
    .filter((card) =>
      target.kind === "room"
        ? target.roomId !== null &&
          (card.roomId === target.roomId ||
            (target.conversationId !== null && card.conversationId === target.conversationId))
        : card.grantKind &&
          !card.roomId &&
          target.conversationId !== null &&
          (card.conversationId
            ? card.conversationId === target.conversationId
            : target.botId !== null && card.botId === target.botId),
    )
    .map((card) => toMobilePendingItem(card, gt("Pending approval")));
  const turnItems = projection?.turnItems ?? [];
  const turnDiffFiles =
    target.kind === "main" && turnDiffQuery.data && turnDiffQuery.data.threadId === target.threadId
      ? projectTurnDiffSnapshotToMobileDiffFiles(
          turnDiffQuery.data,
          target.projectName ?? gt("Workspace"),
        )
      : [];
  const diffFiles =
    target.kind === "main"
      ? mergeMobileDiffFiles(turnDiffFiles, projectTurnItemsToDiffFiles(turnItems))
      : [];

  const artifactHistory = useMobileArtifactHistory({
    environmentId: input.environmentId,
    conversationId: target.conversationId,
    visible: input.artifactHistoryVisible,
    ready,
    failed: conversationSlice?.status === "error",
    state: workDomain.state,
  });
  const artifacts = projectMobileArtifacts({
    conversationId: target.conversationId,
    turnItems,
    richViews: [...richViews.viewsById.values()],
    workItems: artifactHistory.workItems,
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
    timelineRows,
    readContext,
    mainPresence,
    acceptedHandoffs: !history.isViewingHistory
      ? acceptedHandoffs
      : { ...acceptedHandoffs, missing: [] },
    timelineEnvironmentId: target.kind === "room" && !ready ? null : input.environmentId,
    resolveRoomBotName: (botId: BotId) => history.roomState.bots[botId]?.name,
    renderRichContentSlot,
    onOpenTimelineAnchor: history.openAnchor,
    requestArrival:
      ready &&
      target.kind === "main" &&
      target.threadId &&
      threadStatus === "live" &&
      history.retentionKey !== null &&
      projection !== null
        ? timelineRequestArrivalSnapshot(
            JSON.stringify([history.retentionKey, target.threadId, target.bindingVersion]),
            projection.runtimeRequests,
          )
        : null,
    runtimeRequestStatusById: new Map(
      activeThreadRuntimeRequests?.map((request) => [request.id, request.status]),
    ),
    history: history.history,
    renderRoomContent:
      ready && input.environmentId && target.roomId && target.conversationId
        ? createRoomTimelineContentRenderer({
            state: history.roomState,
            roomId: target.roomId,
            environmentId: input.environmentId,
            conversationId: target.conversationId,
            readWindow: history.queries.windowAround,
            renderRichContent: renderRichContentSlot,
          })
        : undefined,
    diffFiles,
    artifacts,
    artifactHistory: artifactHistory.view,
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
