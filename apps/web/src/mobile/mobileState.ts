import { msg } from "gt-react";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";

import { m, type MessageResolver } from "../i18n/messages";
import type { InboxActivityEntry, InboxObservedKind } from "~/domains/work/inbox/inboxTypes";
import type { ProviderMarkId } from "~/ui/brand/ProviderMark";

export type MobileInboxViewMode = "cards" | "timeline";

export type MobileInboxCategory = "all" | "mail" | "project" | "feed" | "calendar" | "archive";

export function matchesMobileInboxCategory(
  category: MobileInboxCategory,
  kind: InboxObservedKind | null | undefined,
): boolean {
  if (category === "all" || category === "archive") return true;
  if (!kind) return false;
  if (category === "mail") return kind === "gmail" || kind === "imap";
  if (category === "project") {
    return kind === "pull-request" || kind === "issue" || kind === "environment";
  }
  if (category === "feed") return kind === "rss";
  if (category === "calendar") return kind === "calendar";
  return false;
}

export type MobileTab = "inbox" | "chat" | "bots";

export const MOBILE_INBOX_CATEGORIES: ReadonlyArray<{
  readonly id: MobileInboxCategory;
  readonly label: string;
}> = [
  { id: "all", label: msg("All") },
  { id: "mail", label: msg("Mail") },
  { id: "project", label: msg("Projects") },
  { id: "feed", label: msg("Subscriptions") },
  { id: "calendar", label: msg("Calendar") },
  { id: "archive", label: msg("Archive") },
];

export type MobileOverlay =
  | null
  | "island-expanded"
  | "model-picker"
  | "settings-model-picker"
  | "artifact-sheet"
  | "diff-stage"
  | "workspace-menu"
  | "settings-overview"
  | "settings-monitoring"
  | "settings-connection";

export interface MobileNavState {
  readonly tab: MobileTab;
  readonly inboxViewMode: MobileInboxViewMode;
  readonly inboxCategory: MobileInboxCategory;
  readonly overlay: MobileOverlay;
  readonly activeBotId: string | null;
  readonly activeRoomId: string | null;
  readonly expandedDeckIds: Readonly<Record<string, boolean>>;
  readonly selectedArtifactId: string | null;
}

export const INITIAL_MOBILE_NAV_STATE: MobileNavState = {
  tab: "inbox",
  inboxViewMode: "cards",
  inboxCategory: "all",
  overlay: null,
  activeBotId: null,
  activeRoomId: null,
  expandedDeckIds: {},
  selectedArtifactId: null,
};

export type MobileNavAction =
  | { readonly type: "clear-conversation-target" }
  | { readonly type: "select-tab"; readonly tab: MobileTab }
  | { readonly type: "select-inbox-view-mode"; readonly viewMode: MobileInboxViewMode }
  | { readonly type: "select-inbox-category"; readonly category: MobileInboxCategory }
  | { readonly type: "step-inbox-category"; readonly delta: -1 | 1 }
  | { readonly type: "open-overlay"; readonly overlay: Exclude<MobileOverlay, null> }
  | { readonly type: "close-overlay" }
  | { readonly type: "open-bot-chat"; readonly botId: string }
  | { readonly type: "open-room-chat"; readonly roomId: string }
  | { readonly type: "toggle-deck"; readonly deckId: string }
  | { readonly type: "select-artifact"; readonly artifactId: string };

export function getInboxCategoryIndex(category: MobileInboxCategory): number {
  const idx = MOBILE_INBOX_CATEGORIES.findIndex((entry) => entry.id === category);
  return idx >= 0 ? idx : 0;
}

export function getInboxCategoryLabel(
  category: MobileInboxCategory,
  resolve: MessageResolver = m,
): string {
  return resolve(MOBILE_INBOX_CATEGORIES[getInboxCategoryIndex(category)]?.label ?? msg("Cards"));
}

