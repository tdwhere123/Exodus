import {
  ArrowLeft,
  CaretDown,
  CheckSquare,
  List,
  MagnifyingGlass,
  Plus,
  SlidersHorizontal,
  UsersThree,
} from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useGT } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { INSTANT_TRANSITION, SPRING_SNAP, useExodusReducedMotion } from "~/ui/motion/motionTokens";
import {
  MOBILE_INBOX_CATEGORIES,
  getInboxCategoryIndex,
  getInboxCategoryLabel,
  type MobileBotSummary,
  type MobileInboxCategory,
  type MobileTab,
} from "../mobileState";

export function MobileUnframedBottomNav({
  activeTab,
  activeBot,
  activeRoom,
  hasPending,
  onSelectTab,
}: {
  readonly activeTab: MobileTab;
  readonly activeBot: Pick<MobileBotSummary, "name" | "avatar"> | null;
  readonly activeRoom?:
    | {
        readonly name: string;
        readonly members: ReadonlyArray<Pick<MobileBotSummary, "id" | "name" | "avatar">>;
      }
    | null
    | undefined;
  readonly hasPending: boolean;
  readonly onSelectTab: (tab: MobileTab) => void;
}) {
  const gt = useGT();
  const reduced = useExodusReducedMotion();
  const targetName = activeRoom?.name ?? activeBot?.name ?? "Exodus";
  const botAvatar = activeBot?.avatar ?? null;
  const roomCluster = activeRoom ? activeRoom.members.slice(0, 2) : [];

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
        <span data-mobile-slot="nav-pill">
          {activeTab === "inbox" ? (
            <motion.span
              layoutId="mobile-nav-pill-bg"
              data-mobile-part="nav-pill-bg"
              transition={reduced ? INSTANT_TRANSITION : SPRING_SNAP}
              aria-hidden="true"
            />
          ) : null}
          <span data-mobile-part="nav-pill-icon">
            <CheckSquare size={22} weight={activeTab === "inbox" ? "fill" : "regular"} />
          </span>
          {hasPending ? <span aria-hidden="true" data-mobile-part="nav-pending-dot" /> : null}
        </span>
      </button>

      <button
        type="button"
        data-mobile-slot="nav-tab"
        data-active={activeTab === "chat"}
        aria-label={gt("当前对话 · {botName}", { botName: targetName })}
        aria-current={activeTab === "chat" ? "page" : undefined}
        onClick={() => onSelectTab("chat")}
      >
        <span data-mobile-slot="nav-pill">
          {activeTab === "chat" ? (
            <motion.span
              layoutId="mobile-nav-pill-bg"
              data-mobile-part="nav-pill-bg"
              transition={reduced ? INSTANT_TRANSITION : SPRING_SNAP}
              aria-hidden="true"
            />
          ) : null}
          <span data-mobile-part="nav-pill-icon">
            {roomCluster.length > 0 ? (
              <span data-mobile-part="nav-room-cluster">
                {roomCluster.map((member) => (
                  <NeighborAvatar
                    key={member.id}
                    name={member.name}
                    avatar={member.avatar}
                    variant="headshot"
                    size={24}
                    decorative
                  />
                ))}
              </span>
            ) : (
              <NeighborAvatar
                name={targetName}
                avatar={botAvatar}
                variant="headshot"
                size={30}
                decorative
              />
            )}
          </span>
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
          {activeTab === "bots" ? (
            <motion.span
              layoutId="mobile-nav-pill-bg"
              data-mobile-part="nav-pill-bg"
              transition={reduced ? INSTANT_TRANSITION : SPRING_SNAP}
              aria-hidden="true"
            />
          ) : null}
          <span data-mobile-part="nav-pill-icon">
            <UsersThree size={22} weight={activeTab === "bots" ? "fill" : "regular"} />
          </span>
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
        >
          <span data-mobile-part="pager-dot-pill" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

export function MobileInboxIslandHeader({
  category,
  statusText,
  statusDot = true,
  bots,
  onOpenMenu,
  onCycleCategory,
  onSearch,
}: {
  readonly category: MobileInboxCategory;
  readonly statusText: string;
  readonly statusDot?: boolean;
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
        <div data-mobile-part="avatar-cluster">
          {clusterBots.length > 0 ? (
            clusterBots.map((bot, idx) => (
              <div key={bot.id} data-mobile-part="avatar-cluster-item" data-cluster-index={idx}>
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
            <CaretDown size={11} weight="bold" data-mobile-part="caret-soft" />
          </span>
          <span data-slot="companion-island-status">
            {statusDot ? <span data-mobile-part="dot-accent" /> : null}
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
          <div data-mobile-part="avatar-cluster">
            {multiAvatars.map((bot, idx) => (
              <div key={bot.id} data-mobile-part="avatar-cluster-item" data-cluster-index={idx}>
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
            <CaretDown size={11} weight="bold" data-mobile-part="caret-soft" />
          </span>
          <span data-slot="companion-island-status">
            {statusDot ? <span data-mobile-part="dot-accent" /> : null}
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
