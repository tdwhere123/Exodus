import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import { CalendarBlank, EnvelopeSimple, FolderSimple, Rss, Tray } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";
import { useGT, useMessages } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import {
  MobileInboxCategoryBar,
  MobileInboxIslandHeader,
  MobileInboxViewModeSwitch,
  MobileUnframedBottomNav,
} from "../components/MobileNavigationChrome";
import { MobileWorkDeliveryHistory } from "../components/MobileWorkDeliveryHistory";
import { MobileNotificationDeck } from "../components/MobileNotificationDeck";
import {
  MOBILE_INBOX_CATEGORIES,
  getInboxCategoryIndex,
  getInboxCategoryLabel,
  groupActivityDecks,
  matchesMobileInboxCategory,
  type MobileAutomationGrantOption,
  type MobileBotSummary,
  type MobileInboxCategory,
  type MobileInboxViewMode,
  type MobilePendingCard,
  type MobileTab,
  type MobileWorkspaceViewData,
} from "../mobileState";

export interface MobileInboxScreenProps {
  readonly data: MobileWorkspaceViewData;
  readonly historyVisible?: boolean | undefined;
  readonly activeBot: MobileBotSummary | null;
  readonly viewMode?: MobileInboxViewMode | undefined;
  readonly category: MobileInboxCategory;
  readonly expandedDeckIds: Readonly<Record<string, boolean>>;
  readonly swipePreviewOffset?: number | undefined;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onSelectViewMode?: ((viewMode: MobileInboxViewMode) => void) | undefined;
  readonly onSelectCategory: (category: MobileInboxCategory) => void;
  readonly onStepCategory: (delta: -1 | 1) => void;
  readonly onOpenMenu: () => void;
  readonly onOpenBotChat: (botId: string) => void;
  readonly onOpenRoomChat?: ((roomId: string) => void) | undefined;
  readonly onOpenDiff: () => void;
  readonly onGrantDecision?:
    | ((requestId: string, decision: ProviderApprovalDecision) => void)
    | undefined;
  readonly onApprovePending: (itemId: string, selectedGrant?: MobileAutomationGrantOption) => void;
  readonly onRejectPending?: ((itemId: string) => void) | undefined;
  readonly onToggleDeck: (deckId: string) => void;
}

function renderSourceKindIcon(kind: string | null | undefined) {
  switch (kind) {
    case "gmail":
    case "imap":
      return <EnvelopeSimple size={13} />;
    case "pull-request":
    case "issue":
    case "environment":
      return <FolderSimple size={13} />;
    case "rss":
      return <Rss size={13} />;
    case "calendar":
      return <CalendarBlank size={13} />;
    default:
      return <Tray size={13} />;
  }
}

