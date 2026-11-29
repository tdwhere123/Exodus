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

type BotLifecycle = "ready" | "unready" | "archived";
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
}

export interface BotContact extends ContactBotItem {
  /** The specimen directory supplies its lifecycle projection under this name. */
  readonly lifecycle?: BotLifecycle;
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
}

export interface ContactsRailProps {
  readonly bots: readonly BotContact[];
  readonly rooms: readonly RoomContact[];
  readonly mainBotId: string | null;
  readonly selected?: { kind: "bot" | "room"; id: string };
  readonly collapsed?: boolean;
  readonly searchQuery?: string;
  readonly onSearchQueryChange?: (query: string) => void;
  readonly onSelectBot: (id: string) => void;
  readonly onSelectRoom: (id: string) => void;
  readonly onCreateBot?: () => void;
  readonly onCreateRoom?: () => void;
  readonly onOpenConfig?: (id: string) => void;
  /** @deprecated Companion access is owned by the top-right toggle and conversation header. */
  readonly onOpenCompanion?: (id: string) => void;
  readonly onOpenRoomConfig?: (roomId: string) => void;
  /** @deprecated Companion access is owned by the top-right toggle and conversation header. */
  readonly onOpenRoomCompanion?: (roomId: string) => void;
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
  if (lifecycle === "unready" || lifecycle === "archived") return lifecycle;
  if (contact.blockingReason) return "needs_you";
  if (contact.failedReason) return "failed";
  if (contact.unreadCount !== null && contact.unreadCount > 0) return "unread";
  if (contact.running) return "running";
  return contact.resultPreview ? "result" : "idle";
}
