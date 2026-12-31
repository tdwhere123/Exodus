import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";
import { useGT } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import {
  MobileInboxIslandHeader,
  MobileUnframedBottomNav,
  MobileWhisperPagerDots,
} from "../components/MobileNavigationChrome";
import { MobileNotificationDeck } from "../components/MobileNotificationDeck";
import {
  MOBILE_INBOX_CATEGORIES,
  getInboxCategoryIndex,
  getInboxCategoryLabel,
  groupActivityDecks,
  type MobileAutomationGrantOption,
  type MobileBotSummary,
  type MobileInboxCategory,
  type MobileTab,
  type MobileWorkspaceViewData,
} from "../mobileState";

export interface MobileInboxScreenProps {
  readonly data: MobileWorkspaceViewData;
  readonly activeBot: MobileBotSummary | null;
  readonly category: MobileInboxCategory;
  readonly expandedDeckIds: Readonly<Record<string, boolean>>;
  readonly swipePreviewOffset?: number | undefined;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onSelectCategory: (category: MobileInboxCategory) => void;
  readonly onStepCategory: (delta: -1 | 1) => void;
  readonly onOpenMenu: () => void;
  readonly onOpenBotChat: (botId: string) => void;
  readonly onOpenRoomChat?: ((roomId: string) => void) | undefined;
  readonly onOpenDiff: () => void;
  readonly onGrantDecision?: (itemId: string, decision: "accept" | "acceptAlways") => void;
  readonly onApprovePending: (itemId: string, selectedGrant?: MobileAutomationGrantOption) => void;
  readonly onRejectPending?: (itemId: string) => void;
  readonly onToggleDeck: (deckId: string) => void;
}