export function mobileNavReducer(state: MobileNavState, action: MobileNavAction): MobileNavState {
  switch (action.type) {
    case "clear-conversation-target":
      return { ...state, activeBotId: null, activeRoomId: null, selectedArtifactId: null };
    case "select-tab":
      return {
        ...state,
        tab: action.tab,
        overlay: null,
      };
    case "select-inbox-view-mode":
      return {
        ...state,
        tab: "inbox",
        inboxViewMode: action.viewMode,
      };
    case "select-inbox-category":
      return {
        ...state,
        tab: "inbox",
        inboxCategory: action.category,
        overlay: null,
      };
    case "step-inbox-category": {
      const current = getInboxCategoryIndex(state.inboxCategory);
      const nextIndex = Math.max(
        0,
        Math.min(MOBILE_INBOX_CATEGORIES.length - 1, current + action.delta),
      );
      const nextCategory = MOBILE_INBOX_CATEGORIES[nextIndex]?.id ?? state.inboxCategory;
      return {
        ...state,
        tab: "inbox",
        inboxCategory: nextCategory,
      };
    }
    case "open-overlay":
      return {
        ...state,
        overlay: action.overlay,
      };
    case "close-overlay":
      if (
        state.overlay === "settings-monitoring" ||
        state.overlay === "settings-connection" ||
        state.overlay === "settings-model-picker"
      ) {
        return { ...state, overlay: "settings-overview" };
      }
      if (state.overlay === "settings-overview") {
        return { ...state, overlay: "workspace-menu" };
      }
      if (state.overlay === "diff-stage") {
        return { ...state, tab: "chat", overlay: null };
      }
      return { ...state, overlay: null };
    case "open-bot-chat":
      return {
        ...state,
        tab: "chat",
        activeBotId: action.botId,
        activeRoomId: null,
        selectedArtifactId: null,
        overlay: null,
      };
    case "open-room-chat":
      return {
        ...state,
        tab: "chat",
        activeRoomId: action.roomId,
        selectedArtifactId: null,
        overlay: null,
      };
    case "toggle-deck": {
      const nextExpanded = !state.expandedDeckIds[action.deckId];
      return {
        ...state,
        expandedDeckIds: {
          ...state.expandedDeckIds,
          [action.deckId]: nextExpanded,
        },
      };
    }
    case "select-artifact":
      return {
        ...state,
        selectedArtifactId: action.artifactId,
      };
  }
}

export interface MobileBotSummary {
  readonly id: string;
  readonly name: string;
  readonly avatar: string | null;
  readonly statusLabel: string;
  readonly statusTone: "accent" | "muted";
  readonly summary: string;
  readonly modelLabel: string;
  readonly timestampLabel: string;
  readonly projectName: string | null;
  readonly pendingCount: number;
  readonly isRunning: boolean;
}

export interface MobileRoomSummary {
  readonly id: string;
  readonly conversationId?: string | undefined;
  readonly name: string;
  readonly memberNames: readonly string[];
  readonly memberAvatars: ReadonlyArray<{
    readonly id?: string | undefined;
    readonly name: string;
    readonly avatar: string | null;
  }>;
  readonly subtitle: string;
  readonly projectName?: string | null | undefined;
  readonly pendingCount?: number | undefined;
  readonly isRunning?: boolean | undefined;
}

export interface MobileAutomationGrantOption {
  readonly grantId: string;
  readonly revision: number;
}

export interface MobilePendingCard {
  readonly id: string;
  readonly botId: string | null;
  readonly roomId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly botName: string;
  readonly botAvatar: string | null;
  readonly sourceLabel: string;
  readonly timestampLabel: string;
  readonly title: string;
  readonly body: string;
  readonly pathSummary: string | null;
  readonly canApprove: boolean;
  readonly grantKind?: "read" | "work" | "host";
  readonly allowOnce?: boolean;
  readonly canDeny?: boolean;
  readonly automationGrants?: readonly MobileAutomationGrantOption[];
  readonly canDismiss: boolean;
  readonly primaryActionLabel: string;
  readonly hasDiff: boolean;
}

export interface MobileRunningTask {
  readonly id: string;
  readonly botId: string | null;
  readonly botName: string;
  readonly botAvatar: string | null;
  readonly statusLabel: string;
  readonly elapsedLabel: string;
  readonly title: string;
}

