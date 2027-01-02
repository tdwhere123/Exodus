import { DEFAULT_NAVIGATION_SECTIONS, type NavigationSection } from "~/space/spaceLayout";
import type { BotPresenceJumpTarget } from "@exodus/client-runtime/bot";
import { T, useGT } from "gt-react";
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  CaretDown,
  Clock,
  ChatCircle,
  MagnifyingGlass,
  Plus,
  PushPin,
  UsersThree,
  WarningCircle,
} from "~/ui/icons";
import { observeBreathDot } from "~/ui/motion/syncedBreath";
import { ExpandableSearch } from "~/ui/motion/ExpandableSearch";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import {
  BotPresence,
  ContactContextMenu,
  RoomPresence,
  resolveBotMenuActionIds,
  type BotMenuHandlers,
  type ContactContextMenuState,
} from "./ContactOverlays";
import { ContactChatHits } from "./ContactChatHits";
import {
  contactAttention,
  contactLifecycle,
  filterContacts,
  type BotContact,
  type ContactIdentity,
  type ContactsRailProps,
  type RoomContact,
} from "./contactsTypes";
import "./contacts.css";

export function ContactPortrait({
  contact,
  size = 38,
  interactive = false,
  shape = "open",
}: {
  contact: ContactIdentity;
  size?: number;
  interactive?: boolean;
  shape?: "open" | "soft-round";
}) {
  return (
    <span data-slot="contact-portrait" data-ex-avatar-stage="" aria-hidden="true">
      <PortraitStage
        src={contact.portraitSrc ?? null}
        size={size}
        shape={shape}
        surface="rail"
        gesture={interactive ? "interactive" : false}
        {...(contact.opticalCenter ? { opticalCenter: contact.opticalCenter } : {})}
        fallbackLabel={contact.displayName}
      />
    </span>
  );
}

function RoomPortrait({ members, coordinatorId }: Pick<RoomContact, "members" | "coordinatorId">) {
  const coordinator = members.find((member) => member.id === coordinatorId);
  const portraits = coordinator
    ? [coordinator, ...members.filter((member) => member !== coordinator)]
    : members;
  const visibleCount = Math.min(3, members.length);
  const portraitSize = visibleCount === 1 ? 30 : visibleCount === 2 ? 22 : 20;
  return (
    <span data-slot="room-portraits" data-count={visibleCount} aria-hidden="true">
      {portraits.slice(0, 3).map((member) => (
        <ContactPortrait contact={member} key={member.id} size={portraitSize} shape="soft-round" />
      ))}
      {!members.length && <UsersThree size={18} />}
      {coordinator && <ChatCircle data-slot="room-coordinator-mark" size={11} weight="fill" />}
    </span>
  );
}

