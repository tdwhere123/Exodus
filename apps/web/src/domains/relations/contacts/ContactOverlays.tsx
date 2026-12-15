import type { BotPresenceJumpTarget } from "@exodus/client-runtime/bot";
import { T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";
import {
  Archive,
  ArrowCounterClockwise,
  ArrowSquareOut,
  BookOpen,
  Gear,
  IdentificationCard,
  PencilSimple,
  Trash,
  type Icon,
} from "~/ui/icons";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator } from "~/ui/overlays/menu";
import {
  describePresenceJumpTarget,
  formatBotPresenceDimensions,
  presenceJumpKey,
} from "./contactsProjection";
import {
  contactLifecycle,
  type BotContact,
  type ContactsRailProps,
  type RoomContact,
} from "./contactsTypes";

export type ContactContextMenuState =
  | { readonly kind: "bot"; readonly bot: BotContact; readonly x: number; readonly y: number }
  | { readonly kind: "room"; readonly room: RoomContact; readonly x: number; readonly y: number };

export type BotMenuHandlers = Pick<
  ContactsRailProps,
  | "onRenameBot"
  | "onOpenCompanion"
  | "onOpenConfig"
  | "onOpenPersona"
  | "onArchiveBot"
  | "onRestoreBot"
  | "onDeleteBot"
>;

interface BotMenuAction {
  readonly id: string;
  readonly icon: Icon;
  readonly label: ReactNode;
  readonly section: "primary" | "lifecycle";
  readonly destructive?: boolean;
  readonly onSelect: () => void;
}

function createPointAnchor(point: { readonly x: number; readonly y: number }) {
  return {
    getBoundingClientRect: () =>
      ({
        x: point.x,
        y: point.y,
        width: 0,
        height: 0,
        top: point.y,
        right: point.x,
        bottom: point.y,
        left: point.x,
        toJSON: () => ({}),
      }) as DOMRect,
  };
}

function buildBotMenuActions(bot: BotContact, handlers: BotMenuHandlers): BotMenuAction[] {
  const lifecycle = contactLifecycle(bot);
  const actions: BotMenuAction[] = [];
  if (handlers.onRenameBot) {
    actions.push({
      id: "rename",
      icon: PencilSimple,
      label: <T>Rename</T>,
      section: "primary",
      onSelect: () => handlers.onRenameBot?.(bot.id),
    });
  }
  if (handlers.onOpenCompanion) {
    actions.push({
      id: "companion",
      icon: IdentificationCard,
      label: <T>Open companion card</T>,
      section: "primary",
      onSelect: () => handlers.onOpenCompanion?.(bot.id),
    });
  }
  if (handlers.onOpenConfig) {
    actions.push({
      id: "config",
      icon: Gear,
      label: <T>Bot settings</T>,
      section: "primary",
      onSelect: () => handlers.onOpenConfig?.(bot.id),
    });
  }
  if (handlers.onOpenPersona) {
    actions.push({
      id: "persona",
      icon: BookOpen,
      label: <T>Long-Term Agreements</T>,
      section: "primary",
      onSelect: () => handlers.onOpenPersona?.(bot.id),
    });
  }
  if (lifecycle === "archived" && handlers.onRestoreBot) {
    actions.push({
      id: "restore",
      icon: ArrowCounterClockwise,
      label: <T>Restore</T>,
      section: "lifecycle",
      onSelect: () => handlers.onRestoreBot?.(bot.id),
    });
  } else if (lifecycle !== "archived" && lifecycle !== "deleting" && handlers.onArchiveBot) {
    actions.push({
      id: "archive",
      icon: Archive,
      label: <T>Archive</T>,
      section: "lifecycle",
      onSelect: () => handlers.onArchiveBot?.(bot.id),
    });
  }
  if (lifecycle !== "deleting" && handlers.onDeleteBot) {
    actions.push({
      id: "delete",
      icon: Trash,
      label: <T>Delete</T>,
      section: "lifecycle",
      destructive: true,
      onSelect: () => handlers.onDeleteBot?.(bot.id),
    });
  }
  return actions;
}