export interface MobileNotificationDeckItem {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly time: string;
}

export interface MobileNotificationDeckGroup {
  readonly id: string;
  readonly sourceLabel: string;
  readonly kind: InboxObservedKind;
  readonly items: readonly MobileNotificationDeckItem[];
}

export interface MobileChatTimelineItem {
  readonly id: string;
  readonly kind: "assistant" | "user" | "approval" | "system";
  readonly text?: string;
  readonly attachments?: readonly import("@exodus/contracts/content").ChatAttachment[] | undefined;
  readonly liveText?: {
    readonly environmentId: import("@exodus/contracts/protocol/identity").EnvironmentId;
    readonly threadId: import("@exodus/contracts/protocol/identity").ThreadId;
    readonly itemId: string;
  };
  readonly authorName?: string | undefined;
  readonly authorAvatar?: string | null | undefined;
  readonly publicationStatus?: "publishing" | "committed" | "interrupted" | "deleted" | undefined;
  readonly approval?: {
    readonly id: string;
    readonly title: string;
    readonly badge: string;
    readonly command: string;
    readonly canApprove: boolean;
    readonly grantKind?: "read" | "work" | "host";
    readonly allowOnce?: boolean;
    readonly canDeny?: boolean;
    readonly automationGrants?: readonly MobileAutomationGrantOption[];
  };
}

export type MobileActiveConversation =
  | {
      readonly kind: "main";
      readonly conversationId: string | null;
      readonly botId: string | null;
      readonly title: string;
      readonly avatar: string | null;
      readonly projectName: string | null;
      readonly pendingCount: number;
      readonly isRunning: boolean;
    }
  | {
      readonly kind: "room";
      readonly conversationId: string;
      readonly roomId: string;
      readonly title: string;
      readonly coordinatorName: string | null;
      readonly memberAvatars: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly avatar: string | null;
      }>;
      readonly projectName: string | null;
      readonly pendingCount: number;
      readonly isRunning: boolean;
    };

export type MobileComposerSendPhase =
  | "idle"
  | "sending"
  | "accepted_running"
  | "accepted_queued"
  | "error"
  | "unknown";

export interface MobileComposerState {
  readonly conversationId: string | null;
  readonly draftText: string;
  readonly sendPhase: MobileComposerSendPhase;
  readonly sendErrorReason?: string | null | undefined;
  readonly canSend: boolean;
  readonly canRetryUnknown: boolean;
  readonly roomCoordinatorHint?: string | null | undefined;
}

export type MobileModelCatalogStatus =
  | "no_target"
  | "checking"
  | "offline"
  | "unavailable"
  | "ready";

export interface MobileModelOption {
  readonly id: string;
  readonly providerId: string;
  readonly providerMark: ProviderMarkId;
  readonly name: string;
  readonly tag: string;
  readonly description: string;
  readonly isCurrent: boolean;
  readonly effortOptions?: readonly { readonly id: string; readonly label: string }[] | undefined;
}

export interface MobileArtifactItem {
  readonly id: string;
  readonly sourceRef?: import("@exodus/contracts/source").SourceRevisionRef | undefined;
  readonly sourceTurnItemId?: string | undefined;
  readonly previewMode?: import("@exodus/contracts/content").RichArtifactPreviewMode | undefined;
  readonly recordedDiff?: readonly MobileDiffFile[] | undefined;
  readonly content?: string | undefined;
  readonly title: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly bullets: readonly string[];
}

export interface MobileDiffFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly lines: ReadonlyArray<{
    readonly ln: number;
    readonly kind: "ctx" | "add" | "del";
    readonly text: string;
  }>;
}

export interface MobileMonitoringSource {
  readonly id: string;
  readonly kind: "github" | "mail" | "calendar" | "rss" | "workspace";
  readonly title: string;
  readonly subtitle: string;
  readonly enabled: boolean;
  readonly version: number | null;
  readonly scopeLabel?: string;
}

export type MobileHostConnectionState = "unpaired" | "connecting" | "connected" | "offline";