function ContactGroup({
  section,
  onToggle,
  name,
  collapsed,
  forceOpen = false,
  onCreate,
  createLabel,
  children,
}: {
  section: NavigationSection;
  onToggle: ((id: NavigationSection["id"]) => void) | undefined;
  name: ReactNode;
  collapsed: boolean;
  forceOpen?: boolean;
  onCreate: (() => void) | undefined;
  createLabel: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const listId = useId();
  const headingId = useId();
  const collapsedHeadingId = useId();
  const isExpanded = forceOpen || (onToggle ? section.expanded : open);
  const headerAdd = onCreate && (
    <button
      type="button"
      data-relation="contact-add"
      aria-label={createLabel}
      tabIndex={collapsed ? -1 : undefined}
      onClick={onCreate}
    >
      <Plus size={14} />
    </button>
  );
  const compactAdd = onCreate && (
    <button type="button" data-relation="contact-add" aria-label={createLabel} onClick={onCreate}>
      <Plus size={14} />
    </button>
  );
  return (
    <section
      aria-labelledby={collapsed ? collapsedHeadingId : headingId}
      data-relation="contact-group"
    >
      {collapsed && (
        <span id={collapsedHeadingId} className="sr-only">
          {name}
        </span>
      )}
      <header data-relation="contact-group-header" aria-hidden={collapsed || undefined}>
        <button
          type="button"
          data-relation="contact-group-toggle"
          aria-expanded={isExpanded}
          aria-controls={listId}
          tabIndex={collapsed ? -1 : undefined}
          aria-disabled={forceOpen || undefined}
          onClick={() => {
            if (!forceOpen) {
              if (onToggle) onToggle(section.id);
              else setOpen(!open);
            }
          }}
        >
          <span id={headingId}>{name}</span>
          <CaretDown size={11} />
        </button>
        {headerAdd}
      </header>
      <RevealDisclosure id={listId} open={collapsed || isExpanded}>
        {children}
      </RevealDisclosure>
      {collapsed && compactAdd}
    </section>
  );
}

function ContactRow({
  contact,
  pinned,
  collapsed,
  selected,
  onSelect,
  onPointerDown,
  onContextMenu,
  onJumpPresenceTarget,
}: {
  readonly contact: BotContact | RoomContact;
  readonly pinned?: boolean;
  readonly collapsed: boolean;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
  readonly onPointerDown?: ContactsRailProps["onBotPointerDown"];
  readonly onContextMenu?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  readonly onJumpPresenceTarget?:
    | ((botId: string, target: BotPresenceJumpTarget) => void)
    | undefined;
}) {
  const gt = useGT();
  const [presenceOpen, setPresenceOpen] = useState(false);
  const attention = contactAttention(contact);
  const isRoom = "members" in contact;
  const preview = {
    needs_you: contact.blockingReason,
    failed: contact.failedReason,
    unread: contact.latestMessagePreview,
    running: contact.runningPreview ?? gt("Running"),
    unready: gt("Model not ready"),
    archived: gt("Archived"),
    deleting: gt("Deleting…"),
    result: contact.resultPreview,
    idle: contact.latestMessagePreview,
  }[attention];
  const indicatorLabel =
    attention === "unread"
      ? gt("{count} unread messages", { count: contact.unreadCount ?? 0 })
      : attention === "needs_you"
        ? gt("Waiting for you")
        : attention === "failed"
          ? gt("Failed")
          : attention === "running"
            ? gt("Running")
            : undefined;
  const hasInteractivePresence =
    !isRoom && Boolean(onJumpPresenceTarget) && (contact.presence?.jumpTargets.length ?? 0) > 0;

  const button = (
    <button
      type="button"
      data-relation="contact-row"
      aria-current={selected || undefined}
      aria-label={
        collapsed
          ? [contact.displayName, indicatorLabel, preview].filter(Boolean).join(", ")
          : undefined
      }
      data-attention={attention}
      onPointerDown={onPointerDown && ((event) => onPointerDown(contact.id, event))}
      onClick={() => {
        if (presenceOpen) setPresenceOpen(false);
        onSelect(contact.id);
      }}
      onContextMenu={
        onContextMenu
          ? (event) => {
              if (presenceOpen) setPresenceOpen(false);
              onContextMenu(event);
            }
          : undefined
      }
    >
      {isRoom ? (
        <RoomPortrait members={contact.members} coordinatorId={contact.coordinatorId} />
      ) : (
        <ContactPortrait contact={contact} size={collapsed ? 24 : 32} interactive />
      )}
      <span data-relation="contact-copy" aria-hidden={collapsed || undefined}>
        <span data-relation="contact-name">
          {contact.displayName}
          {pinned && <PushPin aria-label={gt("Main Bot")} size={11} weight="regular" />}
        </span>
        <span data-relation="contact-preview">{preview}</span>
      </span>
      {indicatorLabel && (
        <span aria-label={indicatorLabel} data-relation="contact-indicator" role="img">
          {attention === "unread" ? (
            (contact.unreadCount ?? 0) > 99 ? (
              gt("99+")
            ) : (
              contact.unreadCount
            )
          ) : attention === "needs_you" ? (
            <Clock
              data-relation="contact-needs-you-icon"
              size={13}
              weight="bold"
              aria-hidden="true"
            />
          ) : attention === "failed" ? (
            <WarningCircle size={13} weight="fill" aria-hidden="true" />
          ) : (
            <span data-relation="contact-running-mark" ref={observeBreathDot} aria-hidden="true" />
          )}
        </span>
      )}
    </button>
  );

  if (hasInteractivePresence && !isRoom) {
    return (
      <div data-relation="contact-entry">
        <Popover
          open={presenceOpen}
          onOpenChange={(nextOpen, details) => {
            if (details.reason !== "trigger-press") setPresenceOpen(nextOpen);
          }}
        >
          <PopoverTrigger openOnHover delay={280} closeDelay={160} render={button} />
          <PopoverPopup
            align="start"
            data-ex-glass="dropdown"
            padding="compact"
            side="right"
            sideOffset={6}
            tooltipStyle
          >
            <BotPresence
              bot={contact}
              onJump={(target) => {
                setPresenceOpen(false);
                onJumpPresenceTarget?.(contact.id, target);
              }}
            />
          </PopoverPopup>
        </Popover>
      </div>
    );
  }

  return (
    <div data-relation="contact-entry">
      <Tooltip>
        <TooltipTrigger render={button} />
        <TooltipPopup variant="glass" side="right">
          {isRoom ? <RoomPresence room={contact} /> : <BotPresence bot={contact} />}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

export function ContactsRail({
  navigation,
  bots,
  rooms,
  mainBotId,
  selected,
  collapsed = false,
  searchQuery,
  onSearchQueryChange,
  searchFocusRequest,
  onRevealSearch,
  onSelectBot,
  onBotPointerDown,
  onRoomPointerDown,
  onSelectRoom,
  onCreateBot,
  onCreateRoom,
  onRenameBot,
  onOpenConfig,
  onOpenCompanion,
  onOpenPersona,
  onArchiveBot,
  onRestoreBot,
  onDeleteBot,
  onOpenRoomConfig,
  onOpenRoomCompanion,
  onJumpPresenceTarget,
  chatHits = [],
  chatSearchStatus = "idle",
  onSelectChatHit,
  footerSlot,
}: ContactsRailProps) {
  const gt = useGT();
  const [internalQuery, setInternalQuery] = useState("");
  const [compactFocusRequest, setCompactFocusRequest] = useState(0);
  const searchLabel = gt("Search neighbors, rooms, and conversations");
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContactContextMenuState | null>(null);
  const archivedListId = useId();
  const currentQuery = searchQuery ?? internalQuery;
  const handleQueryChange = (nextQuery: string) => {
    if (searchQuery === undefined) setInternalQuery(nextQuery);
    onSearchQueryChange?.(nextQuery);
  };
  const seenSearchFocusRef = useRef(0);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- consumes the global keyboard focus request and reveals the portal before focusing its input.
  useEffect(() => {
    if (!searchFocusRequest || searchFocusRequest === seenSearchFocusRef.current) return;
    seenSearchFocusRef.current = searchFocusRequest;
    if (collapsed) onRevealSearch?.();
  }, [collapsed, onRevealSearch, searchFocusRequest]);
  const ordered = [...bots].sort((a, b) => Number(b.id === mainBotId) - Number(a.id === mainBotId));
  const activeQuery = collapsed ? "" : currentQuery;
  const hasQuery = activeQuery.trim().length > 0;
  const filtered = filterContacts(ordered, rooms, activeQuery);
  const isArchived = (bot: BotContact) => {
    const lifecycle = contactLifecycle(bot);
    return lifecycle === "archived" || lifecycle === "deleting";
  };
  const activeBots = filtered.bots.filter((bot) => !isArchived(bot));
  const archivedBots = filtered.bots.filter(isArchived);
  const chatBlocking = chatSearchStatus === "pending" || chatSearchStatus === "error";
  const noMatches =
    hasQuery &&
    !chatBlocking &&
    filtered.bots.length === 0 &&
    filtered.rooms.length === 0 &&
    chatHits.length === 0;

  const botHandlers: BotMenuHandlers = {
    ...(onRenameBot ? { onRenameBot } : {}),
    ...(onOpenCompanion ? { onOpenCompanion } : {}),
    ...(onOpenConfig ? { onOpenConfig } : {}),
    ...(onOpenPersona ? { onOpenPersona } : {}),
    ...(onArchiveBot ? { onArchiveBot } : {}),
    ...(onRestoreBot ? { onRestoreBot } : {}),
    ...(onDeleteBot ? { onDeleteBot } : {}),
  };
  const hasRoomMenu = Boolean(onOpenRoomConfig || onOpenRoomCompanion);

  const renderBotRow = (bot: BotContact) => (
    <ContactRow
      key={bot.id}
      contact={bot}
      collapsed={collapsed}
      pinned={bot.id === mainBotId}
      selected={selected?.kind === "bot" && selected.id === bot.id}
      onSelect={onSelectBot}
      onPointerDown={onBotPointerDown}
      onJumpPresenceTarget={onJumpPresenceTarget}
      onContextMenu={
        resolveBotMenuActionIds(bot, botHandlers).length > 0
          ? (event) => {
              event.preventDefault();
              setContextMenu({ kind: "bot", bot, x: event.clientX, y: event.clientY });
            }
          : undefined
      }
    />
  );

  return (
    <nav
      data-relation="contacts-rail"
      aria-label={gt("Contacts")}
      data-collapsed={collapsed}
      data-compact-search={onRevealSearch ? "" : undefined}
      data-has-footer={footerSlot ? "" : undefined}
    >
      {collapsed && onRevealSearch ? (
        <div data-relation="contacts-compact-search">
          <button
            type="button"
            data-slot="expandable-search-trigger"
            aria-label={searchLabel}
            aria-expanded={false}
            onClick={() => {
              setCompactFocusRequest((request) => request + 1);
              onRevealSearch();
            }}
          >
            <MagnifyingGlass size={15} weight="regular" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <div data-relation="contacts-search" aria-hidden={collapsed || undefined} inert={collapsed}>
        <ExpandableSearch
          value={currentQuery}
          onValueChange={handleQueryChange}
          ariaLabel={searchLabel}
          holdFocus={collapsed}
          focusRequestId={(searchFocusRequest ?? 0) + compactFocusRequest}
        />
      </div>
      <div data-relation="contacts-scroll">
        {collapsed ? null : (
          <ContactChatHits
            hasQuery={hasQuery}
            hits={chatHits}
            status={chatSearchStatus}
            onSelect={onSelectChatHit}
          />
        )}
        {noMatches ? (
          <p data-relation="contact-empty" data-empty-search="">
            <T>No matching neighbors, rooms, or conversations</T>
          </p>
        ) : (
          (navigation?.sections ?? DEFAULT_NAVIGATION_SECTIONS).map((section) => {
            if (!hasQuery && !section.visible) return null;
            if (section.id === "neighbors")
              return (
                (!hasQuery || filtered.bots.length > 0) && (
                  <ContactGroup
                    key={section.id}
                    section={section}
                    onToggle={navigation?.onToggle}
                    name={<T>Neighbors</T>}
                    createLabel={gt("Create Bot")}
                    collapsed={collapsed}
                    forceOpen={hasQuery}
                    onCreate={onCreateBot}
                  >
                    {activeBots.map(renderBotRow)}
                    {archivedBots.length > 0 &&
                      (!collapsed && activeBots.length > 0 && !hasQuery ? (
                        <div data-relation="contact-archived-group">
                          <button
                            type="button"
                            data-relation="contact-archived-toggle"
                            aria-expanded={archivedOpen}
                            aria-controls={archivedListId}
                            onClick={() => setArchivedOpen(!archivedOpen)}
                          >
                            <span>{gt("Archived ({count})", { count: archivedBots.length })}</span>
                            <CaretDown size={11} aria-hidden="true" />
                          </button>
                          <RevealDisclosure id={archivedListId} open={archivedOpen}>
                            {archivedBots.map(renderBotRow)}
                          </RevealDisclosure>
                        </div>
                      ) : !collapsed || activeBots.length === 0 ? (
                        archivedBots.map(renderBotRow)
                      ) : null)}
                    {!collapsed && !hasQuery && !bots.length && (
                      <p data-relation="contact-empty">
                        <T>No neighbors yet</T>
                      </p>
                    )}
                  </ContactGroup>
                )
              );
            return (
              (!hasQuery || filtered.rooms.length > 0) && (
                <ContactGroup
                  key={section.id}
                  section={section}
                  onToggle={navigation?.onToggle}
                  name={<T>Rooms</T>}
                  createLabel={gt("Create Room")}
                  collapsed={collapsed}
                  forceOpen={hasQuery}
                  onCreate={onCreateRoom}
                >
                  {filtered.rooms.map((room) => (
                    <ContactRow
                      key={room.id}
                      contact={room}
                      collapsed={collapsed}
                      selected={selected?.kind === "room" && selected.id === room.id}
                      onSelect={onSelectRoom}
                      onPointerDown={onRoomPointerDown}
                      onContextMenu={
                        hasRoomMenu
                          ? (event) => {
                              event.preventDefault();
                              setContextMenu({
                                kind: "room",
                                room,
                                x: event.clientX,
                                y: event.clientY,
                              });
                            }
                          : undefined
                      }
                    />
                  ))}
                  {!collapsed && !hasQuery && !rooms.length && (
                    <p data-relation="contact-empty">
                      <T>No rooms yet</T>
                    </p>
                  )}
                </ContactGroup>
              )
            );
          })
        )}
      </div>
      {footerSlot ? <div data-relation="contacts-footer">{footerSlot}</div> : null}
      <ContactContextMenu
        state={contextMenu}
        onClose={() => setContextMenu(null)}
        botHandlers={botHandlers}
        onOpenRoomCompanion={onOpenRoomCompanion}
        onOpenRoomConfig={onOpenRoomConfig}
      />
    </nav>
  );
}