export function MobileInboxScreen({
  data,
  activeBot,
  category,
  expandedDeckIds,
  swipePreviewOffset = 0,
  onSelectTab,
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
  const [dragOffset, setDragOffset] = useState(0);
  const [selectedGrantId, setSelectedGrantId] = useState("");
  const [searchQuery, setSearchQuery] = useState<string | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const categoryIndex = getInboxCategoryIndex(category);
  const [trackedCategoryIndex, setTrackedCategoryIndex] = useState(categoryIndex);
  const [categoryDirection, setCategoryDirection] = useState(0);
  if (categoryIndex !== trackedCategoryIndex) {
    setCategoryDirection(categoryIndex > trackedCategoryIndex ? 1 : -1);
    setTrackedCategoryIndex(categoryIndex);
  }

  const effectiveDrag = swipePreviewOffset !== 0 ? swipePreviewOffset : dragOffset;
  const decks = groupActivityDecks(data.activityEntries, category);
  const visibleDecks =
    searchQuery && searchQuery.trim().length > 0
      ? decks.filter(
          (deck) =>
            deck.sourceLabel.toLowerCase().includes(searchQuery.toLowerCase()) ||
            deck.items.some(
              (item) =>
                item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                item.body.toLowerCase().includes(searchQuery.toLowerCase()),
            ),
        )
      : decks;

  const [focusedRequest, setFocusedRequest] = useState<string | null>(null);
  const primaryPending =
    data.pendingCards.find((card) => card.id === focusedRequest) ?? data.pendingCards[0] ?? null;
  const secondaryPending = data.pendingCards.filter((card) => card !== primaryPending);
  const expandedDeck = visibleDecks.find((deck) => expandedDeckIds[deck.id]);
  const categoryLabel = getInboxCategoryLabel(category);

  const hostConnectionState = data.hostConnectionState ?? "connected";
  const isHostConnected = hostConnectionState === "connected";

  const statusText = (() => {
    if (expandedDeck) {
      return gt("已展开 {source} 堆叠", { source: expandedDeck.sourceLabel });
    }
    if (!isHostConnected && !primaryPending && data.runningTasks.length === 0) {
      return data.hostStatusLabel;
    }
    if (category === "cards") {
      if (primaryPending) return gt("{botName} 正等待确认", { botName: primaryPending.botName });
      if (data.runningTasks.length > 0) {
        return gt("{count} 项任务运行中", { count: data.runningTasks.length });
      }
      return gt("收件箱已清空");
    }
    if (category === "project") {
      return visibleDecks.length > 0
        ? gt("{count} 组项目监听运行中", { count: visibleDecks.length })
        : gt("暂无项目监听通知");
    }
    if (category === "mail") {
      return primaryPending
        ? gt("{botName} 正等待确认", { botName: primaryPending.botName })
        : visibleDecks.length > 0
          ? gt("{count} 组邮件监听", { count: visibleDecks.length })
          : gt("暂无邮件通知");
    }
    return gt("{label} · {count} 组", { label: categoryLabel, count: visibleDecks.length });
  })();

  const handleCycleCategory = () => {
    const idx = getInboxCategoryIndex(category);
    const next = MOBILE_INBOX_CATEGORIES[(idx + 1) % MOBILE_INBOX_CATEGORIES.length];
    if (next) onSelectCategory(next.id);
  };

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

  return (
    <div
      data-mobile-slot="screen"
      data-stage="desk-wash"
      data-mobile-screen={
        effectiveDrag !== 0
          ? "01b-home-swipe-transition"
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
        category={category}
        statusText={statusText}
        statusDot={isHostConnected}
        bots={data.bots}
        onOpenMenu={onOpenMenu}
        onCycleCategory={handleCycleCategory}
        onSearch={() => setSearchQuery((prev) => (prev === null ? "" : null))}
      />

      <main data-mobile-slot="linen-stage" data-mobile-part="stage-linen">
        <MobileWhisperPagerDots activeCategory={category} onSelectCategory={onSelectCategory} />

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
                placeholder={gt("搜索收件箱通知...")}
                aria-label={gt("搜索收件箱通知")}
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
            key={category}
            data-mobile-part="inbox-category-pane"
            initial={
              reduced || categoryDirection === 0
                ? false
                : { opacity: 0.72, x: categoryDirection * 22 }
            }
            animate={{ opacity: 1, x: 0 }}
            transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
          >
            {category === "cards" ? (
              <>
                <section aria-label={gt("需要你")}>
                  <div data-mobile-slot="kicker" data-mobile-part="kicker-pad">
                    {gt("需要你 · {count}", { count: data.pendingCards.length })}
                  </div>

                  {primaryPending ? (
                    <article data-mobile-slot="approval-paper" data-mobile-part="mb-card">
                      <div data-mobile-part="row-between-mb">
                        <div data-mobile-part="row-inline">
                          <NeighborAvatar
                            name={primaryPending.botName}
                            avatar={primaryPending.botAvatar}
                            variant="headshot"
                            size={30}
                            decorative
                          />
                          <span data-mobile-slot="meta" data-mobile-part="card-meta-label">
                            {primaryPending.botName} · {primaryPending.sourceLabel}
                          </span>
                        </div>
                        <span data-mobile-slot="meta">{primaryPending.timestampLabel}</span>
                      </div>

                      <div data-mobile-slot="title-primary" data-mobile-part="mb-md">
                        {primaryPending.title}
                      </div>
                      <p
                        data-mobile-slot="body"
                        data-mobile-part="card-body-reset"
                        data-grant-kind={primaryPending.grantKind}
                      >
                        {primaryPending.body}
                      </p>
                      {primaryPending.pathSummary ? (
                        <div data-mobile-part="card-path">{primaryPending.pathSummary}</div>
                      ) : null}

                      {primaryPending.automationGrants &&
                      primaryPending.automationGrants.length > 1 ? (
                        <select
                          aria-label={gt("自动化授权")}
                          value={selectedGrantId}
                          data-mobile-part="grant-select"
                          onChange={(event) => setSelectedGrantId(event.currentTarget.value)}
                        >
                          <option value="">{gt("选择自动化授权")}</option>
                          {primaryPending.automationGrants.map((grant) => (
                            <option key={grant.grantId} value={grant.grantId}>
                              {grant.grantId}
                            </option>
                          ))}
                        </select>
                      ) : primaryPending.automationGrants &&
                        primaryPending.automationGrants.length === 0 ? (
                        <div data-mobile-part="grant-empty">
                          {gt("需要自动化授权才能批准此提议")}
                        </div>
                      ) : null}

                      <div data-mobile-slot="approval-actions">
                        {primaryPending.hasDiff ? (
                          <button type="button" data-mobile-slot="text-action" onClick={onOpenDiff}>
                            {gt("查看 Diff")}
                          </button>
                        ) : primaryPending.roomId || primaryPending.botId ? (
                          <button
                            type="button"
                            data-mobile-slot="text-action"
                            onClick={() => openPendingConversation(primaryPending)}
                          >
                            {gt("查看对话")}
                          </button>
                        ) : null}
                        {primaryPending.canDeny && onRejectPending ? (
                          <button
                            type="button"
                            data-mobile-slot="text-action"
                            onClick={() => onRejectPending(primaryPending.id)}
                          >
                            {gt("拒绝")}
                          </button>
                        ) : null}
                        {primaryPending.allowOnce &&
                          onGrantDecision &&
                          primaryPending.canApprove && (
                            <button
                              type="button"
                              data-mobile-slot="text-action"
                              onClick={() => onGrantDecision(primaryPending.id, "accept")}
                            >
                              {gt("仅允许本次")}
                            </button>
                          )}
                        {(() => {
                          const grants = primaryPending.automationGrants;
                          const resolvedGrant = grants
                            ? grants.length === 1
                              ? grants[0]
                              : grants.find((candidate) => candidate.grantId === selectedGrantId)
                            : undefined;
                          const canConfirm = grants
                            ? Boolean(resolvedGrant)
                            : primaryPending.canApprove;
                          return canConfirm ? (
                            <button
                              type="button"
                              data-mobile-slot="text-action"
                              data-primary="true"
                              onClick={() =>
                                primaryPending.grantKind && onGrantDecision
                                  ? onGrantDecision(primaryPending.id, "acceptAlways")
                                  : onApprovePending(primaryPending.id, resolvedGrant)
                              }
                            >
                              {primaryPending.grantKind === "work"
                                ? gt("允许编辑和执行命令")
                                : primaryPending.grantKind === "read"
                                  ? gt("允许只读")
                                  : primaryPending.primaryActionLabel}
                            </button>
                          ) : null;
                        })()}
                      </div>
                    </article>
                  ) : (
                    <div data-mobile-slot="paper-card" data-mobile-part="mb-card">
                      <div data-mobile-slot="title" data-mobile-part="mb-xs">
                        {!isHostConnected
                          ? hostConnectionState === "unpaired"
                            ? gt("尚未配对主主机")
                            : hostConnectionState === "connecting"
                              ? gt("正在连接主主机")
                              : gt("主主机当前离线")
                          : gt("暂无待你确认的事项")}
                      </div>
                      <div data-mobile-slot="body" data-mobile-part="body-compact">
                        {!isHostConnected
                          ? hostConnectionState === "unpaired"
                            ? gt("请打开左上角菜单进入「设置 → 设备与连接」，扫码或粘贴配对密钥以连接桌面端。")
                            : hostConnectionState === "connecting"
                              ? gt("正在尝试连接主主机，连接成功后将同步待批事项与通知。")
                              : gt("主主机当前离线，恢复在线后将自动同步待办与通知。")
                          : gt("当前所有审批与提问已处理完毕。")}
                      </div>
                    </div>
                  )}

                  {secondaryPending.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      data-mobile-slot="paper-card"
                      data-mobile-part="card-button mb-card"
                      onClick={() =>
                        item.grantKind ? setFocusedRequest(item.id) : openPendingConversation(item)
                      }
                    >
                      <div data-mobile-part="row-between-mb-sm">
                        <div data-mobile-part="row-inline">
                          <NeighborAvatar
                            name={item.botName}
                            avatar={item.botAvatar}
                            variant="headshot"
                            size={28}
                            decorative
                          />
                          <span data-mobile-slot="meta" data-mobile-part="card-meta-label">
                            {item.botName} · {item.sourceLabel}
                          </span>
                        </div>
                        <span data-mobile-slot="meta">{item.timestampLabel}</span>
                      </div>
                      <div data-mobile-slot="title" data-mobile-part="mb-xs">
                        {item.title}
                      </div>
                      <div data-mobile-slot="body" data-mobile-part="body-compact">
                        {item.body}
                      </div>
                    </button>
                  ))}
                </section>

                {data.runningTasks.length > 0 ? (
                  <section aria-label={gt("进行中")}>
                    <div data-mobile-slot="kicker" data-mobile-part="kicker-pad">
                      {gt("进行中")}
                    </div>
                    <div data-mobile-part="col-gap-md">
                      {data.runningTasks.map((task) => (
                        <button
                          key={task.id}
                          type="button"
                          data-mobile-slot="paper-card"
                          data-mobile-part="card-button"
                          onClick={() => {
                            if (task.botId) onOpenBotChat(task.botId);
                          }}
                        >
                          <div data-mobile-part="row-between-mb-sm">
                            <span data-mobile-slot="meta" data-mobile-part="running-meta">
                              <span data-mobile-part="dot-accent-md" />
                              {task.botName} · {task.statusLabel}
                            </span>
                            <span data-mobile-slot="meta">{task.elapsedLabel}</span>
                          </div>
                          <div data-mobile-slot="title">{task.title}</div>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}

                {visibleDecks.length > 0 ? (
                  <section aria-label={gt("监听通知")}>
                    <div data-mobile-slot="kicker" data-mobile-part="kicker-pad">
                      {gt("监听通知")}
                    </div>
                    <div data-mobile-part="col-gap-lg">
                      {visibleDecks.slice(0, 2).map((deck) => (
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
              </>
            ) : (
              <>
                <div data-mobile-part="inbox-category-bar">
                  <span data-mobile-slot="kicker">
                    {gt("{label}监听 · {count} 组", {
                      label: categoryLabel,
                      count: visibleDecks.length,
                    })}
                  </span>
                  <span data-mobile-slot="meta">{gt("刚刚同步")}</span>
                </div>
                {visibleDecks.length > 0 ? (
                  <div data-mobile-part="col-gap-xl">
                    {visibleDecks.map((deck) => (
                      <MobileNotificationDeck
                        key={deck.id}
                        deck={deck}
                        expanded={Boolean(expandedDeckIds[deck.id])}
                        onToggle={() => onToggleDeck(deck.id)}
                      />
                    ))}
                  </div>
                ) : (
                  <div data-mobile-slot="paper-card">
                    <div data-mobile-slot="title" data-mobile-part="mb-sm">
                      {gt("暂无{label}通知", { label: categoryLabel })}
                    </div>
                    <div data-mobile-slot="body" data-mobile-part="body-compact">
                      {gt("左右滑动或点击上方页码切换其他收件箱分类。")}
                    </div>
                  </div>
                )}
              </>
            )}
          </motion.div>
        </div>

        <MobileUnframedBottomNav
          activeTab="inbox"
          activeBot={activeBot}
          activeRoom={
            data.activeConversation?.kind === "room"
              ? {
                  name: data.activeConversation.title,
                  members: data.activeConversation.memberAvatars,
                }
              : null
          }
          hasPending={data.pendingCards.length > 0}
          onSelectTab={onSelectTab}
        />
      </main>
    </div>
  );
}
