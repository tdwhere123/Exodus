import type { BotPresenceJumpTarget } from "@exodus/client-runtime/bot";
import type { EnvironmentThreadShell } from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  BotId,
  ConversationId,
  EnvironmentId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { T, useGT, useMessages } from "gt-react";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type PointerEvent,
} from "react";

import {
  enqueuePendingHistoryJump,
  publishConversationSearchQuery,
  readConversationSearchFocusRequest,
  roomTimelineMessageKey,
  subscribeConversationSearch,
} from "~/domains/conversation/history/historyNavigationSignals";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import type { ViewProps } from "~/space/viewRegistry";
import { useProjects, useQuietThreadShells } from "~/environments/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/environments/environments";
import {
  useExodusDomainProjection,
  useExodusObservationProjection,
  useExodusPassivePhysicalResource,
} from "~/environments/exodus";
import { Skeleton } from "~/ui/layout/skeleton";
import type { ContactsRailProps } from "./contactsTypes";
import { ContactsRail } from "./ContactsRail";
import { mapDomainProjectionToContacts } from "./contactsProjection";
import {
  conversationSearchTitles,
  planPreviewChatHits,
  useContactChatSearch,
} from "./useContactChatSearch";
import "./contacts.css";

export interface ContactsViewProps extends ViewProps<"contacts"> {
  readonly environmentId?: EnvironmentId | null;
  readonly navigation?: ContactsRailProps["navigation"];
  readonly collapsed?: boolean;
  readonly interactionStore?: InteractionTargetStore;
  readonly onSelectConversation?: (conversationId: ConversationId) => void;
  readonly onConversationPointerDown?:
    | ((id: ConversationId, event: PointerEvent<HTMLButtonElement>) => void)
    | undefined;
  readonly onRenameBot?: (botId: BotId) => void;
  readonly onOpenConfig?: (botId: BotId) => void;
  readonly onOpenCompanion?: (botId: BotId) => void;
  readonly onOpenPersona?: (botId: BotId) => void;
  readonly onArchiveBot?: (botId: BotId) => void;
  readonly onRestoreBot?: (botId: BotId) => void;
  readonly onDeleteBot?: (botId: BotId) => void;
  readonly onOpenRoomConfig?: (roomId: RoomId) => void;
  readonly onOpenRoomCompanion?: (roomId: RoomId) => void;
  readonly onCreateBot?: () => void;
  readonly onCreateRoom?: () => void;
  readonly onJumpPresenceTarget?: (botId: BotId, target: BotPresenceJumpTarget) => void;
  readonly onOpenResource?: (resource: ResourceRef) => void;
  readonly footerSlot?: ReactNode;
  readonly onRevealSearch?: () => void;
}

function resolveDefaultJumpConversationId(target: BotPresenceJumpTarget): ConversationId | null {
  switch (target.kind) {
    case "paused_queue":
    case "resource_wait":
    case "failed_conversation":
    case "unread":
      return target.conversationId;
    case "pending_attention":
      return target.conversationId;
    default:
      return null;
  }
}

function buildLatestMessagePreviewByConversationId(
  domainState: DomainProjectionState,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): Readonly<Record<string, string>> {
  const threadById = new Map(threads.map((thread) => [thread.id, thread]));
  const previews: Record<string, string> = {};

  for (const current of Object.values(domainState.currentBindings)) {
    const binding = domainState.bindings[current.bindingId];
    if (!binding?.conversationId) continue;
    const text = threadById
      .get(binding.threadId)
      ?.source.latestVisibleMessage?.text.replace(/\s+/g, " ")
      .trim();
    if (text) {
      previews[binding.conversationId] = text;
    }
  }

  const latestTimestampByConversationId = new Map<string, string>();
  for (const binding of Object.values(domainState.bindings)) {
    if (!binding.conversationId || previews[binding.conversationId]) continue;
    const latestMessage = threadById.get(binding.threadId)?.source.latestVisibleMessage;
    const text = latestMessage?.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const updatedAt = String(latestMessage?.updatedAt ?? binding.updatedAt ?? "");
    const previousTimestamp = latestTimestampByConversationId.get(binding.conversationId);
    if (previousTimestamp === undefined || updatedAt > previousTimestamp) {
      latestTimestampByConversationId.set(binding.conversationId, updatedAt);
      previews[binding.conversationId] = text;
    }
  }

  return previews;
}

