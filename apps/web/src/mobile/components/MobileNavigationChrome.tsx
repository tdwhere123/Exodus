import {
  Archive,
  ArrowLeft,
  CalendarBlank,
  Cards,
  CaretDown,
  ChatsCircle,
  CheckSquare,
  ClockCounterClockwise,
  EnvelopeSimple,
  FolderSimple,
  List,
  MagnifyingGlass,
  Plus,
  Rss,
  SlidersHorizontal,
  Tray,
  UsersThree,
} from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useGT, useMessages } from "gt-react";
import { useRef } from "react";
import {
  useMainPortraitReactions,
  type MainPortraitReactionSource,
} from "~/domains/relations/avatar/neighborPresence";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ActivityBreathLine } from "~/ui/motion/ActivityShimmer";
import type { PortraitActivity } from "~/ui/motion/PortraitStage";
import { INSTANT_TRANSITION, SPRING_SNAP, useExodusReducedMotion } from "~/ui/motion/motionTokens";
import {
  MOBILE_INBOX_CATEGORIES,
  type MobileBotSummary,
  type MobileHostConnectionState,
  type MobileInboxCategory,
  type MobileInboxViewMode,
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

  return (
    <nav data-mobile-slot="bottom-nav" aria-label={gt("Main navigation")}>
      <button
        type="button"
        data-mobile-slot="nav-tab"
        data-active={activeTab === "inbox"}
        aria-label={gt("Inbox")}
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
        aria-label={gt("Current conversation · {botName}", { botName: targetName })}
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
            <ChatsCircle size={22} weight={activeTab === "chat" ? "fill" : "regular"} />
          </span>
        </span>
      </button>

      <button
        type="button"
        data-mobile-slot="nav-tab"
        data-active={activeTab === "bots"}
        aria-label={gt("Bot directory")}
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

export function MobileInboxViewModeSwitch({
  viewMode,
  onSelectViewMode,
}: {
  readonly viewMode: MobileInboxViewMode;
  readonly onSelectViewMode: (viewMode: MobileInboxViewMode) => void;
}) {
  const gt = useGT();
  return (
    <div data-mobile-part="inbox-view-switch" role="tablist" aria-label={gt("Display mode")}>
      <button
        type="button"
        role="tab"
        aria-selected={viewMode === "cards"}
        data-mobile-part="inbox-view-btn"
        data-active={viewMode === "cards"}
        onClick={() => onSelectViewMode("cards")}
      >
        <Cards size={15} weight={viewMode === "cards" ? "fill" : "regular"} />
        <span>{gt("Cards")}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={viewMode === "timeline"}
        data-mobile-part="inbox-view-btn"
        data-active={viewMode === "timeline"}
        onClick={() => onSelectViewMode("timeline")}
      >
        <ClockCounterClockwise size={15} weight={viewMode === "timeline" ? "bold" : "regular"} />
        <span>{gt("Timeline")}</span>
      </button>
    </div>
  );
}

function renderCategoryIcon(id: MobileInboxCategory, active: boolean) {
  const weight = active ? "fill" : "regular";
  switch (id) {
    case "all":
      return <Tray size={16} weight={weight} />;
    case "mail":
      return <EnvelopeSimple size={16} weight={weight} />;
    case "project":
      return <FolderSimple size={16} weight={weight} />;
    case "feed":
      return <Rss size={16} weight={active ? "bold" : "regular"} />;
    case "calendar":
      return <CalendarBlank size={16} weight={weight} />;
    case "archive":
      return <Archive size={16} weight={weight} />;
  }
}

export function MobileInboxCategoryBar({
  activeCategory,
  onSelectCategory,
}: {
  readonly activeCategory: MobileInboxCategory;
  readonly onSelectCategory: (category: MobileInboxCategory) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <div data-mobile-part="inbox-category-bar" role="tablist" aria-label={gt("Inbox categories")}>
      {MOBILE_INBOX_CATEGORIES.map((entry) => {
        const active = entry.id === activeCategory;
        return (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={resolve(entry.label)}
            data-mobile-part="inbox-category-chip"
            data-active={active}
            onClick={() => onSelectCategory(entry.id)}
          >
            <span data-mobile-part="inbox-category-icon" aria-hidden="true">
              {renderCategoryIcon(entry.id, active)}
            </span>
            {active ? (
              <span data-mobile-part="inbox-category-label">{resolve(entry.label)}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function MobileInboxIslandHeader({
  statusText,
  hostState = "connected",
  onOpenMenu,
  onSearch,
}: {
  readonly statusText: string;
  readonly hostState?: MobileHostConnectionState | undefined;
  readonly onOpenMenu: () => void;
  readonly onSearch: () => void;
}) {
  const gt = useGT();
  const isOnline = hostState === "connected";

  return (
    <header data-mobile-part="inbox-v3-header" data-slot="conversation-header">
      <button
        type="button"
        data-mobile-slot="glass-circle-btn"
        aria-label={gt("Open workspace menu")}
        onClick={onOpenMenu}
      >
        <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
          <List size={19} weight="regular" />
        </span>
      </button>

      <div data-mobile-part="inbox-v3-title-stack">
        <div data-mobile-part="inbox-v3-title">{gt("Inbox")}</div>
        <div data-mobile-part="inbox-v3-subtitle" data-online={isOnline}>
          <span data-mobile-part={isOnline ? "dot-accent" : "dot-muted"} aria-hidden="true" />
          <span>{statusText}</span>
        </div>
      </div>

      <button
        type="button"
        data-mobile-slot="glass-circle-btn"
        aria-label={gt("Search inbox")}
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
  portraitActivity = "static",
  portraitReactionSource,
  hidePortrait = false,
  presenceState,
  replying = false,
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
  readonly portraitActivity?: PortraitActivity | undefined;
  readonly portraitReactionSource?: MainPortraitReactionSource | null | undefined;
  readonly hidePortrait?: boolean | undefined;
  readonly presenceState?: string | undefined;
  readonly replying?: boolean | undefined;
  readonly statusText: string;
  readonly statusDot?: boolean;
  readonly leftIcon?: "back" | "menu";
  readonly rightIcon?: "settings" | "search" | "plus";
  readonly onLeftClick: () => void;
  readonly onIslandClick?: (() => void) | undefined;
  readonly onRightClick?: (() => void) | undefined;
}) {
  const gt = useGT();
  const headerRef = useRef<HTMLElement>(null);
  useMainPortraitReactions(headerRef, hidePortrait ? null : portraitReactionSource);
  const multiAvatars = clusterBots && clusterBots.length > 0 ? clusterBots.slice(0, 3) : null;

  return (
    <header ref={headerRef} data-mobile-slot="island-bar" data-slot="conversation-header">
      <button
        type="button"
        data-mobile-slot="glass-circle-btn"
        aria-label={leftIcon === "back" ? gt("Return to inbox") : gt("Open workspace menu")}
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
        aria-label={gt("Expand companion island · {botName}", { botName })}
        onClick={onIslandClick}
        disabled={!onIslandClick}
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
        ) : hidePortrait ? null : (
          <NeighborAvatar
            name={botName}
            avatar={botAvatar}
            variant="headshot"
            size={56}
            surface="island"
            activity={portraitActivity}
            gesture={portraitActivity !== "static"}
            decorative
          />
        )}
        <div data-slot="companion-island-caption">
          <span data-slot="companion-island-pill">
            <span>{botName}</span>
            <CaretDown size={11} weight="bold" data-mobile-part="caret-soft" />
          </span>
          {statusText ? (
            <span
              data-slot="companion-island-status"
              data-presence-state={presenceState}
              aria-live="polite"
            >
              {statusDot ? <span data-mobile-part="dot-accent" /> : null}
              <span>{statusText}</span>
            </span>
          ) : null}
          {replying && statusText ? <ActivityBreathLine /> : null}
        </div>
      </button>

      {onRightClick ? (
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={
            rightIcon === "settings"
              ? gt("Model and reasoning effort")
              : rightIcon === "plus"
                ? gt("New conversation")
                : gt("Search")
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
      ) : (
        <span />
      )}
    </header>
  );
}
