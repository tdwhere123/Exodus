import type { ToastNotice } from "~/ui/layout/toast";
import type { SecretRequestItem } from "@exodus/client-runtime/access";
import type { LinkRequestItem } from "@exodus/client-runtime/host/connection";
import type {
  ToolActivityIcon,
  OrchestrationV2ProjectedTurnItem,
} from "@exodus/contracts/execution";
import type { ScopedThreadRef, ServerProviderSkill } from "@exodus/contracts/host";
import type { TimestampFormat } from "@exodus/contracts/host/settings";
import type {
  EnvironmentId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { WorktreeSetupSnapshot } from "@exodus/contracts/workspace";
import type { CodexArtifactTemplate } from "@exodus/shared/codexArtifactTemplates";
import { T, useMessages, Var } from "gt-react";
import { createContext, type ReactNode } from "react";

import type { WorkLogEntry } from "~/session-logic";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "~/timestampFormat";
import { cn } from "~/ui/cn";
import {
  Brain,
  ChatCircle,
  Check,
  Code,
  DeviceMobile,
  Eye,
  GitPullRequest,
  Globe,
  Hammer,
  Lightning,
  ListChecks,
  MagnifyingGlass,
  PencilSimple,
  Robot,
  TerminalWindow,
  WarningCircle,
  Wrench,
  X,
} from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import type {
  ConversationImagePreview,
  ConversationMediaItem,
} from "../markdown/pipeline/markdownImageGallery";
import type { WorkGroupScrollAnchor } from "../rail-core/timelineScrollGeometry";

export const MESSAGE_HEADING_LEVEL = 3;
export const failedToolIconClassName = "text-(color:--ex-error)/70";

export function toolIconAcceptsTint(toolIcon: ToolActivityIcon | undefined): boolean {
  return toolIcon === undefined;
}

export type WorkEntryIconName =
  | "bot"
  | "brain"
  | "browser"
  | "check"
  | "list-todo"
  | "circle-alert"
  | "computer"
  | "code"
  | "device"
  | "eye"
  | "globe"
  | "hammer"
  | "message-circle"
  | "search"
  | "square-pen"
  | "terminal"
  | "pull-request"
  | "t3-code"
  | "wrench"
  | "x"
  | "zap";

export interface WorkGroupViewState {
  scrollPositions: Map<string, WorkGroupScrollAnchor>;
  expandedEntries: Set<string>;
}

/** One image the group's agent viewed; `item` is null until its URL resolves. */
export interface WorkGroupViewedImage {
  readonly path: string;
  readonly item: ConversationMediaItem | null;
}

export interface ConversationWorkGroupRow {
  readonly kind: "work";
  readonly id: string;
  readonly createdAt: string;
  readonly groupedEntries: ReadonlyArray<WorkLogEntry>;
  readonly isExpandedToolGroup: boolean;
}

export interface ConversationWorkingRow {
  readonly kind: "working";
  readonly id: string;
  readonly createdAt: string | null;
  readonly compacting?: boolean | undefined;
}

export interface ConversationThinkingRow {
  readonly kind: "thinking";
  readonly id: string;
  readonly createdAt: string | null;
  readonly label?: string | undefined;
  readonly groupId?: string | undefined;
  readonly expanded?: boolean | undefined;
  readonly continuesWorkLog?: boolean | undefined;
}

export interface ConversationWorkLiveRow {
  readonly kind: "work-live";
  readonly id: string;
  readonly createdAt: string;
  readonly groupId: string;
  readonly entry: WorkLogEntry;
  readonly thought?: WorkLogEntry | undefined;
  readonly expanded: boolean;
  readonly active: boolean;
}

export interface ConversationWorkToggleRow {
  readonly kind: "work-toggle";
  readonly id: string;
  readonly createdAt: string;
  readonly groupId: string;
  readonly runId?: RunId | null | undefined;
  readonly summary: string;
  readonly summaryKind:
    | "pull-request"
    | "link-pr"
    | "unlink-pr"
    | "list-prs"
    | "watch-pr"
    | "unwatch-pr"
    | "read"
    | "edit"
    | "command"
    | "thread-create"
    | "browser"
    | "device"
    | "search"
    | "code-search"
    | "other"
    | "dynamic-tool"
    | "reasoning"
    | "agent-tool"
    | "tone-tool"
    | "update"
    | "mixed";
  readonly toolSurface?: WorkEntryIconName | undefined;
  readonly toolIcon?: ToolActivityIcon | undefined;
  readonly hasFailure: boolean;
  readonly expanded: boolean;
  readonly continuesWorkLog?: boolean | undefined;
}

export interface ConversationViewedImagesRow {
  readonly kind: "viewed-images";
  readonly id: string;
  readonly createdAt: string;
  readonly paths: ReadonlyArray<string>;
}

export interface WorkRowsActivityState {
  readonly isWorking: boolean;
  readonly isCompacting: boolean;
  readonly isPreparingWorktree: boolean;
  readonly providerStartingLabel: string | null;
  readonly latestRunId: RunId | null;
  readonly backgroundWorktreeSetup: WorktreeSetupSnapshot | null;
  readonly liveAnswerPreview: string | null;
}

export interface WorkRowsHostValue {
  readonly timestampFormat: TimestampFormat;
  readonly routeThreadKey: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly markdownCwd: string | undefined;
  readonly resolvedTheme: "light" | "dark";
  readonly workspaceRoot: string | undefined;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly activeThreadEnvironmentId: EnvironmentId;
  readonly onUseArtifactTemplate?: ((template: CodexArtifactTemplate) => void) | undefined;
  readonly onImageExpand: (preview: ConversationImagePreview) => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onToggleWorkGroup: (groupId: string, anchorKey: string) => void;
  readonly onToggleWorkEntry: (anchorKey: string, collapsed: boolean, entryId?: string) => void;
  readonly onWorkEntryContentReady?: ((anchorKey: string, entryId: string) => void) | undefined;
  readonly retryableWorkspacePreparationRunIds: ReadonlySet<RunId>;
  readonly onRetryWorkspacePreparation: ((runId: RunId) => void) | null;
  readonly onOpenWorktreeSetupTerminal: ((terminalId: string) => void) | null;
  readonly workGroupViewState: WorkGroupViewState;
  readonly pendingApprovalCount?: number | undefined;
  readonly hasPendingApproval?: ((requestId: RuntimeRequestId) => boolean) | undefined;
  readonly renderPendingApproval?: ((requestId: RuntimeRequestId) => ReactNode) | undefined;
  readonly renderToolActivityIcon?:
    | ((props: {
        readonly icon: ToolActivityIcon | undefined;
        readonly fallbackName: WorkEntryIconName;
        readonly className: string;
        readonly muted: boolean;
      }) => ReactNode)
    | undefined;
  readonly renderThreadReadLabel?:
    | ((props: {
        readonly entry: WorkLogEntry;
        readonly displayLabel: string;
        readonly environmentId: EnvironmentId;
        readonly linked: boolean;
        readonly fallback: ReactNode;
      }) => ReactNode)
    | undefined;
  readonly renderSubagentNotification?:
    | ((props: { readonly workEntry: WorkLogEntry; readonly fallback: ReactNode }) => ReactNode)
    | undefined;
  readonly renderWorkEntryDetail?:
    | ((props: {
        readonly mode: "inspector" | "fetched-output";
        readonly workEntry: WorkLogEntry;
        readonly environmentId: EnvironmentId;
        readonly cwd: string | undefined;
        readonly workspaceRoot: string | undefined;
        readonly onInitialOutputReady: () => void;
        readonly onImageExpand: (preview: ConversationImagePreview) => void;
      }) => ReactNode)
    | undefined;
  readonly renderQuestionAttachments?:
    | ((props: {
        readonly environmentId: EnvironmentId;
        readonly attachments: ReadonlyArray<{
          readonly id: string;
          readonly name: string;
          readonly type: string;
        }>;
      }) => ReactNode)
    | undefined;
  readonly renderWorktreeSetupCard?:
    | ((props: {
        readonly snapshot: WorktreeSetupSnapshot;
        readonly onOpenTerminal: (() => void) | null;
      }) => ReactNode)
    | undefined;
  readonly renderViewedImagesScope?:
    | ((props: {
        readonly groupedEntries: ReadonlyArray<WorkLogEntry>;
        readonly children: (viewedImages: ReadonlyArray<WorkGroupViewedImage>) => ReactNode;
      }) => ReactNode)
    | undefined;
  readonly renderConnectedPlanCard?:
    | ((props: {
        readonly planMarkdown: string;
        readonly environmentId: EnvironmentId;
        readonly threadRef?: ScopedThreadRef | undefined;
        readonly cwd: string | undefined;
        readonly workspaceRoot: string | undefined;
        readonly findActive?: boolean | undefined;
        readonly onNotify?: ((notice: ToastNotice) => void) | undefined;
      }) => ReactNode)
    | undefined;
  readonly renderConnectedSecretRequestCard?:
    | ((props: {
        readonly environmentId: EnvironmentId;
        readonly item: SecretRequestItem;
        readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
      }) => ReactNode)
    | undefined;
  readonly renderConnectedLinkRequestCard?:
    | ((props: {
        readonly environmentId: EnvironmentId;
        readonly item: LinkRequestItem;
        readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
      }) => ReactNode)
    | undefined;
}

export const WorkRowsHostContext = createContext<WorkRowsHostValue | null>(null);
export const WorkRowsActivityContext = createContext<WorkRowsActivityState | null>(null);

export const WorkGroupViewContext = createContext<{
  state: WorkGroupViewState;
  viewedImages: ReadonlyArray<WorkGroupViewedImage>;
  onToggleEntry: (collapsed: boolean, entryId: string) => void;
  onContentReady?: ((entryId: string) => void) | undefined;
} | null>(null);

export const DEFAULT_WORK_ROWS_ACTIVITY: WorkRowsActivityState = {
  isWorking: false,
  isCompacting: false,
  isPreparingWorktree: false,
  providerStartingLabel: null,
  latestRunId: null,
  backgroundWorktreeSetup: null,
  liveAnswerPreview: null,
};

function BrowserAppGlyph({ className }: { readonly className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M8.5 19H7.2C4.4 19 3 17.5 3 14.6V7.4C3 4.5 4.5 3 7.4 3h8.2C18.5 3 20 4.5 20 7.4v2.4" />
      <circle cx="7.4" cy="7.2" r="0.75" fill="currentColor" stroke="none" />
      <path d="M11.2 7.2h4.3" />
      <path d="m12.4 11.4 7.5 2.6-3.4 1.6-1.5 3.6z" fill="currentColor" stroke="none" />
    </svg>
  );
}

function DefaultWorkEntryIcon({
  name,
  className,
}: {
  readonly name: WorkEntryIconName;
  readonly className: string;
}) {
  switch (name) {
    case "pull-request":
      return <GitPullRequest className={className} aria-hidden />;
    case "bot":
      return <Robot className={className} aria-hidden />;
    case "brain":
      return <Brain className={className} aria-hidden />;
    case "browser":
    case "computer":
      return <BrowserAppGlyph className={className} />;
    case "code":
      return <Code className={className} aria-hidden />;
    case "device":
      return <DeviceMobile className={className} aria-hidden />;
    case "t3-code":
      return <Lightning className={className} aria-hidden />;
    case "check":
      return <Check className={className} aria-hidden />;
    case "list-todo":
      return <ListChecks className={className} aria-hidden />;
    case "circle-alert":
      return <WarningCircle className={className} aria-hidden />;
    case "eye":
      return <Eye className={className} aria-hidden />;
    case "globe":
      return <Globe className={className} aria-hidden />;
    case "hammer":
      return <Hammer className={className} aria-hidden />;
    case "search":
      return <MagnifyingGlass className={className} aria-hidden />;
    case "message-circle":
      return <ChatCircle className={className} aria-hidden />;
    case "square-pen":
      return <PencilSimple className={className} aria-hidden />;
    case "terminal":
      return <TerminalWindow className={className} aria-hidden />;
    case "wrench":
      return <Wrench className={className} aria-hidden />;
    case "x":
      return <X className={className} aria-hidden />;
    case "zap":
      return <Lightning className={className} aria-hidden />;
  }
}

export function renderWorkEntryGlyph({
  hostRender,
  icon,
  fallbackName,
  className,
  muted,
}: {
  readonly hostRender: WorkRowsHostValue["renderToolActivityIcon"];
  readonly icon: ToolActivityIcon | undefined;
  readonly fallbackName: WorkEntryIconName;
  readonly className: string;
  readonly muted: boolean;
}): ReactNode {
  return hostRender ? (
    hostRender({ icon, fallbackName, className, muted })
  ) : (
    <DefaultWorkEntryIcon name={fallbackName} className={className} />
  );
}

export function WorkRowTimestamp({
  createdAt,
  timestampFormat,
  className,
  alwaysVisible = false,
}: {
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
  readonly className?: string;
  readonly alwaysVisible?: boolean;
}) {
  const m = useMessages();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "pointer-events-none absolute me-1 shrink-0 whitespace-nowrap rounded-(--ex-radius-control) text-xs text-(color:--ex-text-muted) tabular-nums opacity-0 group-hover/timeline-row:pointer-events-auto group-hover/timeline-row:static group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:pointer-events-auto group-focus-within/timeline-row:static group-focus-within/timeline-row:opacity-100",
              alwaysVisible && "pointer-events-auto static opacity-100",
              className,
            )}
          />
        }
      >
        {formatDayAwareTimestamp(createdAt, timestampFormat, undefined, undefined, m)}
      </TooltipTrigger>
      <TooltipPopup>{formatChatTimestampTooltip(createdAt, timestampFormat, m)}</TooltipPopup>
    </Tooltip>
  );
}

