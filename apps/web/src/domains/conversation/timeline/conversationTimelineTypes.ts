import type {
  ChapterAnchorProjection,
  ConversationReadState,
  ForkAnchorL1,
  MainBindingView,
  RoomMessage,
  TimelineRulerResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { ExecutionRuntimeRequest } from "@exodus/contracts/execution";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import type {
  BotId,
  ConversationId,
  EnvironmentId,
  RoomId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import type { ReactNode, Ref } from "react";

import type { ReadHistoryPreview } from "../history/historyCitation";
import type { TimelineLiveItems } from "./live/timelineLiveItems";
import type { TimelineWorkerDelegationGroup } from "./TimelineRow";
import type {
  TimelineApprovalResponseInput,
  TimelineRuntimeRequestRespondHandler,
  TimelineUserInputResponseInput,
} from "./TimelineRuntimeRequestCard";
import type { TimelineQueries, TimelineSearchTransport } from "./timelineQueries";
import type { TimelineAnchorTarget, TimelineDiffTarget, TimelineFileTarget } from "./timelineState";
import type {
  OpenTimelineHistory,
  TimelineAnchorControls,
} from "./viewport/TimelineNavigationHost";

export type TimelineNativeThreadState =
  | { readonly kind: "unbound" }
  | { readonly kind: "loading" }
  | { readonly kind: "absent" }
  | { readonly kind: "error"; readonly message?: string | undefined }
  | { readonly kind: "ready" };

export type TimelineSource =
  | { readonly kind: "loading" | "unbound" }
  | { readonly kind: "error"; readonly onRetry?: (() => void) | undefined }
  | {
      readonly kind: "room";
      readonly roomId?: RoomId | undefined;
      readonly messages: readonly RoomMessage[];
      readonly resolveBotName?: ((botId: BotId) => string | undefined) | undefined;
      readonly renderContent?: ((message: RoomMessage) => ReactNode) | undefined;
      readonly hasOlder?: boolean | undefined;
      readonly hasNewer?: boolean | undefined;
      readonly isAnchored?: boolean | undefined;
      readonly pendingPage?: "older" | "newer" | "latest" | "jump" | null | undefined;
      readonly failedPage?: boolean | undefined;
      readonly onLoadOlder?: (() => void) | undefined;
      readonly onLoadNewer?: (() => void) | undefined;
      readonly onJumpToRoomSeq?: ((seq: number) => void) | undefined;
      readonly onReturnToLatest?: (() => void) | undefined;
      readonly onRetryHistory?: (() => void) | undefined;
      readonly searchTransport?: TimelineSearchTransport | undefined;
    }
  | {
      readonly kind: "native";
      readonly isMainConversation?: boolean;
      readonly writableMain?: Pick<MainBindingView, "botId" | "bindingId" | "version"> | undefined;
      readonly queries: TimelineQueries;
      readonly chapterAnchors?: readonly ChapterAnchorProjection[];
      readonly liveItems?: TimelineLiveItems;
      readonly runtimeRequestStatusById?:
        | ReadonlyMap<RuntimeRequestId, ExecutionRuntimeRequest["status"]>
        | undefined;
      readonly requestArrival?:
        | import("./requests/useTimelineRequestArrival").TimelineRequestArrivalSnapshot
        | null
        | undefined;
      readonly hasActiveBinding?: boolean | undefined;
      /** A real live run can produce artifacts even before assistant prose starts. */
      readonly activeWork?: boolean | undefined;
      readonly thinking?: boolean | undefined;
      readonly activeThreadState?: TimelineNativeThreadState | undefined;
      readonly onRetryActiveThread?: (() => void) | undefined;
      readonly projectName?: (projectId: TimelineWindowItem["projectId"]) => string | undefined;
    };

export interface TimelineSlotControls extends TimelineAnchorControls {
  readonly canOpenAnchor: boolean;
  readonly returnToLatest: () => void;
  readonly isViewingHistory: boolean;
  readonly railPage?: { readonly hasOlder: boolean; readonly hasNewer: boolean };
  readonly visibleDisplayOrderRange: { readonly start: number; readonly end: number } | null;
  readonly roomId?: RoomId | undefined;
  readonly resolveRoomBotName?: ((botId: BotId) => string | undefined) | undefined;
  readonly ruler: TimelineRulerResponse | null;
  readonly searchTransport: TimelineSearchTransport | null;
  readonly notifyUserSent: () => void;
}

export type TimelineSlotRenderer = (controls: TimelineSlotControls) => ReactNode;

export interface TimelineSlotProps {
  readonly renderHeader?: TimelineSlotRenderer | undefined;
  readonly renderComposer?: TimelineSlotRenderer | undefined;
  readonly renderBranchRail?: TimelineSlotRenderer | undefined;
  readonly renderContainer?:
    | ((slots: {
        readonly timeline: ReactNode;
        readonly controls: TimelineSlotControls;
      }) => ReactNode)
    | undefined;
  readonly emptyState?: ReactNode;
  readonly tailContent?: ReactNode;
  readonly bodyRef?: Ref<HTMLDivElement> | undefined;
  readonly renderRichContentSlot?: ((item: TimelineWindowItem) => ReactNode) | undefined;
  readonly renderWorkerDelegationSlot?:
    | ((group: TimelineWorkerDelegationGroup) => ReactNode)
    | undefined;
  readonly onOpenForkLayer?:
    | ((forkConversationId: ConversationId, anchor: ForkAnchorL1) => void)
    | undefined;
  readonly onRespondRuntimeRequest?: TimelineRuntimeRequestRespondHandler | undefined;
  readonly onRetryRun?:
    | ((item: TimelineWindowItem) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondApproval?:
    | ((input: TimelineApprovalResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondUserInput?:
    | ((input: TimelineUserInputResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly selectedCommittedTurn?: TimelineWindowItem | null;
  readonly onJumpToDiff?: ((target: TimelineDiffTarget) => void) | undefined;
  readonly onOpenFile?: ((target: TimelineFileTarget) => void) | undefined;
  readonly onOpenAnchor?: ((target: TimelineAnchorTarget) => void) | undefined;
  readonly onOpenHistoryLink?: OpenTimelineHistory | undefined;
}

export interface ConversationTimelineContentProps extends TimelineSlotProps {
  readonly enableMatters?: boolean;
  readonly readHistoryPreview?: ReadHistoryPreview | undefined;
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId | null;
  readonly visible: boolean;
  readonly source: TimelineSource;
  readonly readState: ConversationReadState | null;
  readonly dispatch: (envelope: CommandEnvelope) => Promise<CommandReceipt>;
  readonly requestId: () => string;
  /**
   * Null while the environment session's grants are still unknown.
   * Omitted keeps one stable key so a caller that does not track grants still loads.
   */
  readonly retentionKey?: string | null;
  /** Invalidated-history generation. A change refreshes without blanking the window. */
  readonly historyEpoch?: string;
}