export function resolveBotMenuActionIds(
  bot: BotContact,
  handlers: BotMenuHandlers,
): ReadonlyArray<string> {
  return buildBotMenuActions(bot, handlers).map((action) => action.id);
}

export function BotPresence({
  bot,
  onJump,
}: {
  readonly bot: BotContact;
  readonly onJump?: ((target: BotPresenceJumpTarget) => void) | undefined;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  if (bot.presence) {
    const rows = formatBotPresenceDimensions(bot.presence, resolveMessage);
    const { jumpTargets } = bot.presence;
    return (
      <div data-relation="contact-presence-card">
        <strong>{bot.displayName}</strong>
        {bot.bio && <p data-relation="contact-presence-bio">{bot.bio}</p>}
        <dl data-relation="contact-presence">
          {rows.map((row) => (
            <div key={row.key} data-dimension={row.key} data-tone={row.tone}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
        {onJump && jumpTargets.length > 0 && (
          <div data-relation="contact-presence-jumps">
            {jumpTargets.map((target, index) => (
              <button
                key={presenceJumpKey(target, index)}
                type="button"
                data-relation="contact-presence-jump"
                data-jump-kind={target.kind}
                onClick={() => onJump(target)}
              >
                <span>{describePresenceJumpTarget(bot.presence!, target, resolveMessage)}</span>
                <ArrowSquareOut size={12} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }
  const lifecycle = contactLifecycle(bot);
  const lifecycleLabel = {
    unready: gt("Model not ready"),
    ready: gt("Ready"),
    archived: gt("Archived"),
    deleting: gt("Deleting…"),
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
    <div data-relation="contact-presence-card">
      <strong>{bot.displayName}</strong>
      {bot.bio && <p data-relation="contact-presence-bio">{bot.bio}</p>}
      <dl data-relation="contact-presence">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function RoomPresence({ room }: { readonly room: RoomContact }) {
  const gt = useGT();
  const coordinator = room.members.find((member) => member.id === room.coordinatorId);
  return (
    <div data-relation="contact-presence-card">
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
    </div>
  );
}

export function ContactContextMenu({
  state,
  onClose,
  botHandlers,
  onOpenRoomCompanion,
  onOpenRoomConfig,
}: {
  readonly state: ContactContextMenuState | null;
  readonly onClose: () => void;
  readonly botHandlers: BotMenuHandlers;
  readonly onOpenRoomCompanion: ContactsRailProps["onOpenRoomCompanion"];
  readonly onOpenRoomConfig: ContactsRailProps["onOpenRoomConfig"];
}) {
  const actions = state?.kind === "bot" ? buildBotMenuActions(state.bot, botHandlers) : [];
  const primary = actions.filter((action) => action.section === "primary");
  const lifecycle = actions.filter((action) => action.section === "lifecycle");
  const renderAction = ({ id, icon: ActionIcon, label, destructive, onSelect }: BotMenuAction) => (
    <MenuItem key={id} variant={destructive ? "destructive" : "default"} onClick={onSelect}>
      <ActionIcon size={14} aria-hidden="true" />
      <MenuItemLabel>{label}</MenuItemLabel>
    </MenuItem>
  );

  return (
    <Menu
      open={state !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <MenuPopup align="start" side="bottom" anchor={state ? createPointAnchor(state) : undefined}>
        {state?.kind === "bot" ? (
          <>
            {primary.map(renderAction)}
            {primary.length > 0 && lifecycle.length > 0 && <MenuSeparator />}
            {lifecycle.map(renderAction)}
          </>
        ) : state?.kind === "room" ? (
          <>
            {onOpenRoomCompanion && (
              <MenuItem onClick={() => onOpenRoomCompanion(state.room.id)}>
                <IdentificationCard size={14} aria-hidden="true" />
                <MenuItemLabel>
                  <T>Open companion card</T>
                </MenuItemLabel>
              </MenuItem>
            )}
            {onOpenRoomConfig && (
              <MenuItem onClick={() => onOpenRoomConfig(state.room.id)}>
                <Gear size={14} aria-hidden="true" />
                <MenuItemLabel>
                  <T>Room settings</T>
                </MenuItemLabel>
              </MenuItem>
            )}
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