export function MobileInboxScreen({
  data,
  historyVisible = false,
  activeBot,
  viewMode = "cards",
  category,
  expandedDeckIds,
  swipePreviewOffset = 0,
  onSelectTab,
  onSelectViewMode,
  onSelectCategory,
  onStepCategory,
  onOpenMenu,
  onOpenBotChat,
  onOpenRoomChat,
  onOpenDiff,
  onGrantDecision,
  onApprovePending,
  onRejectPending,
  onToggleDeck,
}: MobileInboxScreenProps) {
  const gt = useGT();
  const reduced = useExodusReducedMotion();
  const [searchQuery, setSearchQuery] = useState<string | null>(null);
  const [selectedGrantId, setSelectedGrantId] = useState("");
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const [dragOffset, setDragOffset] = useState(0);
  const categoryIndex = getInboxCategoryIndex(category);
  const effectiveDrag = dragOffset !== 0 ? dragOffset : swipePreviewOffset;

  const trimmedQuery = searchQuery?.trim().toLowerCase() ?? "";

  const decks = groupActivityDecks(data.activityEntries, category);
  const visibleDecks =
    trimmedQuery.length > 0
      ? decks.filter(
          (deck) =>
            deck.sourceLabel.toLowerCase().includes(trimmedQuery) ||
            deck.items.some(
              (item) =>
                item.title.toLowerCase().includes(trimmedQuery) ||
                item.body.toLowerCase().includes(trimmedQuery),
            ),
        )
      : decks;

  const filteredPending = data.pendingCards.filter((card) => {
    const matchesSearch =
      trimmedQuery.length === 0 ||
      card.title.toLowerCase().includes(trimmedQuery) ||
      card.body.toLowerCase().includes(trimmedQuery) ||
      card.botName.toLowerCase().includes(trimmedQuery);
    if (!matchesSearch) return false;
    if (category === "all" || category === "archive") return true;
    const lowerSource = card.sourceLabel.toLowerCase();
    if (category === "mail") return lowerSource.includes("mail") || lowerSource.includes("邮件");
    if (category === "project") {
      return (
        card.hasDiff ||
        lowerSource.includes("代码") ||
        lowerSource.includes("项目") ||
        lowerSource.includes("pr") ||
        lowerSource.includes("git")
      );
    }
    if (category === "feed") return lowerSource.includes("rss") || lowerSource.includes("订阅");
    if (category === "calendar") {
      return lowerSource.includes("calendar") || lowerSource.includes("日历");
    }
    return false;
  });

  const filteredActivities = data.activityEntries.filter((entry) => {
    if (!matchesMobileInboxCategory(category, entry.observedSource?.kind)) return false;
    if (trimmedQuery.length === 0) return true;
    return (
      entry.summary.toLowerCase().includes(trimmedQuery) ||
      entry.sourceLabel.toLowerCase().includes(trimmedQuery)
    );
  });

  const hostConnectionState = data.hostConnectionState ?? "connected";
  const isHostConnected = hostConnectionState === "connected";
  const expandedDeck = visibleDecks.find((deck) => expandedDeckIds[deck.id]);
  const categoryLabel = getInboxCategoryLabel(category, useMessages());

  const statusText = (() => {
    if (!isHostConnected) {
      if (hostConnectionState === "offline" && data.workspaceName.trim().length > 0) {
        return gt("{host} offline", { host: data.workspaceName });
      }
      return data.hostStatusLabel;
    }
    if (expandedDeck) {
      return gt("Expanded {source}", { source: expandedDeck.sourceLabel });
    }
    if (data.pendingCards.length > 0) {
      return gt("Awaiting confirmation: {count}", { count: data.pendingCards.length });
    }
    if (data.runningTasks.length > 0) {
      return gt("Running tasks: {count}", { count: data.runningTasks.length });
    }
    return gt("{host} online", { host: data.workspaceName });
  })();

  const openPendingConversation = (card: {
    readonly botId: string | null;
    readonly roomId?: string | null | undefined;
  }) => {
    if (card.roomId && onOpenRoomChat) {
      onOpenRoomChat(card.roomId);
    } else if (card.botId) {
      onOpenBotChat(card.botId);
    }
  };

  const renderPendingCard = (card: MobilePendingCard, isPrimary: boolean) => (
    <article
      key={card.id}
      data-mobile-slot={isPrimary ? "approval-paper" : "paper-card"}
      data-mobile-part="inbox-v3-card"
    >
      <div data-mobile-part="row-between-mb">
        <div data-mobile-part="row-inline">
          <NeighborAvatar
            name={card.botName}
            avatar={card.botAvatar}
            variant="headshot"
            size={28}
            decorative
          />
          <span data-mobile-slot="meta" data-mobile-part="card-meta-label">
            {card.botName} · {card.sourceLabel}
          </span>
        </div>
        <span data-mobile-slot="meta">{card.timestampLabel}</span>
      </div>

      <div data-mobile-part="inbox-card-tag">
        {card.canApprove ? gt("Pending approval") : gt("Awaiting reply")}
      </div>

      <div data-mobile-slot="title-primary" data-mobile-part="mb-xs">
        {card.title}
      </div>
      <p
        data-mobile-slot="body"
        data-mobile-part="card-body-reset"
        data-grant-kind={card.grantKind}
      >
        {card.body}
      </p>
      {card.pathSummary ? <div data-mobile-part="card-path">{card.pathSummary}</div> : null}

      {card.grantKind === "read" || card.grantKind === "work" ? (
        <p data-mobile-slot="meta" data-mobile-part="card-body-reset">
          {card.grantKind === "read"
            ? gt("Allow the Bot to read and search files in this project.")
            : gt(
                "Allow the Bot to read and edit files in this project. Some actions still need separate approval.",
              )}
        </p>
      ) : null}
      {isPrimary && card.automationGrants && card.automationGrants.length > 1 ? (
        <select
          aria-label={gt("Automation grant")}
          value={selectedGrantId}
          data-mobile-part="grant-select"
          onChange={(event) => setSelectedGrantId(event.currentTarget.value)}
        >
          <option value="">{gt("Choose an automation grant")}</option>
          {card.automationGrants.map((grant) => (
            <option key={grant.grantId} value={grant.grantId}>
              {grant.grantId}
            </option>
          ))}
        </select>
      ) : isPrimary && card.automationGrants && card.automationGrants.length === 0 ? (
        <div data-mobile-part="grant-empty">
          {gt("An automation grant is required to approve this proposal")}
        </div>
      ) : null}

      <div data-mobile-slot="approval-actions">
        {card.hasDiff ? (
          <button type="button" data-mobile-slot="text-action" onClick={onOpenDiff}>
            {gt("View diff")}
          </button>
        ) : card.roomId || card.botId ? (
          <button
            type="button"
            data-mobile-slot="text-action"
            onClick={() => openPendingConversation(card)}
          >
            {gt("View conversation")}
          </button>
        ) : null}
        {card.canDeny && onRejectPending ? (
          <button
            type="button"
            data-mobile-slot="text-action"
            onClick={() => onRejectPending(card.id)}
          >
            {gt("Deny")}
          </button>
        ) : null}
        {card.allowOnce && onGrantDecision && card.canApprove ? (
          <button
            type="button"
            data-mobile-slot="text-action"
            onClick={() => onGrantDecision(card.id, "accept")}
          >
            {gt("Allow only this time")}
          </button>
        ) : null}
        {(() => {
          const grants = card.automationGrants;
          const resolvedGrant = grants
            ? grants.length === 1
              ? grants[0]
              : grants.find((candidate) => candidate.grantId === selectedGrantId)
            : undefined;
          const canConfirm = grants ? Boolean(resolvedGrant) : card.canApprove;
          return canConfirm ? (
            <button
              type="button"
              data-mobile-slot="text-action"
              data-primary="true"
              onClick={() =>
                card.grantKind && onGrantDecision
                  ? onGrantDecision(card.id, "acceptAlways")
                  : onApprovePending(card.id, resolvedGrant)
              }
            >
              {card.grantKind === "work"
                ? gt("Allow edits and commands")
                : card.grantKind === "read"
                  ? gt("Allow read-only access")
                  : card.primaryActionLabel}
            </button>
          ) : null;
        })()}
      </div>
    </article>
  );

  const timelineItems = [
    ...filteredPending.map((card) => ({
      id: `pending-${card.id}`,
      time: card.timestampLabel,
      kind: "pending" as const,
      botName: card.botName,
      botAvatar: card.botAvatar,
      tag: card.canApprove ? gt("Pending approval") : gt("Awaiting reply"),
      title: card.title,
      body: card.body,
      onClick: () => openPendingConversation(card),
    })),
    ...(category === "all"
      ? data.runningTasks.map((task) => ({
          id: `task-${task.id}`,
          time: task.elapsedLabel,
          kind: "running" as const,
          botName: task.botName,
          botAvatar: task.botAvatar,
          tag: gt("In progress"),
          title: task.title,
          body: task.statusLabel,
          onClick: task.botId ? () => onOpenBotChat(task.botId!) : undefined,
        }))
      : []),
    ...filteredActivities.map((entry) => {
      const [headline, ...rest] = entry.summary.split("\n");
      return {
        id: `activity-${entry.id}`,
        time: entry.timestampLabel,
        kind: "activity" as const,
        observedKind: entry.observedSource?.kind ?? null,
        sourceLabel: entry.observedSource?.label ?? entry.sourceLabel,
        title: headline?.trim() || entry.summary,
        body: rest.join(" ").trim() || entry.sourceLabel,
        onClick: undefined,
      };
    }),
  ];

  return (
    <div
      data-mobile-slot="screen"
      data-stage="paper"
      data-mobile-screen={
        effectiveDrag !== 0
          ? "01b-home-swipe-transition"
          : viewMode === "timeline"
            ? "01c-inbox-timeline"
            : category === "project"
              ? expandedDeck
                ? "10-inbox-project-expanded"
                : "09-inbox-project-collapsed"
              : "01-home-island"
      }
      onTouchStart={(event) => {
        const touch = event.touches[0];
        if (touch) touchStartRef.current = { x: touch.clientX, y: touch.clientY };
      }}
      onTouchMove={(event) => {
        const start = touchStartRef.current;
        const touch = event.touches[0];
        if (!start || !touch) return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          const atLeadingEdge = categoryIndex === 0 && dx > 0;
          const atTrailingEdge = categoryIndex === MOBILE_INBOX_CATEGORIES.length - 1 && dx < 0;
          const resistance = atLeadingEdge || atTrailingEdge ? 0.2 : 0.52;
          setDragOffset(Math.max(-90, Math.min(90, dx * resistance)));
        }
      }}
      onTouchEnd={() => {
        if (dragOffset <= -24) {
          onStepCategory(1);
        } else if (dragOffset >= 24) {
          onStepCategory(-1);
        }
        setDragOffset(0);
        touchStartRef.current = null;
      }}
    >
      <MobileInboxIslandHeader
        statusText={statusText}
        hostState={hostConnectionState}
        onOpenMenu={onOpenMenu}
        onSearch={() => setSearchQuery((prev) => (prev === null ? "" : null))}
      />

      <main data-mobile-part="stage-linen">
        <div data-mobile-part="inbox-v3-controls">
          <MobileInboxViewModeSwitch
            viewMode={viewMode}
            onSelectViewMode={(mode) => onSelectViewMode?.(mode)}
          />
          <MobileInboxCategoryBar activeCategory={category} onSelectCategory={onSelectCategory} />
        </div>

        <AnimatePresence initial={false}>
          {searchQuery !== null ? (
            <motion.div
              key="inbox-search"
              data-mobile-part="search-wrap"
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
              animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
            >
              <input
                type="search"
                value={searchQuery}
                placeholder={gt("Search inbox notifications...")}
                aria-label={gt("Search inbox notifications")}
                data-mobile-part="search-input"
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>

        <div
          data-mobile-slot="scroll"
          data-mobile-part="inbox-scroll"
          data-dragging={dragOffset !== 0}
          style={effectiveDrag !== 0 ? { transform: `translateX(${effectiveDrag}px)` } : undefined}
        >
          <motion.div
            key={`${viewMode}:${category}`}
            data-mobile-part="inbox-category-pane"
            initial={reduced ? false : { opacity: 0.78, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
          >
            {viewMode === "cards" ? (
              <>
                {filteredPending.length > 0 ? (
                  <section
                    aria-label={gt("Needs your attention")}
                    data-mobile-part="inbox-v3-section"
                  >
                    <div data-mobile-slot="kicker" data-mobile-part="kicker-pad">
                      {gt("Needs your attention · {count}", { count: filteredPending.length })}
                    </div>
                    <div data-mobile-part="inbox-card-stack">
                      {filteredPending.map((card, idx) => renderPendingCard(card, idx === 0))}
                    </div>
                  </section>
                ) : null}

                {visibleDecks.length > 0 ? (
                  <section
                    aria-label={gt("Monitoring notifications")}
                    data-mobile-part="inbox-v3-section"
                  >
                    <div data-mobile-slot="kicker" data-mobile-part="kicker-pad">
                      {gt("Monitoring notifications")}
                    </div>
                    <div data-mobile-part="inbox-deck-stack">
                      {visibleDecks.map((deck) => (
                        <MobileNotificationDeck
                          key={deck.id}
                          deck={deck}
                          expanded={Boolean(expandedDeckIds[deck.id])}
                          onToggle={() => onToggleDeck(deck.id)}
                        />
                      ))}
                    </div>
                  </section>
                ) : null}

                {filteredPending.length === 0 && visibleDecks.length === 0 ? (
                  <div data-mobile-part="inbox-quiet-empty">
                    <div data-mobile-slot="title" data-mobile-part="mb-xs">
                      {category === "all"
                        ? gt("No pending items or notifications")
                        : gt("No {label} notifications", { label: categoryLabel })}
                    </div>
                    <div data-mobile-slot="meta">
                      {!isHostConnected
                        ? gt("The latest items will sync when the primary host reconnects.")
                        : gt(
                            "Approval requests, questions, and monitoring notifications will appear here.",
                          )}
                    </div>
                  </div>
                ) : null}
              </>
            ) : (
              <section aria-label={gt("Today")} data-mobile-part="inbox-v3-section">
                <div data-mobile-slot="kicker" data-mobile-part="kicker-pad">
                  {gt("Today")}
                </div>
                {timelineItems.length > 0 ? (
                  <div data-mobile-part="inbox-timeline-list">
                    {timelineItems.map((item) => (
                      <div
                        key={item.id}
                        data-mobile-part="inbox-timeline-row"
                        data-clickable={Boolean(item.onClick)}
                        onClick={item.onClick}
                      >
                        <div data-mobile-part="inbox-timeline-time">{item.time}</div>
                        <div data-mobile-part="inbox-timeline-rail" aria-hidden="true">
                          <span data-mobile-part="inbox-timeline-node" data-kind={item.kind} />
                        </div>
                        <div data-mobile-part="inbox-timeline-content">
                          <div data-mobile-part="inbox-timeline-meta">
                            {item.kind === "activity" ? (
                              <>
                                <span data-mobile-part="inbox-timeline-source-icon">
                                  {renderSourceKindIcon(item.observedKind)}
                                </span>
                                <span>{item.sourceLabel}</span>
                              </>
                            ) : (
                              <>
                                <NeighborAvatar
                                  name={item.botName}
                                  avatar={item.botAvatar}
                                  variant="headshot"
                                  size={18}
                                  decorative
                                />
                                <span>
                                  {item.botName} · {item.tag}
                                </span>
                              </>
                            )}
                          </div>
                          <div data-mobile-part="inbox-timeline-title">{item.title}</div>
                          <div data-mobile-part="inbox-timeline-body">{item.body}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div data-mobile-part="inbox-quiet-empty">
                    <div data-mobile-slot="title" data-mobile-part="mb-xs">
                      {category === "all"
                        ? gt("No activity today")
                        : gt("No {label} activity today", { label: categoryLabel })}
                    </div>
                    <div data-mobile-slot="meta">
                      {!isHostConnected
                        ? gt("The timeline will sync when the primary host reconnects.")
                        : gt(
                            "Approvals, tasks and monitoring events in this category appear in time order.",
                          )}
                    </div>
                  </div>
                )}
              </section>
            )}
            {historyVisible &&
            data.environmentId &&
            data.hostConnectionState === "connected" &&
            (category === "all" || category === "archive") ? (
              <MobileWorkDeliveryHistory
                environmentId={data.environmentId}
                visibleActivityIds={
                  viewMode === "cards"
                    ? visibleDecks.flatMap((deck) => deck.items.map((item) => item.id))
                    : filteredActivities.map((entry) => entry.id)
                }
                search={trimmedQuery}
              />
            ) : null}
          </motion.div>
        </div>
      </main>

      <MobileUnframedBottomNav
        activeTab="inbox"
        activeBot={activeBot ?? data.bots[0] ?? null}
        hasPending={data.pendingCards.length > 0}
        onSelectTab={onSelectTab}
      />
    </div>
  );
}
