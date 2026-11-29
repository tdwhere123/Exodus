import { T, useGT } from "gt-react";
import { useId, useState, type ReactNode } from "react";
import {
  CaretDown,
  CircleNotch,
  Crown,
  Plus,
  PushPin,
  UserCircle,
  UsersThree,
  WarningCircle,
} from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import {
  contactAttention,
  contactLifecycle,
  type BotContact,
  type ContactIdentity,
  type ContactsRailProps,
  type RoomContact,
} from "./contactsTypes";
import "./contacts.css";

export function ContactPortrait({ contact }: { contact: ContactIdentity }) {
  return (
    <span data-slot="contact-portrait" data-ex-avatar-stage="" aria-hidden="true">
      {contact.portraitSrc ? <img src={contact.portraitSrc} alt="" /> : <UserCircle />}
    </span>
  );
}

export function RoomPortrait({
  members,
  coordinatorId,
}: Pick<RoomContact, "members" | "coordinatorId">) {
  const coordinator = members.find((member) => member.id === coordinatorId);
  const portraits = coordinator
    ? [coordinator, ...members.filter((member) => member !== coordinator)]
    : members;
  return (
    <span data-slot="room-portraits" data-count={Math.min(3, members.length)} aria-hidden="true">
      {portraits.slice(0, 3).map((member) => (
        <ContactPortrait contact={member} key={member.id} />
      ))}
      {!members.length && <UsersThree />}
      {coordinator && <Crown data-slot="room-coordinator-mark" weight="fill" />}
    </span>
  );
}

