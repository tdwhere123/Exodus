import { useAtomValue } from "@effect/atom-react";
import { selectPendingProjectGrantRequests } from "@exodus/client-runtime/access";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  mergeRoomHistoryIntoProjection,
  sameRoomTimelineRecords,
  selectActiveRoomMembers,
  selectChapterAnchorsForConversation,
  selectConversationReadState,
  selectForkById,
  selectMainBindingForBot,
  selectRoomById,
  selectSegmentBindingsForConversation,
} from "@exodus/client-runtime/conversation";
import type { EnvironmentThreadState } from "@exodus/client-runtime/execution";
import { timelineRequestArrivalSnapshot } from "./requests/useTimelineRequestArrival";
import { threadKey } from "@exodus/client-runtime/protocol/identity";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import type { ExecutionRuntimeRequest } from "@exodus/contracts/execution";
import type {
  ConversationId,
  EnvironmentId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { readHistoryPreview, type ReadHistoryPreview } from "../history/historyCitation";
import { RoomAvatarStack } from "~/domains/relations/avatar/RoomAvatarStack";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProjects } from "~/environments/entities";
import {
  selectThreadQueueRuns,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { isTimelineThinking } from "~/domains/interaction/queue/queueController";
import {
  makeConversationDomainSlice,
  newExodusRequestId,
  readExodusDomainProjection,
  useExodusDispatchCommand,
  type ExodusProjectionStatus,
} from "~/environments/exodus";
import { environmentCatalog } from "~/connection/catalog";
import { environmentSession, useEnvironmentScope } from "~/environments/access";
import { environmentThreadDetails, useEnvironmentThread } from "~/environments/threads";

import { createRoomTimelineContentRenderer } from "../room/delivery/RoomTimelineContent";
import { projectRoomTimelineMessages } from "../room/delivery/roomDeliveryController";
import { ConversationEmptyState } from "./ConversationEmptyState";
import {
  ConversationTimelineContent,
  type TimelineNativeThreadState,
  type TimelineSlotProps,
  type TimelineSource,
} from "./ConversationTimelineContent";
import { TimelineProjectAccessCard } from "./requests/TimelineProjectAccessCard";
import { useTimelineRuntimeRequestResponder } from "./requests/useTimelineRuntimeRequestResponder";
import { liveItemsAtom } from "./live/timelineLiveItems";
import { useTimelineQueries } from "./timelineQueries";
import { useRoomHistoryWindow } from "../room/delivery/useRoomHistoryWindow";
import {
  timelineHistoryEpoch,
  timelineRetentionKey,
  timelineSessionPermissionKey,
} from "./useTimelineWindow";

export interface ConnectedConversationTimelineProps extends TimelineSlotProps {
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
}

function toTimelineNativeThreadState(
  hasActiveBinding: boolean,
  state: EnvironmentThreadState,
): TimelineNativeThreadState {
  if (!hasActiveBinding) return { kind: "unbound" };
  if (Option.isSome(state.error)) {
    return { kind: "error", message: state.error.value };
  }
  if (state.status === "deleted") {
    return { kind: "error" };
  }
  if (state.status === "absent") {
    return { kind: "absent" };
  }
  if (state.status === "live" && Option.isSome(state.data)) {
    return { kind: "ready" };
  }
  return { kind: "loading" };
}

function selectTimelineDomain(
  { status, state }: ExodusProjectionStatus<DomainProjectionState>,
  conversationId: ConversationId,
) {
  const conversation = state.conversations[conversationId];
  const fork = conversation?.kind === "fork" ? selectForkById(state, conversationId) : null;
  const mainBinding =
    conversation?.kind === "main" ? selectMainBindingForBot(state, conversation.botId) : null;
  const rawActiveBinding =
    conversation?.kind === "main"
      ? mainBinding
      : fork?.status === "active"
        ? (state.bindings[fork.bindingId] ?? null)
        : null;
  return {
    status,
    queueRuns:
      rawActiveBinding?.status === "valid" && rawActiveBinding.conversationId === conversationId
        ? selectThreadQueueRuns(state, rawActiveBinding.threadId)
        : null,
    currentMain:
      mainBinding?.conversationId === conversationId && mainBinding.status === "valid"
        ? mainBinding
        : undefined,
    conversation,
    fork,
    rawActiveBinding,
    bindings: selectSegmentBindingsForConversation(state, conversationId),
    conversationBindings: Object.values(state.bindings).filter(
      (binding) => binding.conversationId === conversationId,
    ),
    readState: selectConversationReadState(state, conversationId),
    chapterAnchors: selectChapterAnchorsForConversation(state, conversationId),
    mainBot: conversation?.kind === "main" ? selectBotById(state, conversation.botId) : undefined,
    forkBot: conversation?.kind === "fork" ? selectBotById(state, conversation.botId) : undefined,
    roomProjection: conversation?.kind === "room" ? { state, roomId: conversation.roomId } : null,
    pendingProjectAccess: selectPendingProjectGrantRequests(state, {
      conversationId,
      targetKind: "project_access",
    }).map((request) => ({
      request,
      botName: state.bots[request.botId]?.name ?? String(request.botId),
    })),
  };
}

const timelineDomain = makeConversationDomainSlice("timeline-domain", selectTimelineDomain, {
  queueRuns: (a, b) =>
    a === b ||
    (a !== null &&
      b !== null &&
      a.length === b.length &&
      a.every((run, index) => run === b[index])),
  roomProjection: (a, b) =>
    a === b ||
    (a !== null &&
      b !== null &&
      a.roomId === b.roomId &&
      sameRoomTimelineRecords(a.state, b.state, a.roomId)),
  pendingProjectAccess: (a, b) =>
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return (
        other !== undefined && item.request === other.request && item.botName === other.botName
      );
    }),
});

