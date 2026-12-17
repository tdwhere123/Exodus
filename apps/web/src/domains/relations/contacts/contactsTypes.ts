import type { NavigationSection } from "~/space/spaceLayout";
import type { BotPresenceJumpTarget, BotPresenceSummary } from "@exodus/client-runtime/bot";
import type { PointerEvent, ReactNode } from "react";

export interface ContactOpticalCenter {
  readonly x: number;
  readonly y: number;
}

export interface ContactIdentity {
  readonly id: string;
  readonly displayName: string;
  readonly portraitSrc?: string;
  readonly opticalCenter?: ContactOpticalCenter;
}

interface ContactActivity {
  readonly blockingReason: string | null;
  readonly failedReason?: string;
  readonly unreadCount: number | null;
  readonly latestMessagePreview: string | null;
  readonly running: boolean;
  readonly runningPreview?: string;
  readonly resultPreview?: string;
}

export type BotLifecycle = "ready" | "unready" | "archived" | "deleting";
export type ContactAttentionState =
  | Exclude<BotLifecycle, "ready">
  | "needs_you"
  | "failed"
  | "unread"
  | "running"
  | "result"
  | "idle";

export interface ContactBotItem extends ContactIdentity, ContactActivity {
  readonly bio: string;
  readonly chatting: boolean;
  readonly lifecycleState?: BotLifecycle;
  readonly conversationId?: string | null;
  readonly presence?: BotPresenceSummary;
}

export interface BotContact extends ContactBotItem {
  /** The specimen directory supplies its lifecycle projection under this name. */
  readonly lifecycle?: BotLifecycle;
}

/** A byline is part of the stored display name, never a separate identity. */
export function botNameLines(displayName: string) {
  const divider = displayName.indexOf(" · ");
  return divider > 0 && divider + 3 < displayName.length
    ? { name: displayName.slice(0, divider), byline: displayName.slice(divider + 3) }
    : { name: displayName, byline: null };
}

export function contactLifecycle(bot: BotContact) {
  return bot.lifecycleState ?? bot.lifecycle;
}

export interface RoomContact extends ContactActivity {
  readonly id: string;
  readonly displayName: string;
  readonly members: readonly ContactIdentity[];
  readonly coordinatorId: string | null;
  readonly projectId?: string | null;
  readonly projectName?: string;
  readonly conversationId?: string | null;
}

export interface ContactsRailProps {
  readonly navigation?:
    | {
        readonly sections: readonly NavigationSection[];
        readonly onToggle: (id: NavigationSection["id"]) => void;
      }
    | undefined;
  readonly bots: readonly BotContact[];
  readonly rooms: readonly RoomContact[];
  readonly mainBotId: string | null;
  readonly selected?: { kind: "bot" | "room"; id: string };
  readonly collapsed?: boolean;
  readonly searchQuery?: string;
  readonly onSearchQueryChange?: (query: string) => void;
  readonly searchFocusRequest?: number;
  readonly onRevealSearch?: () => void;
  readonly onSelectBot: (id: string) => void;
  readonly onBotPointerDown?: (id: string, event: PointerEvent<HTMLButtonElement>) => void;
  readonly onRoomPointerDown?: ContactsRailProps["onBotPointerDown"];
  readonly onSelectRoom: (id: string) => void;
  readonly onCreateBot?: () => void;
  readonly onCreateRoom?: () => void;
  readonly onRenameBot?: (id: string) => void;
  readonly onOpenConfig?: (id: string) => void;
  readonly onOpenCompanion?: (id: string) => void;
  readonly onOpenPersona?: (id: string) => void;
  readonly onArchiveBot?: (id: string) => void;
  readonly onRestoreBot?: (id: string) => void;
  readonly onDeleteBot?: (id: string) => void;
  readonly onOpenRoomConfig?: (roomId: string) => void;
  readonly onOpenRoomCompanion?: (roomId: string) => void;
  readonly onJumpPresenceTarget?: (botId: string, target: BotPresenceJumpTarget) => void;
  readonly chatHits?: readonly {
    readonly id: string;
    readonly title: string;
    readonly snippet: string;
    readonly scope: "current" | "other";
  }[];
  readonly chatSearchStatus?: "idle" | "pending" | "ready" | "limited" | "error";
  readonly onSelectChatHit?: (id: string) => void;
  readonly footerSlot?: ReactNode;
}

function matchesContactNeedle(value: string | null | undefined, needle: string): boolean {
  return Boolean(value && value.toLowerCase().includes(needle));
}

export function filterContacts(
  bots: readonly BotContact[],
  rooms: readonly RoomContact[],
  query: string,
): { readonly bots: readonly BotContact[]; readonly rooms: readonly RoomContact[] } {
  const needle = query.trim().toLowerCase();
  if (!needle) return { bots, rooms };

  return {
    bots: bots.filter(
      (bot) =>
        matchesContactNeedle(bot.displayName, needle) ||
        matchesContactNeedle(bot.bio, needle) ||
        matchesContactNeedle(bot.latestMessagePreview, needle),
    ),
    rooms: rooms.filter(
      (room) =>
        matchesContactNeedle(room.displayName, needle) ||
        matchesContactNeedle(room.latestMessagePreview, needle) ||
        room.members.some((member) => matchesContactNeedle(member.displayName, needle)),
    ),
  };
}

export function contactAttention(contact: BotContact | RoomContact): ContactAttentionState {
  const lifecycle = "members" in contact ? undefined : contactLifecycle(contact);
  if (lifecycle === "unready" || lifecycle === "archived" || lifecycle === "deleting") {
    return lifecycle;
  }
  if (contact.blockingReason) return "needs_you";
  if (contact.failedReason) return "failed";
  if (contact.unreadCount !== null && contact.unreadCount > 0) return "unread";
  if (contact.running) return "running";
  return contact.resultPreview ? "result" : "idle";
}
