import type { ReactNode } from "react";
import { useGT } from "gt-react";
import {
  ArrowLeft,
  ArrowUp,
  CaretDown,
  CaretUp,
  CheckSquare,
  Envelope,
  FolderOpen,
  GitPullRequest,
  Lightning,
  List,
  MagnifyingGlass,
  Microphone,
  Paperclip,
  Plus,
  RssSimple,
  SlidersHorizontal,
  UsersThree,
} from "@phosphor-icons/react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import type { InboxObservedKind } from "~/domains/work/inbox/inboxTypes";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import {
  MOBILE_INBOX_CATEGORIES,
  getInboxCategoryIndex,
  getInboxCategoryLabel,
  type MobileBotSummary,
  type MobileInboxCategory,
  type MobileNotificationDeckGroup,
  type MobileTab,
} from "./mobileState";

export function MobileUnframedBottomNav({
  activeTab,
  activeBot,
  hasPending,
  onSelectTab,
}: {
  readonly activeTab: MobileTab;
  readonly activeBot: Pick<MobileBotSummary, "name" | "avatar"> | null;
  readonly hasPending: boolean;
  readonly onSelectTab: (tab: MobileTab) => void;
}) {
  const gt = useGT();
  const botName = activeBot?.name ?? "Exodus";
  const botAvatar = activeBot?.avatar ?? null;

  return (
    <nav data-mobile-slot="bottom-nav" aria-label={gt("主导航")}>
      <button
        type="button"
        data-mobile-slot="nav-tab"
        data-active={activeTab === "inbox"}
        aria-label={gt("收件箱")}
        aria-current={activeTab === "inbox" ? "page" : undefined}
        onClick={() => onSelectTab("inbox")}
      >
        <span data-mobile-slot="nav-pill" style={{ position: "relative" }}>
          <CheckSquare size={22} weight={activeTab === "inbox" ? "fill" : "regular"} />
          {hasPending ? (
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                top: 4,
                right: 12,
                width: 7,
                height: 7,
                borderRadius: 999,
                background: "var(--ex-accent)",
                boxShadow: "0 0 0 1.5px var(--ex-reading-paper)",
              }}
            />
          ) : null}
        </span>
      </button>

      <button
        type="button"
        data-mobile-slot="nav-tab"
        data-active={activeTab === "chat"}
        aria-label={gt("当前对话 · {botName}", { botName })}
        aria-current={activeTab === "chat" ? "page" : undefined}
        onClick={() => onSelectTab("chat")}
      >
        <span data-mobile-slot="nav-pill">
          <NeighborAvatar
            name={botName}
            avatar={botAvatar}
            variant="headshot"
            size={30}
            decorative
          />
        </span>
      </button>

      <button
        type="button"
        data-mobile-slot="nav-tab"
        data-active={activeTab === "bots"}
        aria-label={gt("Bot 名录")}
        aria-current={activeTab === "bots" ? "page" : undefined}
        onClick={() => onSelectTab("bots")}
      >
        <span data-mobile-slot="nav-pill">
          <UsersThree size={22} weight={activeTab === "bots" ? "fill" : "regular"} />
        </span>
      </button>
    </nav>
  );
}

export function MobileWhisperPagerDots({
  activeCategory,
  onSelectCategory,
}: {
  readonly activeCategory: MobileInboxCategory;
  readonly onSelectCategory: (category: MobileInboxCategory) => void;
}) {
  const gt = useGT();
  const activeIndex = getInboxCategoryIndex(activeCategory);
  return (
    <div data-mobile-slot="pager-dots" role="tablist" aria-label={gt("收件箱分类页码")}>
      {MOBILE_INBOX_CATEGORIES.map((entry, idx) => (
        <button
          key={entry.id}
          type="button"
          role="tab"
          aria-selected={idx === activeIndex}
          aria-label={entry.label}
          data-mobile-slot="pager-dot"
          data-active={idx === activeIndex}
          onClick={() => onSelectCategory(entry.id)}
        />
      ))}
    </div>
  );
}