export default function ContactsView({
  environmentId,
  navigation,
  collapsed = false,
  interactionStore = defaultInteractionTargetStore,
  onSelectConversation,
  onConversationPointerDown,
  onRenameBot,
  onOpenConfig,
  onOpenCompanion,
  onOpenPersona,
  onArchiveBot,
  onRestoreBot,
  onDeleteBot,
  onOpenRoomConfig,
  onOpenRoomCompanion,
  onCreateBot,
  onCreateRoom,
  onJumpPresenceTarget,
  onOpenResource,
  footerSlot,
  onRevealSearch,
}: ContactsViewProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId === undefined ? primaryEnvironmentId : environmentId;
  const domain = useExodusDomainProjection(targetEnvironmentId);
  const observation = useExodusObservationProjection(targetEnvironmentId);
  const physicalResource = useExodusPassivePhysicalResource(targetEnvironmentId);
  const providersByEnvironment = useEnvironmentProviders();
  const allProjects = useProjects();
  const allThreadShells = useQuietThreadShells();
  const activeTarget = useActiveInteractionTarget(interactionStore);
  const [chatQuery, setChatQuery] = useState("");
  const searchFocusRequest = useSyncExternalStore(
    subscribeConversationSearch,
    readConversationSearchFocusRequest,
    readConversationSearchFocusRequest,
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the open conversation highlights and steps through this same query
  useEffect(() => {
    publishConversationSearchQuery(chatQuery);
  }, [chatQuery]);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- closing contacts must not keep highlighting a conversation
  useEffect(() => () => publishConversationSearchQuery(""), []);
  const chatConversationIds = Object.values(domain.state.conversations).map(
    (conversation) => conversation.conversationId,
  );
  const chatTitles = conversationSearchTitles(domain.state);
  const chatSearch = useContactChatSearch({
    environmentId: targetEnvironmentId,
    query: chatQuery,
    conversationIds: chatConversationIds,
    activeConversationId: activeTarget?.conversationId ?? null,
    titles: chatTitles,
  });

  const providers =
    targetEnvironmentId === null ? undefined : providersByEnvironment.get(targetEnvironmentId);
  const projects =
    targetEnvironmentId === null
      ? []
      : allProjects.filter((project) => project.environmentId === targetEnvironmentId);
  const threads =
    targetEnvironmentId === null
      ? []
      : allThreadShells.filter((thread) => thread.environmentId === targetEnvironmentId);

  const latestMessagePreviewByConversationId = buildLatestMessagePreviewByConversationId(
    domain.state,
    threads,
  );

  const projected = mapDomainProjectionToContacts({
    domainState: domain.state,
    observationState: observation.state,
    providers,
    threads,
    physicalResourceWait: physicalResource.waitSummary,
    physicalResourceAdmission: physicalResource.admission.state,
    projects,
    latestMessagePreviewByConversationId,
    resolve: resolveMessage,
  });

  const isEmpty = projected.bots.length === 0 && projected.rooms.length === 0;
  if (domain.status === "error" && isEmpty) {
    return (
      <nav
        data-relation="contacts-rail"
        aria-label={gt("Contacts")}
        data-collapsed={collapsed}
        data-has-footer={footerSlot ? "" : undefined}
      >
        <div data-relation="contacts-scroll">
          <div data-relation="contacts-state" role="alert">
            <p data-relation="contact-empty">
              <T>Unable to load contacts</T>
            </p>
          </div>
        </div>
        {footerSlot ? <div data-relation="contacts-footer">{footerSlot}</div> : null}
      </nav>
    );
  }

  if (
    (targetEnvironmentId === null || domain.status === "idle" || domain.status === "loading") &&
    isEmpty
  ) {
    return (
      <nav
        aria-busy="true"
        data-relation="contacts-rail"
        aria-label={gt("Contacts")}
        data-collapsed={collapsed}
        data-has-footer={footerSlot ? "" : undefined}
      >
        <div data-relation="contacts-scroll">
          <div data-relation="contacts-state">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-4/5" />
          </div>
        </div>
        {footerSlot ? <div data-relation="contacts-footer">{footerSlot}</div> : null}
      </nav>
    );
  }

  const selected =
    activeTarget === null
      ? undefined
      : projected.botIdByConversationId.has(activeTarget.conversationId)
        ? ({
            kind: "bot",
            id: projected.botIdByConversationId.get(activeTarget.conversationId)!,
          } as const)
        : projected.roomIdByConversationId.has(activeTarget.conversationId)
          ? ({
              kind: "room",
              id: projected.roomIdByConversationId.get(activeTarget.conversationId)!,
            } as const)
          : undefined;

  const selectConversation = (conversationId: ConversationId) => {
    if (onSelectConversation) onSelectConversation(conversationId);
    else interactionStore.setExplicitTarget({ conversationId }, "user-select");
  };

  const titleByConversationId = new Map<ConversationId, string>();
  for (const bot of projected.bots) {
    const conversationId = projected.conversationIdByBotId.get(bot.id as BotId);
    if (conversationId) titleByConversationId.set(conversationId, bot.displayName);
  }
  for (const room of projected.rooms) {
    const conversationId = projected.conversationIdByRoomId.get(room.id as RoomId);
    if (conversationId) titleByConversationId.set(conversationId, room.displayName);
  }
  const timelineHits = chatSearch.hits.map((hit) => ({
    ...hit,
    title: hit.title.trim() || titleByConversationId.get(hit.conversationId) || hit.title,
  }));
  const previewHits = planPreviewChatHits({
    query: chatQuery,
    activeConversationId: activeTarget?.conversationId ?? null,
    coveredConversationIds: new Set(timelineHits.map((hit) => hit.conversationId)),
    previews: latestMessagePreviewByConversationId,
    limit: Math.max(0, 8 - timelineHits.length),
  }).map((hit) => ({
    ...hit,
    title: titleByConversationId.get(hit.conversationId) ?? "",
  }));
  const chatHits = [...timelineHits, ...previewHits];

  const handleSelectBot = (botId: string) => {
    const conversationId = projected.conversationIdByBotId.get(botId as BotId);
    if (conversationId) selectConversation(conversationId);
  };

  const handleSelectRoom = (roomId: string) => {
    const conversationId = projected.conversationIdByRoomId.get(roomId as RoomId);
    if (conversationId) selectConversation(conversationId);
  };

  const handleJumpPresenceTarget = (botId: string, target: BotPresenceJumpTarget) => {
    if (onJumpPresenceTarget) {
      onJumpPresenceTarget(botId as BotId, target);
      return;
    }
    if (target.kind === "background_work" || target.kind === "failed_work") {
      onOpenResource?.({ kind: "background-work", filter: { workItemId: target.workItemId } });
      return;
    }
    if (target.kind === "new_outcome") {
      onOpenResource?.({ kind: "activity-feed", filter: { botId: botId as BotId } });
      return;
    }
    const conversationId = resolveDefaultJumpConversationId(target);
    if (conversationId) {
      selectConversation(conversationId);
    } else if (target.kind === "pending_attention") {
      onOpenResource?.({ kind: "attention" });
    } else if (
      target.kind === "lifecycle_anomaly" &&
      (target.target === "bot_config" || target.target === "model_settings")
    ) {
      onOpenConfig?.(botId as BotId);
    }
  };

  return (
    <ContactsRail
      navigation={navigation}
      bots={projected.bots}
      rooms={projected.rooms}
      mainBotId={projected.mainBotId}
      {...(selected ? { selected } : {})}
      collapsed={collapsed}
      onSelectBot={handleSelectBot}
      onSelectRoom={handleSelectRoom}
      onBotPointerDown={(id, event) => {
        const target = projected.conversationIdByBotId.get(id as BotId);
        if (target) onConversationPointerDown?.(target, event);
      }}
      onRoomPointerDown={(id, event) => {
        const target = projected.conversationIdByRoomId.get(id as RoomId);
        if (target) onConversationPointerDown?.(target, event);
      }}
      {...(onCreateBot ? { onCreateBot } : {})}
      {...(onCreateRoom ? { onCreateRoom } : {})}
      {...(onRenameBot ? { onRenameBot: (id) => onRenameBot(id as BotId) } : {})}
      {...(onOpenConfig ? { onOpenConfig: (id) => onOpenConfig(id as BotId) } : {})}
      {...(onOpenCompanion ? { onOpenCompanion: (id) => onOpenCompanion(id as BotId) } : {})}
      {...(onOpenPersona ? { onOpenPersona: (id) => onOpenPersona(id as BotId) } : {})}
      {...(onArchiveBot ? { onArchiveBot: (id) => onArchiveBot(id as BotId) } : {})}
      {...(onRestoreBot ? { onRestoreBot: (id) => onRestoreBot(id as BotId) } : {})}
      {...(onDeleteBot ? { onDeleteBot: (id) => onDeleteBot(id as BotId) } : {})}
      {...(onOpenRoomConfig ? { onOpenRoomConfig: (id) => onOpenRoomConfig(id as RoomId) } : {})}
      {...(onOpenRoomCompanion
        ? { onOpenRoomCompanion: (id) => onOpenRoomCompanion(id as RoomId) }
        : {})}
      onJumpPresenceTarget={handleJumpPresenceTarget}
      searchQuery={chatQuery}
      onSearchQueryChange={setChatQuery}
      searchFocusRequest={searchFocusRequest}
      {...(onRevealSearch ? { onRevealSearch } : {})}
      chatHits={chatHits}
      chatSearchStatus={chatSearch.status}
      onSelectChatHit={(id) => {
        const anchored = timelineHits.find((candidate) => candidate.id === id);
        const preview = previewHits.find((candidate) => candidate.id === id);
        const hit = anchored ?? preview;
        if (!hit || targetEnvironmentId === null) return;
        if (anchored) {
          const roomId = projected.roomIdByConversationId.has(anchored.conversationId)
            ? (projected.roomIdByConversationId.get(anchored.conversationId) as RoomId)
            : null;
          enqueuePendingHistoryJump({
            environmentId: targetEnvironmentId,
            conversationId: anchored.conversationId,
            intent: "search-result",
            anchor:
              roomId !== null && anchored.roomSeq !== undefined
                ? { roomMessageKey: roomTimelineMessageKey(roomId, anchored.roomSeq) }
                : { bindingId: anchored.bindingId, turnItemId: anchored.turnItemId },
          });
        }
        selectConversation(hit.conversationId);
      }}
      footerSlot={footerSlot}
    />
  );
}