export function ConnectedConversationTimeline({
  conversationId,
  environmentId,
  visible,
  ...slots
}: ConnectedConversationTimelineProps) {
  const {
    status,
    currentMain,
    queueRuns,
    conversation,
    fork,
    rawActiveBinding,
    bindings,
    conversationBindings,
    readState,
    chapterAnchors,
    mainBot,
    forkBot,
    roomProjection,
    pendingProjectAccess,
  } = useAtomValue(timelineDomain(environmentId, conversationId));
  const roomState = roomProjection?.state;
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const queries = useTimelineQueries(environmentId, conversationId);
  const responder = useTimelineRuntimeRequestResponder(environmentId);
  const projects = useProjects();
  const activeBinding = rawActiveBinding?.status === "valid" ? rawActiveBinding : null;
  const liveItems = useAtomValue(
    liveItemsAtom(
      visible
        ? JSON.stringify({
            activeBindingId: activeBinding?.bindingId ?? null,
            bindings: bindings.map(({ bindingId, threadId }) => [
              bindingId,
              threadKey({ environmentId, threadId }),
            ]),
          })
        : '{"activeBindingId":null,"bindings":[]}',
    ),
  );
  const activeThreadState = useEnvironmentThread(
    visible && activeBinding ? environmentId : null,
    visible && activeBinding ? activeBinding.threadId : null,
    { quiet: true },
  );
  const activeWork =
    activeThreadState.status === "live" &&
    Option.isSome(activeThreadState.data) &&
    activeThreadState.data.value.runs.some(
      (run) =>
        run.status === "preparing" ||
        run.status === "starting" ||
        run.status === "running" ||
        run.status === "waiting",
    );
  const nativeThreadState = toTimelineNativeThreadState(activeBinding !== null, activeThreadState);
  const runtimeRequestStatusById:
    | ReadonlyMap<RuntimeRequestId, ExecutionRuntimeRequest["status"]>
    | undefined = Option.isSome(activeThreadState.data)
    ? new Map(
        activeThreadState.data.value.runtimeRequests.map((request) => [request.id, request.status]),
      )
    : undefined;

  const environmentGeneration = useAtomValue(
    environmentCatalog.sessionGenerationAtom(environmentId),
  );
  const sessionPermissions = useAtomValue(
    environmentSession.sessionStateAtom(environmentId),
    (result) => (result._tag === "Success" ? timelineSessionPermissionKey(result.value) : null),
  );
  const historyEpoch = timelineHistoryEpoch(conversationBindings);
  const retentionKey =
    sessionPermissions === null
      ? null
      : timelineRetentionKey({
          environmentId,
          environmentGeneration,
          sessionPermissions,
        });
  const cursor = readState?.cursor ?? null;
  const ready = status === "ready";
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const connected = useAtomValue(
    environmentCatalog.stateAtom(environmentId),
    (result) => result._tag === "Success" && result.value.phase === "connected",
  );
  const hasProjection = status === "ready" || status === "syncing";
  // Reads the projection when a citation opens, not the one this render saw.
  const activeRoomId = conversation?.kind === "room" ? conversation.roomId : null;
  const roomHistory = useRoomHistoryWindow({
    environmentId,
    roomId: activeRoomId,
    roomNextSeq:
      activeRoomId !== null && roomState ? (roomState.rooms[activeRoomId]?.nextSeq ?? null) : null,
    liveRoomMessages: roomState?.roomMessages,
    streamId: roomState?.cursor?.streamId ?? null,
    retentionKey,
    visible: visible && ready,
    readRoomHistory: queries.roomHistory,
  });
  const effectiveRoomState =
    activeRoomId !== null && roomState
      ? mergeRoomHistoryIntoProjection(roomState, activeRoomId, roomHistory)
      : roomState;
  const readCitation: ReadHistoryPreview = useStableCallback((target, signal) =>
    readHistoryPreview(
      readExodusDomainProjection(environmentId),
      queries.windowAround,
      target,
      signal,
      queries.roomHistory,
    ),
  );
  const source: TimelineSource =
    status === "error" || (ready && !conversation)
      ? { kind: "error" }
      : !hasProjection || !conversation
        ? { kind: "loading" }
        : conversation.kind === "room" && effectiveRoomState
          ? {
              kind: "room",
              roomId: conversation.roomId,
              messages: projectRoomTimelineMessages(effectiveRoomState, conversation.roomId),
              resolveBotName: (botId) => effectiveRoomState.bots[botId]?.name,
              renderContent: visible
                ? createRoomTimelineContentRenderer({
                    state: effectiveRoomState,
                    roomId: conversation.roomId,
                    conversationId,
                    environmentId,
                    readWindow: queries.windowAround,
                    renderRichContent: slots.renderRichContentSlot,
                  })
                : undefined,
              hasOlder: roomHistory.hasOlder,
              hasNewer: roomHistory.hasNewer,
              isAnchored: roomHistory.mode === "anchored",
              pendingPage: roomHistory.pending,
              failedPage: roomHistory.failed !== null,
              onLoadOlder: roomHistory.loadOlder,
              onLoadNewer: roomHistory.loadNewer,
              onJumpToRoomSeq: roomHistory.jumpToSeq,
              onReturnToLatest: roomHistory.returnToLatest,
              onRetryHistory: roomHistory.retry,
              searchTransport: queries.searchTransport,
            }
          : activeBinding === null && bindings.length === 0
            ? { kind: "unbound" }
            : {
                kind: "native",
                isMainConversation: conversation?.kind === "main",
                writableMain:
                  ready && connected && canOperate && mainBot?.lifecycle === "active"
                    ? currentMain
                    : undefined,
                chapterAnchors,
                queries,
                liveItems,
                runtimeRequestStatusById,
                requestArrival:
                  ready &&
                  connected &&
                  canOperate &&
                  retentionKey !== null &&
                  activeThreadState.status === "live" &&
                  activeBinding !== null &&
                  Option.isSome(activeThreadState.data) &&
                  Option.isNone(activeThreadState.error)
                    ? timelineRequestArrivalSnapshot(
                        JSON.stringify([
                          retentionKey,
                          activeBinding.bindingId,
                          activeBinding.threadId,
                        ]),
                        activeThreadState.data.value.runtimeRequests,
                      )
                    : null,
                hasActiveBinding: activeBinding !== null,
                activeWork,
                thinking:
                  visible && ready && connected && isTimelineThinking(activeThreadState, queueRuns),
                activeThreadState: nativeThreadState,
                onRetryActiveThread: activeBinding
                  ? () =>
                      appAtomRegistry.refresh(
                        environmentThreadDetails.stateAtom({
                          environmentId,
                          threadId: activeBinding.threadId,
                        }),
                      )
                  : undefined,
                projectName: (id) =>
                  projects.find(
                    (project) => project.environmentId === environmentId && project.id === id,
                  )?.title,
              };
  const room =
    conversation?.kind === "room" && roomState
      ? selectRoomById(roomState, conversation.roomId)
      : null;
  const defaultEmptyState = mainBot ? (
    <ConversationEmptyState
      kind="main"
      botName={mainBot.name}
      portrait={
        <NeighborAvatar
          variant="half-body"
          size={156}
          surface="welcome"
          avatar={mainBot.avatar ?? null}
          name={mainBot.name}
          decorative
        />
      }
    />
  ) : room && roomState ? (
    <ConversationEmptyState
      kind="room"
      botName={room.name}
      portrait={
        <RoomAvatarStack
          members={selectActiveRoomMembers(roomState, room.roomId).map((member) => {
            const bot = selectBotById(roomState, member.botId);
            return {
              id: member.botId,
              name: bot?.name ?? member.botId,
              avatar: bot?.avatar ?? null,
            };
          })}
          coordinatorId={room.coordinatorBotId}
          size={40}
          maxVisible={4}
          surface="canvas"
          decorative
        />
      }
    />
  ) : fork ? (
    <ConversationEmptyState
      kind="fork"
      botName={fork.title || forkBot?.name || ""}
      portrait={
        forkBot ? (
          <NeighborAvatar
            variant="half-body"
            size={132}
            avatar={forkBot.avatar ?? null}
            name={forkBot.name}
            decorative
          />
        ) : undefined
      }
    />
  ) : undefined;

  const envProjects = projects.filter((project) => project.environmentId === environmentId);
  const projectAccessTail =
    ready && pendingProjectAccess.length > 0 ? (
      <div className="grid gap-2.5">
        {pendingProjectAccess.map(({ request, botName }) => {
          const matchedProject =
            request.projectId === null
              ? undefined
              : envProjects.find((project) => project.id === request.projectId);
          const projectPath =
            request.requestedWorkspaceRoot ??
            matchedProject?.workspaceRoot ??
            matchedProject?.title ??
            String(request.projectId ?? "");
          return (
            <TimelineProjectAccessCard
              key={request.requestId}
              request={request}
              botName={botName}
              projectPath={projectPath}
              projectTitle={matchedProject?.title}
              isMainConversation={conversation?.kind === "main"}
              onDispatchEnvelope={(envelope) => dispatch(environmentId, envelope)}
            />
          );
        })}
      </div>
    ) : null;
  const combinedTailContent =
    projectAccessTail !== null && slots.tailContent !== undefined ? (
      <div className="grid gap-2.5">
        {projectAccessTail}
        {slots.tailContent}
      </div>
    ) : (
      (projectAccessTail ?? slots.tailContent)
    );

  return (
    <ConversationTimelineContent
      enableMatters={ready && retentionKey !== null}
      {...(defaultEmptyState !== undefined ? { emptyState: defaultEmptyState } : {})}
      {...slots}
      {...(combinedTailContent !== undefined ? { tailContent: combinedTailContent } : {})}
      onRespondRuntimeRequest={slots.onRespondRuntimeRequest ?? responder.respondToRuntimeRequest}
      onRetryRun={slots.onRetryRun ?? responder.retryFailedRun}
      conversationId={conversationId}
      environmentId={environmentId}
      visible={visible}
      source={source}
      readHistoryPreview={visible && ready && retentionKey !== null ? readCitation : undefined}
      readState={readState ? { ...readState, cursor } : null}
      dispatch={async (envelope) => {
        const result = await dispatch(environmentId, envelope);
        if (result._tag === "Failure") throw Cause.squash(result.cause);
        return result.value;
      }}
      requestId={newExodusRequestId}
      retentionKey={retentionKey}
      historyEpoch={historyEpoch}
    />
  );
}