export function MobileInboxIslandHeader({
  category,
  statusText,
  bots,
  onOpenMenu,
  onCycleCategory,
  onSearch,
}: {
  readonly category: MobileInboxCategory;
  readonly statusText: string;
  readonly bots: ReadonlyArray<Pick<MobileBotSummary, "id" | "name" | "avatar">>;
  readonly onOpenMenu: () => void;
  readonly onCycleCategory: () => void;
  readonly onSearch: () => void;
}) {
  const gt = useGT();
  const clusterBots = bots.slice(0, 3);
  const categoryLabel = getInboxCategoryLabel(category);

  return (
    <header data-mobile-slot="island-bar" data-slot="conversation-header">
      <button
        type="button"
        data-mobile-slot="glass-circle-btn"
        aria-label={gt("打开工作区菜单")}
        onClick={onOpenMenu}
      >
        <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
          <List size={19} weight="regular" />
        </span>
      </button>

      <button
        type="button"
        data-mobile-slot="island-trigger"
        aria-label={gt("收件箱分类 · {categoryLabel}", { categoryLabel })}
        onClick={onCycleCategory}
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            height: 38,
            minWidth: 92,
          }}
        >
          {clusterBots.length > 0 ? (
            clusterBots.map((bot, idx) => (
              <div
                key={bot.id}
                style={{
                  marginLeft: idx === 0 ? 0 : -8,
                  zIndex: idx === 1 ? 3 : 2 - idx,
                }}
              >
                <NeighborAvatar
                  name={bot.name}
                  avatar={bot.avatar}
                  variant="headshot"
                  size={idx === 1 ? 36 : 33}
                  decorative
                />
              </div>
            ))
          ) : (
            <NeighborAvatar name="Exodus" avatar={null} variant="headshot" size={34} decorative />
          )}
        </div>
        <div data-slot="companion-island-caption">
          <span data-slot="companion-island-pill">
            <span>{categoryLabel}</span>
            <CaretDown size={11} weight="bold" style={{ opacity: 0.65 }} />
          </span>
          <span data-slot="companion-island-status">
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 999,
                background: "var(--ex-accent)",
              }}
            />
            <span>{statusText}</span>
          </span>
        </div>
      </button>

      <button
        type="button"
        data-mobile-slot="glass-circle-btn"
        aria-label={gt("搜索收件箱")}
        onClick={onSearch}
      >
        <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
          <MagnifyingGlass size={18} weight="regular" />
        </span>
      </button>
    </header>
  );
}

export function MobileCompanionIslandBar({
  botName,
  botAvatar,
  clusterBots,
  statusText,
  statusDot,
  leftIcon = "back",
  rightIcon = "settings",
  onLeftClick,
  onIslandClick,
  onRightClick,
}: {
  readonly botName: string;
  readonly botAvatar: string | null;
  readonly clusterBots?:
    | ReadonlyArray<Pick<MobileBotSummary, "id" | "name" | "avatar">>
    | undefined;
  readonly statusText: string;
  readonly statusDot?: boolean;
  readonly leftIcon?: "back" | "menu";
  readonly rightIcon?: "settings" | "search" | "plus";
  readonly onLeftClick: () => void;
  readonly onIslandClick: () => void;
  readonly onRightClick: () => void;
}) {
  const gt = useGT();
  const multiAvatars = clusterBots && clusterBots.length > 0 ? clusterBots.slice(0, 3) : null;

  return (
    <header data-mobile-slot="island-bar" data-slot="conversation-header">
      <button
        type="button"
        data-mobile-slot="glass-circle-btn"
        aria-label={leftIcon === "back" ? gt("返回收件箱") : gt("打开工作区菜单")}
        onClick={onLeftClick}
      >
        <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
          {leftIcon === "back" ? (
            <ArrowLeft size={18} weight="regular" />
          ) : (
            <List size={19} weight="regular" />
          )}
        </span>
      </button>

      <button
        type="button"
        data-mobile-slot="island-trigger"
        aria-label={gt("展开灵动岛 · {botName}", { botName })}
        onClick={onIslandClick}
      >
        {multiAvatars ? (
          <div
            style={{
              display: "flex",
              alignItems: "flex-end",
              justifyContent: "center",
              height: 38,
              minWidth: 92,
            }}
          >
            {multiAvatars.map((bot, idx) => (
              <div
                key={bot.id}
                style={{
                  marginLeft: idx === 0 ? 0 : -8,
                  zIndex: idx === 1 ? 3 : 2 - idx,
                }}
              >
                <NeighborAvatar
                  name={bot.name}
                  avatar={bot.avatar}
                  variant="headshot"
                  size={idx === 1 ? 36 : 33}
                  decorative
                />
              </div>
            ))}
          </div>
        ) : (
          <NeighborAvatar
            name={botName}
            avatar={botAvatar}
            variant="headshot"
            size={42}
            decorative
          />
        )}
        <div data-slot="companion-island-caption">
          <span data-slot="companion-island-pill">
            <span>{botName}</span>
            <CaretDown size={11} weight="bold" style={{ opacity: 0.65 }} />
          </span>
          <span data-slot="companion-island-status">
            {statusDot ? (
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background: "var(--ex-accent)",
                }}
              />
            ) : null}
            <span>{statusText}</span>
          </span>
        </div>
      </button>

      <button
        type="button"
        data-mobile-slot="glass-circle-btn"
        aria-label={
          rightIcon === "settings"
            ? gt("模型与推理强度")
            : rightIcon === "plus"
              ? gt("新建对话")
              : gt("搜索")
        }
        onClick={onRightClick}
      >
        <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
          {rightIcon === "settings" ? (
            <SlidersHorizontal size={18} weight="regular" />
          ) : rightIcon === "plus" ? (
            <Plus size={18} weight="regular" />
          ) : (
            <MagnifyingGlass size={18} weight="regular" />
          )}
        </span>
      </button>
    </header>
  );
}