function ContactGroup({
  name,
  collapsed,
  onCreate,
  createLabel,
  children,
}: {
  name: ReactNode;
  collapsed: boolean;
  onCreate: (() => void) | undefined;
  createLabel: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const listId = useId();
  const headingId = useId();
  const add = onCreate && (
    <button type="button" data-relation="contact-add" aria-label={createLabel} onClick={onCreate}>
      <Plus size={14} />
    </button>
  );
  return (
    <section aria-labelledby={headingId} data-relation="contact-group">
      {collapsed && (
        <span id={headingId} className="sr-only">
          {name}
        </span>
      )}
      {!collapsed && (
        <header>
          <button
            type="button"
            data-relation="contact-group-toggle"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
          >
            <span id={headingId}>{name}</span>
            <CaretDown size={11} />
          </button>
          {add}
        </header>
      )}
      <div id={listId} hidden={!collapsed && !open}>
        {children}
      </div>
      {collapsed && add}
    </section>
  );
}

function BotPresence({ bot }: { bot: BotContact }) {
  const gt = useGT();
  const lifecycle = contactLifecycle(bot);
  const lifecycleLabel = {
    unready: gt("Model not ready"),
    ready: gt("Ready"),
    archived: gt("Archived"),
  };
  const rows = [
    [gt("Chatting"), bot.chatting ? gt("Yes") : gt("No")],
    [gt("Background work"), bot.running ? (bot.runningPreview ?? gt("Running")) : gt("Idle")],
    ...(bot.failedReason ? [[gt("Failed"), bot.failedReason] as const] : []),
    [gt("Waiting for you"), bot.blockingReason ?? gt("No")],
    [gt("New result"), bot.resultPreview ?? gt("None")],
    [gt("Unread"), bot.unreadCount ?? gt("Unknown")],
    [gt("Lifecycle"), lifecycle ? lifecycleLabel[lifecycle] : gt("Unknown")],
  ] as const;
  return (
    <>
      <strong>{bot.displayName}</strong>
      {bot.bio && <p>{bot.bio}</p>}
      <dl data-relation="contact-presence">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function RoomPresence({ room }: { room: RoomContact }) {
  const gt = useGT();
  const coordinator = room.members.find((member) => member.id === room.coordinatorId);
  return (
    <>
      <strong>{room.displayName}</strong>
      <dl data-relation="contact-presence">
        <div>
          <dt>
            <T>Members</T>
          </dt>
          <dd>{room.members.map((member) => member.displayName).join(", ") || gt("None")}</dd>
        </div>
        <div>
          <dt>
            <T>Coordinator</T>
          </dt>
          <dd>{coordinator?.displayName ?? room.coordinatorId ?? gt("None")}</dd>
        </div>
        <div>
          <dt>
            <T>Discussion project</T>
          </dt>
          <dd>
            {room.projectId === null
              ? gt("No project mounted")
              : (room.projectName ?? room.projectId ?? gt("Unknown"))}
          </dd>
        </div>
      </dl>
    </>
  );
}

function ContactRow({
  contact,
  pinned,
  collapsed,
  selected,
  onSelect,
  onConfig,
  onCompanion,
}: {
  contact: BotContact | RoomContact;
  pinned?: boolean;
  collapsed: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  onConfig?: ((id: string) => void) | undefined;
  onCompanion?: ((id: string) => void) | undefined;
}) {
  const gt = useGT();
  const attention = contactAttention(contact);
  const preview = {
    needs_you: contact.blockingReason,
    failed: contact.failedReason,
    unread: contact.latestMessagePreview,
    running: contact.runningPreview ?? gt("Running"),
    unready: gt("Model not ready"),
    archived: gt("Archived"),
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
      onClick={() => onSelect(contact.id)}
      onContextMenu={
        onConfig
          ? (event) => {
              event.preventDefault();
              onConfig(contact.id);
            }
          : undefined
      }
    >
      {"members" in contact ? (
        <RoomPortrait members={contact.members} coordinatorId={contact.coordinatorId} />
      ) : (
        <ContactPortrait contact={contact} />
      )}
      {!collapsed && (
        <span data-relation="contact-copy">
          <span data-relation="contact-name">
            {contact.displayName}
            {pinned && <PushPin aria-label={gt("Main Bot")} size={12} />}
          </span>
          <span data-relation="contact-preview">{preview}</span>
        </span>
      )}
      {indicatorLabel && (
        <span aria-label={indicatorLabel} data-relation="contact-indicator" role="img">
          {attention === "unread" ? (
            (contact.unreadCount ?? 0) > 99 ? (
              gt("99+")
            ) : (
              contact.unreadCount
            )
          ) : attention === "needs_you" || attention === "failed" ? (
            <WarningCircle size={13} weight="fill" />
          ) : (
            <CircleNotch size={13} />
          )}
        </span>
      )}
    </button>
  );
  return (
    <div data-relation="contact-entry">
      <Tooltip>
        <TooltipTrigger render={button} />
        <TooltipPopup variant="glass" side="right">
          {"members" in contact ? <RoomPresence room={contact} /> : <BotPresence bot={contact} />}
        </TooltipPopup>
      </Tooltip>
      {onCompanion && (
        <button
          type="button"
          data-relation="contact-inspect"
          aria-label={gt("Open companion for {name}", { name: contact.displayName })}
          onClick={() => onCompanion(contact.id)}
        >
          <UserCircle size={14} />
        </button>
      )}
    </div>
  );
}

export function ContactsRail({
  bots,
  rooms,
  mainBotId,
  selected,
  collapsed = false,
  onSelectBot,
  onSelectRoom,
  onCreateBot,
  onCreateRoom,
  onOpenConfig,
  onOpenCompanion,
  onOpenRoomConfig,
  onOpenRoomCompanion,
}: ContactsRailProps) {
  const gt = useGT();
  const ordered = [...bots].sort((a, b) => Number(b.id === mainBotId) - Number(a.id === mainBotId));
  return (
    <nav data-relation="contacts-rail" aria-label={gt("Contacts")} data-collapsed={collapsed}>
      <ContactGroup
        name={<T>Neighbors</T>}
        createLabel={gt("Create Bot")}
        collapsed={collapsed}
        onCreate={onCreateBot}
      >
        {ordered.map((bot) => (
          <ContactRow
            key={bot.id}
            contact={bot}
            collapsed={collapsed}
            pinned={bot.id === mainBotId}
            selected={selected?.kind === "bot" && selected.id === bot.id}
            onSelect={onSelectBot}
            onConfig={onOpenConfig}
            onCompanion={onOpenCompanion}
          />
        ))}
        {!collapsed && !bots.length && (
          <p data-relation="contact-empty">
            <T>No neighbors yet</T>
          </p>
        )}
      </ContactGroup>
      <ContactGroup
        name={<T>Rooms</T>}
        createLabel={gt("Create Room")}
        collapsed={collapsed}
        onCreate={onCreateRoom}
      >
        {rooms.map((room) => (
          <ContactRow
            key={room.id}
            contact={room}
            collapsed={collapsed}
            selected={selected?.kind === "room" && selected.id === room.id}
            onSelect={onSelectRoom}
            onConfig={onOpenRoomConfig}
            onCompanion={onOpenRoomCompanion}
          />
        ))}
        {!collapsed && !rooms.length && (
          <p data-relation="contact-empty">
            <T>No rooms yet</T>
          </p>
        )}
      </ContactGroup>
    </nav>
  );
}