export function deriveMobileHostConnectionState(input: {
  readonly environmentId: string | null;
  readonly phase: string | null | undefined;
  readonly savedEnvironmentCount: number;
  readonly hasPrimaryEnvironment: boolean;
}): MobileHostConnectionState {
  if (
    !input.hasPrimaryEnvironment &&
    input.savedEnvironmentCount === 0 &&
    input.environmentId === null
  ) {
    return "unpaired";
  }
  if (input.phase === "connected") return "connected";
  if (input.phase === "connecting" || input.phase === "reconnecting") return "connecting";
  return "offline";
}

export interface MobileArtifactHistoryView {
  readonly phase: "loading" | "loading_more" | "ready" | "error";
  readonly hasMore: boolean;
  readonly canRetry: boolean;
  readonly loadMore: () => void;
  readonly retry: () => void;
}

export interface MobileWorkspaceViewData {
  readonly workspaceName: string;
  readonly userDisplayName: string;
  readonly userInitials: string;
  readonly userAvatar?: string | undefined;
  readonly hostConnectionState?: MobileHostConnectionState | undefined;
  readonly hostStatusLabel: string;
  readonly activeProjectName: string | null;
  readonly projectCount: number;
  readonly appVersion: string;
  readonly themeLabel: string;
  readonly defaultModelLabel: string;
  readonly modelCatalogStatus?: MobileModelCatalogStatus | undefined;
  readonly reasoningEffort: string | null;
  readonly automationRuleCount: number;
  readonly activeMonitoringCount: number;
  readonly monitoringStatus?: "idle" | "loading" | "syncing" | "ready" | "error" | undefined;
  readonly activeConversation?: MobileActiveConversation | null | undefined;
  readonly environmentId?:
    | import("@exodus/contracts/protocol/identity").EnvironmentId
    | null
    | undefined;
  readonly environments?: readonly {
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connected: boolean;
  }[];
  readonly history?:
    | {
        readonly hasOlder: boolean;
        readonly loading: boolean;
        readonly failed: boolean;
        readonly loadOlder: () => void;
        readonly retry: () => void;
      }
    | undefined;
  readonly composer?: MobileComposerState | undefined;
  readonly botDirectoryStatus?: "idle" | "loading" | "syncing" | "ready" | "error" | undefined;
  readonly bots: readonly MobileBotSummary[];
  readonly rooms: readonly MobileRoomSummary[];
  readonly pendingCards: readonly MobilePendingCard[];
  readonly runningTasks: readonly MobileRunningTask[];
  readonly activityEntries: readonly InboxActivityEntry[];
  readonly timelineItems: readonly MobileChatTimelineItem[];
  readonly readContext?:
    | {
        readonly environmentId: EnvironmentId;
        readonly conversationId: import("@exodus/contracts/protocol/identity").ConversationId;
        readonly target: import("~/domains/conversation/timeline/ConversationTimelineView").ViewportReadTarget;
        readonly isViewingHistory: boolean;
        readonly isReadBlocked: () => boolean;
        readonly returnToLatest: () => void;
      }
    | undefined;
  readonly acceptedHandoffs?:
    | {
        readonly accepted: readonly import("@exodus/client-runtime/conversation/composer").AcceptedComposerHandoff[];
        readonly missing: readonly import("@exodus/client-runtime/conversation/composer").AcceptedComposerHandoff[];
      }
    | undefined;
  readonly mainFeedback?:
    | {
        readonly state: string;
        readonly statusText: string;
        readonly replying?: boolean | undefined;
        readonly activity: import("~/ui/motion/PortraitStage").PortraitActivity;
        readonly reactionSource?:
          | import("~/domains/relations/avatar/neighborPresence").MainPortraitReactionSource
          | null
          | undefined;
      }
    | undefined;
  readonly timelineRows?:
    | readonly import("~/domains/conversation/timeline/ConversationTimelineView").TimelineDisplayRow[]
    | undefined;
  readonly renderRichContentSlot?:
    | ((
        row: import("@exodus/contracts/conversation").TimelineWindowItem,
      ) => import("react").ReactNode)
    | undefined;
  readonly onOpenTimelineAnchor?:
    | ((
        target: import("~/domains/conversation/timeline/ConversationTimelineView").TimelineAnchorTarget,
      ) => void)
    | undefined;
  readonly requestArrival?:
    | import("~/domains/conversation/timeline/ConversationTimelineView").TimelineRequestArrivalSnapshot
    | null
    | undefined;
  readonly runtimeRequestStatusById?:
    | ReadonlyMap<
        import("@exodus/contracts/protocol/identity").RuntimeRequestId,
        import("@exodus/contracts/execution").ExecutionRuntimeRequest["status"]
      >
    | undefined;