export function MobilePureTextResourceBar({
  text,
  expanded = false,
  onClick,
}: {
  readonly text: string;
  readonly expanded?: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      data-mobile-slot="pure-resource-line"
      aria-label={expanded ? gt("收起产物面板") : gt("展开产物面板")}
      onClick={onClick}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          minWidth: 0,
          fontSize: "calc(var(--ex-text-ui) + 0.5px)",
          color: "var(--ex-text-muted)",
        }}
      >
        <Paperclip
          size={15}
          weight="regular"
          style={{ color: "var(--ex-accent)", flexShrink: 0 }}
        />
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontWeight: 500,
            color: "var(--ex-text)",
          }}
        >
          {text}
        </span>
      </div>
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 3,
          fontSize: "var(--ex-text-ui)",
          fontWeight: 500,
          color: "var(--ex-accent)",
          flexShrink: 0,
        }}
      >
        {expanded ? gt("收起") : gt("展开")}
        {expanded ? <CaretDown size={12} weight="bold" /> : <CaretUp size={12} weight="bold" />}
      </span>
    </button>
  );
}

export function MobileDynamicComposer({
  value,
  placeholder,
  onChange,
  onSend,
}: {
  readonly value: string;
  readonly placeholder: string;
  readonly onChange: (next: string) => void;
  readonly onSend: () => void;
}) {
  const gt = useGT();
  const isTyping = value.trim().length > 0 || value.includes("\n");
  const mode = isTyping ? "typing" : "idle";

  return (
    <div
      data-mobile-slot="dynamic-composer"
      data-mode={mode}
      style={{ padding: "0 14px 4px 14px", flexShrink: 0 }}
    >
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          {mode === "idle" ? (
            <div
              style={{
                height: 52,
                padding: "0 6px 0 8px",
                display: "flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <button
                type="button"
                aria-label={gt("添加附件")}
                style={{
                  width: 40,
                  height: 40,
                  border: "none",
                  background: "transparent",
                  color: "var(--ex-text-muted)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  cursor: "pointer",
                }}
              >
                <Plus size={19} weight="regular" />
              </button>
              <input
                type="text"
                value={value}
                placeholder={placeholder}
                aria-label={placeholder}
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && value.trim()) {
                    event.preventDefault();
                    onSend();
                  }
                }}
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  fontSize: "var(--ex-text-title)",
                  color: "var(--ex-text)",
                  fontFamily: "inherit",
                }}
              />
              <button
                type="button"
                aria-label={gt("语音输入")}
                style={{
                  width: 40,
                  height: 40,
                  border: "none",
                  background: "transparent",
                  color: "var(--ex-text-muted)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  cursor: "pointer",
                }}
              >
                <Microphone size={18} weight="regular" />
              </button>
              <button
                type="button"
                aria-label={gt("发送消息")}
                onClick={onSend}
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 999,
                  border: "none",
                  background: "var(--ex-accent)",
                  color: "var(--ex-action-fg)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  cursor: "pointer",
                }}
              >
                <ArrowUp size={18} weight="bold" />
              </button>
            </div>
          ) : (
            <div style={{ padding: "12px 14px 8px 14px" }}>
              <textarea
                value={value}
                rows={Math.min(4, Math.max(2, value.split("\n").length))}
                placeholder={placeholder}
                aria-label={placeholder}
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && value.trim()) {
                    event.preventDefault();
                    onSend();
                  }
                }}
                style={{
                  width: "100%",
                  border: "none",
                  outline: "none",
                  resize: "none",
                  background: "transparent",
                  fontSize: "var(--ex-text-title)",
                  lineHeight: 1.56,
                  color: "var(--ex-text)",
                  fontFamily: "inherit",
                  marginBottom: 8,
                }}
              />
              <div
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
              >
                <button
                  type="button"
                  aria-label={gt("添加附件")}
                  style={{
                    width: 40,
                    height: 40,
                    border: "none",
                    background: "transparent",
                    color: "var(--ex-text-muted)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <Plus size={19} weight="regular" />
                </button>
                <button
                  type="button"
                  aria-label={gt("发送消息")}
                  onClick={onSend}
                  style={{
                    width: 38,
                    height: 38,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--ex-accent)",
                    color: "var(--ex-action-fg)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <ArrowUp size={18} weight="bold" />
                </button>
              </div>
            </div>
          )}
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}