export function ActivityShimmerOverlay({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden
      className="live-activity-focus pointer-events-none absolute inset-y-0 select-none"
    >
      <span className="live-activity-focus-counter block">
        <span className={cn("live-activity-focus-aligned block text-(color:--ex-text)", className)}>
          {children}
        </span>
      </span>
    </span>
  );
}

export function ThreadReadLabel({
  status,
  titleNode,
}: {
  readonly status: "inProgress" | "completed" | "failed" | "declined" | "stopped";
  readonly titleNode: ReactNode;
}) {
  return (
    <span className="flex min-w-0">
      {status === "completed" ? (
        <T>
          <span className="shrink-0">Read thread “</span>
          <Var>{titleNode}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : status === "failed" ? (
        <T>
          <span className="shrink-0">Failed to read thread “</span>
          <Var>{titleNode}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : status === "declined" ? (
        <T>
          <span className="shrink-0">Declined to read thread “</span>
          <Var>{titleNode}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : status === "stopped" ? (
        <T>
          <span className="shrink-0">Stopped reading thread “</span>
          <Var>{titleNode}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : (
        <T>
          <span className="shrink-0">Reading thread “</span>
          <Var>{titleNode}</Var>
          <span className="shrink-0">”</span>
        </T>
      )}
    </span>
  );
}
