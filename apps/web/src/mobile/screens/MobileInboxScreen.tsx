import { useRef, useState } from "react";
import { useGT } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import {
  MobileInboxIslandHeader,
  MobileNotificationDeck,
  MobileUnframedBottomNav,
  MobileWhisperPagerDots,
} from "../mobileComponents";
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
  readonly onOpenDiff: () => void;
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
  onOpenDiff,
  onApprovePending,
  onRejectPending,
  onToggleDeck,
}: MobileInboxScreenProps) {
  const gt = useGT();
  const [dragOffset, setDragOffset] = useState(0);
  const [selectedGrantId, setSelectedGrantId] = useState("");
  const [searchQuery, setSearchQuery] = useState<string | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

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

  const primaryPending = data.pendingCards[0] ?? null;
  const secondaryPending = data.pendingCards.slice(1);
  const expandedDeck = visibleDecks.find((deck) => expandedDeckIds[deck.id]);
  const categoryLabel = getInboxCategoryLabel(category);

  const statusText = (() => {
    if (expandedDeck) {
      return gt("已展开 {source} 堆叠", { source: expandedDeck.sourceLabel });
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
          setDragOffset(Math.max(-90, Math.min(90, dx * 0.45)));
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
        bots={data.bots}
        onOpenMenu={onOpenMenu}
        onCycleCategory={handleCycleCategory}
        onSearch={() => setSearchQuery((prev) => (prev === null ? "" : null))}
      />

      <main
        data-mobile-slot="linen-stage"
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <MobileWhisperPagerDots activeCategory={category} onSelectCategory={onSelectCategory} />

        {searchQuery !== null ? (
          <div style={{ padding: "0 18px 10px 18px", flexShrink: 0 }}>
            <input
              type="search"
              value={searchQuery}
              placeholder={gt("搜索收件箱通知...")}
              aria-label={gt("搜索收件箱通知")}
              onChange={(event) => setSearchQuery(event.target.value)}
              style={{
                width: "100%",
                height: 40,
                padding: "0 14px",
                borderRadius: 14,
                border: "1px solid rgba(24, 42, 32, 0.08)",
                background: "#fdfcf8",
                fontSize: "var(--ex-text-body)",
                color: "var(--ex-text)",
                outline: "none",
              }}
            />
          </div>
        ) : null}

        <div
          data-mobile-slot="scroll"
          style={{
            padding: "2px 18px 12px 18px",
            display: "flex",
            flexDirection: "column",
            gap: 14,
            transform: effectiveDrag !== 0 ? `translateX(${effectiveDrag}px)` : undefined,
            transition: dragOffset === 0 ? "transform 180ms ease" : undefined,
          }}
        >
          {category === "cards" ? (
            <>
              <section aria-label={gt("需要你")}>
                <div data-mobile-slot="kicker" style={{ padding: "0 2px 10px 2px" }}>
                  {gt("需要你 · {count}", { count: data.pendingCards.length })}
                </div>

                {primaryPending ? (
                  <article data-mobile-slot="approval-paper" style={{ marginBottom: 10 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginBottom: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                        <NeighborAvatar
                          name={primaryPending.botName}
                          avatar={primaryPending.botAvatar}
                          variant="headshot"
                          size={30}
                          decorative
                        />
                        <span
                          data-mobile-slot="meta"
                          style={{ fontSize: "calc(var(--ex-text-ui) + 0.5px)", color: "#5e7066" }}
                        >
                          {primaryPending.botName} · {primaryPending.sourceLabel}
                        </span>
                      </div>
                      <span data-mobile-slot="meta">{primaryPending.timestampLabel}</span>
                    </div>

                    <div data-mobile-slot="title-primary" style={{ marginBottom: 5 }}>
                      {primaryPending.title}
                    </div>
                    <p data-mobile-slot="body" style={{ margin: "0 0 8px 0" }}>
                      {primaryPending.body}
                    </p>
                    {primaryPending.pathSummary ? (
                      <div
                        style={{
                          fontFamily: "var(--ex-font-mono)",
                          fontSize: "calc(var(--ex-text-caption) + 0.5px)",
                          color: "#6b7b72",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {primaryPending.pathSummary}
                      </div>
                    ) : null}

                    {primaryPending.automationGrants &&
                    primaryPending.automationGrants.length > 1 ? (
                      <select
                        aria-label={gt("自动化授权")}
                        value={selectedGrantId}
                        onChange={(event) => setSelectedGrantId(event.currentTarget.value)}
                        style={{
                          width: "100%",
                          marginTop: 8,
                          padding: "8px 10px",
                          borderRadius: 10,
                          border: "1px solid var(--ex-border)",
                          background: "var(--ex-reading-paper)",
                          color: "var(--ex-text)",
                          fontSize: "var(--ex-text-ui)",
                        }}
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
                      <div
                        style={{
                          marginTop: 6,
                          fontSize: "var(--ex-text-ui)",
                          color: "var(--ex-text-muted)",
                        }}
                      >
                        {gt("需要自动化授权才能批准此提议")}
                      </div>
                    ) : null}

                    <div data-mobile-slot="approval-actions">
                      {primaryPending.hasDiff ? (
                        <button type="button" data-mobile-slot="text-action" onClick={onOpenDiff}>
                          {gt("查看 Diff")}
                        </button>
                      ) : primaryPending.botId ? (
                        <button
                          type="button"
                          data-mobile-slot="text-action"
                          onClick={() => onOpenBotChat(primaryPending.botId!)}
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
                            onClick={() => onApprovePending(primaryPending.id, resolvedGrant)}
                          >
                            {primaryPending.primaryActionLabel}
                          </button>
                        ) : null;
                      })()}
                    </div>
                  </article>
                ) : (
                  <div data-mobile-slot="paper-card" style={{ marginBottom: 10 }}>
                    <div data-mobile-slot="title" style={{ marginBottom: 3 }}>
                      {gt("暂无待你确认的事项")}
                    </div>
                    <div data-mobile-slot="body" style={{ fontSize: "var(--ex-text-body)" }}>
                      {gt("当前所有审批与提问已处理完毕。")}
                    </div>
                  </div>
                )}

                {secondaryPending.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-mobile-slot="paper-card"
                    onClick={() => {
                      if (item.botId) onOpenBotChat(item.botId);
                    }}
                    style={{
                      width: "100%",
                      border: "none",
                      textAlign: "left",
                      marginBottom: 10,
                      cursor: "pointer",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginBottom: 6,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                        <NeighborAvatar
                          name={item.botName}
                          avatar={item.botAvatar}
                          variant="headshot"
                          size={28}
                          decorative
                        />
                        <span
                          data-mobile-slot="meta"
                          style={{ fontSize: "calc(var(--ex-text-ui) + 0.5px)", color: "#5e7066" }}
                        >
                          {item.botName} · {item.sourceLabel}
                        </span>
                      </div>
                      <span data-mobile-slot="meta">{item.timestampLabel}</span>
                    </div>
                    <div data-mobile-slot="title" style={{ marginBottom: 3 }}>
                      {item.title}
                    </div>
                    <div data-mobile-slot="body" style={{ fontSize: "var(--ex-text-body)" }}>
                      {item.body}
                    </div>
                  </button>
                ))}
              </section>

              {data.runningTasks.length > 0 ? (
                <section aria-label={gt("进行中")}>
                  <div data-mobile-slot="kicker" style={{ padding: "0 2px 10px 2px" }}>
                    {gt("进行中")}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {data.runningTasks.map((task) => (
                      <button
                        key={task.id}
                        type="button"
                        data-mobile-slot="paper-card"
                        onClick={() => {
                          if (task.botId) onOpenBotChat(task.botId);
                        }}
                        style={{
                          width: "100%",
                          border: "none",
                          textAlign: "left",
                          cursor: "pointer",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            marginBottom: 6,
                          }}
                        >
                          <span
                            data-mobile-slot="meta"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 7,
                              fontSize: "calc(var(--ex-text-ui) + 0.5px)",
                              color: "#5e7066",
                            }}
                          >
                            <span
                              style={{
                                width: 7,
                                height: 7,
                                borderRadius: 999,
                                background: "var(--ex-accent)",
                              }}
                            />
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
                  <div data-mobile-slot="kicker" style={{ padding: "0 2px 10px 2px" }}>
                    {gt("监听通知")}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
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
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "0 4px 2px 4px",
                }}
              >
                <span data-mobile-slot="kicker">
                  {gt("{label}监听 · {count} 组", {
                    label: categoryLabel,
                    count: visibleDecks.length,
                  })}
                </span>
                <span data-mobile-slot="meta">{gt("刚刚同步")}</span>
              </div>
              {visibleDecks.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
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
                  <div data-mobile-slot="title" style={{ marginBottom: 4 }}>
                    {gt("暂无{label}通知", { label: categoryLabel })}
                  </div>
                  <div data-mobile-slot="body" style={{ fontSize: "var(--ex-text-body)" }}>
                    {gt("左右滑动或点击上方页码切换其他收件箱分类。")}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <MobileUnframedBottomNav
          activeTab="inbox"
          activeBot={activeBot}
          hasPending={data.pendingCards.length > 0}
          onSelectTab={onSelectTab}
        />
      </main>
    </div>
  );
}