function renderSourceIcon(kind: InboxObservedKind): ReactNode {
  switch (kind) {
    case "gmail":
    case "imap":
      return <Envelope size={15} weight="regular" />;
    case "pull-request":
    case "issue":
      return <GitPullRequest size={15} weight="regular" />;
    case "rss":
      return <RssSimple size={15} weight="regular" />;
    case "environment":
      return <FolderOpen size={15} weight="regular" />;
    default:
      return <Lightning size={15} weight="regular" />;
  }
}

export function MobileNotificationDeck({
  deck,
  expanded,
  onToggle,
}: {
  readonly deck: MobileNotificationDeckGroup;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const top = deck.items[0];
  if (!top) return null;
  const peekLevels = Math.min(2, Math.max(0, deck.items.length - 1));
  const icon = renderSourceIcon(deck.kind);

  if (expanded) {
    return (
      <section aria-label={gt("已展开 {source}", { source: deck.sourceLabel })}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 4px 10px 4px",
          }}
        >
          <span
            data-mobile-slot="meta"
            style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#5e7066" }}
          >
            <span style={{ display: "inline-flex", color: "#5e7066" }}>{icon}</span>
            <span>
              {gt("{source} · {count} 条", { source: deck.sourceLabel, count: deck.items.length })}
            </span>
          </span>
          <button
            type="button"
            onClick={onToggle}
            style={{
              minHeight: 48,
              border: "none",
              background: "transparent",
              color: "#5e7066",
              fontSize: "var(--ex-text-ui)",
              fontWeight: 500,
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              padding: "0 4px",
              cursor: "pointer",
            }}
          >
            {gt("收起")} <CaretUp size={12} weight="bold" />
          </button>
        </div>
        <ol data-mobile-slot="notif-deck" data-open="true">
          {deck.items.map((item) => (
            <li key={item.id} data-mobile-slot="notif-card" style={{ padding: "16px 18px" }}>
              <div data-mobile-slot="title" style={{ marginBottom: 4 }}>
                {item.title}
              </div>
              <div
                data-mobile-slot="body"
                style={{ fontSize: "var(--ex-text-body)", marginBottom: 6 }}
              >
                {item.body}
              </div>
              <div data-mobile-slot="meta">{item.time}</div>
            </li>
          ))}
        </ol>
      </section>
    );
  }

  return (
    <ol
      data-mobile-slot="notif-deck"
      data-open="false"
      style={{ ["--inbox-peek-levels" as string]: String(peekLevels) }}
    >
      {peekLevels >= 2 ? (
        <li data-mobile-slot="notif-card" data-peek="2" aria-hidden="true" />
      ) : null}
      {peekLevels >= 1 ? (
        <li data-mobile-slot="notif-card" data-peek="1" aria-hidden="true" />
      ) : null}
      <li data-mobile-slot="notif-card">
        <button
          type="button"
          onClick={onToggle}
          style={{
            width: "100%",
            border: "none",
            background: "transparent",
            padding: 0,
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
              marginBottom: 8,
            }}
          >
            <span
              data-mobile-slot="meta"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#687a70" }}
            >
              <span style={{ display: "inline-flex", color: "#687a70" }}>{icon}</span>
              <span>{deck.sourceLabel}</span>
            </span>
            {deck.items.length > 1 ? (
              <span
                data-mobile-slot="meta"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  color: "#5e7066",
                  fontWeight: 500,
                }}
              >
                {gt("{count} 条", { count: deck.items.length })}{" "}
                <CaretDown size={11} weight="bold" />
              </span>
            ) : null}
          </div>
          <div data-mobile-slot="title" style={{ marginBottom: 5 }}>
            {top.title}
          </div>
          <div
            data-mobile-slot="body"
            style={{
              fontSize: "var(--ex-text-body)",
              marginBottom: 8,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {top.body}
          </div>
          <div data-mobile-slot="meta">{top.time}</div>
        </button>
      </li>
    </ol>
  );
}