  readonly renderRoomContent?:
    | ((message: import("@exodus/contracts/conversation").RoomMessage) => import("react").ReactNode)
    | undefined;
  readonly timelineEnvironmentId?: EnvironmentId | null | undefined;
  readonly resolveRoomBotName?:
    | ((botId: import("@exodus/contracts/protocol/identity").BotId) => string | undefined)
    | undefined;
  readonly models: readonly MobileModelOption[];
  readonly artifacts: readonly MobileArtifactItem[];
  readonly artifactHistory?: MobileArtifactHistoryView | undefined;
  readonly diffFiles: readonly MobileDiffFile[];
  readonly monitoringSources: readonly MobileMonitoringSource[];
  readonly workspaceWatchers: readonly MobileMonitoringSource[];
}

export function groupActivityDecks(
  entries: readonly InboxActivityEntry[],
  category: MobileInboxCategory,
): readonly MobileNotificationDeckGroup[] {
  const filtered = entries.filter((entry) => {
    if (category === "all" || category === "archive") return true;
    const kind = entry.observedSource?.kind ?? "environment";
    return matchesMobileInboxCategory(category, kind);
  });

  const groups = new Map<
    string,
    {
      readonly id: string;
      readonly sourceLabel: string;
      readonly kind: InboxObservedKind;
      readonly items: MobileNotificationDeckItem[];
    }
  >();

  for (const entry of filtered) {
    const kind = entry.observedSource?.kind ?? "environment";
    const scope = entry.observedSource?.scope ?? entry.sourceLabel;
    const key = `${kind}:${scope}`;
    const existing = groups.get(key);
    const [headline, ...rest] = entry.summary.split("\n");
    const item: MobileNotificationDeckItem = {
      id: entry.id,
      title: headline?.trim() || entry.summary,
      body: rest.join(" ").trim() || entry.sourceLabel,
      time: entry.timestampLabel,
    };
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(key, {
        id: key,
        sourceLabel: entry.observedSource?.label ?? entry.sourceLabel,
        kind,
        items: [item],
      });
    }
  }

  return [...groups.values()];
}

/**
 * Android hardware back: close the open overlay first (settings sub-pages step back
 * through close-overlay), then leave a non-inbox tab for the inbox. null means the
 * app is at its root and the shell may minimize it.
 */
export function resolveMobileBackAction(state: MobileNavState): MobileNavAction | null {
  if (state.overlay !== null) {
    return { type: "close-overlay" };
  }
  if (state.tab !== "inbox") {
    return { type: "select-tab", tab: "inbox" };
  }
  return null;
}

/**
 * Environment the R10 shell shows. Hosts with a primary environment keep it. The packaged
 * Android shell has no primary (hosted-static). Keep its chosen host through connection
 * changes; only the first selection uses stable saved-host ordering.
 */
export function selectMobileEnvironmentId<Id extends string>(input: {
  readonly primaryEnvironmentId: Id | null;
  readonly selectedEnvironmentId?: Id | null;
  readonly savedEnvironments: ReadonlyArray<{
    readonly environmentId: Id;
    readonly connected: boolean;
  }>;
}): Id | null {
  if (input.primaryEnvironmentId !== null) return input.primaryEnvironmentId;
  if (input.selectedEnvironmentId != null) return input.selectedEnvironmentId;
  const sorted = [...input.savedEnvironments].sort((a, b) =>
    a.environmentId < b.environmentId ? -1 : a.environmentId > b.environmentId ? 1 : 0,
  );
  return sorted[0]?.environmentId ?? null;
}
