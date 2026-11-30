import type { ToastNotice } from "~/ui/layout/toast";
import type { SecretRequestItem } from "@exodus/client-runtime/access";
import type { LinkRequestItem } from "@exodus/client-runtime/host/connection";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
  ToolActivityIcon,
  ToolActivitySource,
  ToolActivitySurface,
  UserInputAttachmentAnswerPayload,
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
import { createContext, type ReactNode } from "react";

type WorkLogToolLifecycleStatus =
  | "idle"
  | "inProgress"
  | "completed"
  | "failed"
  | "declined"
  | "stopped";

export interface WorkLogEntry {
  readonly questionAnswer?: UserInputAttachmentAnswerPayload;
  readonly id: string;
  readonly createdAt: string;
  readonly runId?: RunId | null;
  readonly label: string;
  readonly detail?: string;
  readonly command?: string;
  readonly rawCommand?: string;
  readonly changedFiles?: ReadonlyArray<string>;
  readonly tone: "thinking" | "tool" | "info" | "error";
  readonly toolTitle?: string;
  readonly toolCallId?: string;
  readonly viewedImagePath?: string;
  readonly toolSurface?: ToolActivitySurface;
  readonly toolIcon?: ToolActivityIcon;
  readonly toolSource?: ToolActivitySource;
  readonly sourceActivityKind?: string;
  readonly taskId?: string;
  readonly agentRole?: string;
  readonly toolData?: unknown;
  readonly requestKind?: string;
  readonly itemType?: OrchestrationV2TurnItem["type"];
  readonly toolLifecycleStatus?: WorkLogToolLifecycleStatus;
  readonly structuredPayload?: OrchestrationV2TurnItem;
  readonly sourceItemType?: OrchestrationV2TurnItem["type"];
  readonly projectedItem?: OrchestrationV2ProjectedTurnItem;
}

import type {
  ConversationImagePreview,
  ConversationMediaItem,
} from "../markdown/pipeline/markdownImageGallery";
import type { WorkGroupScrollAnchor } from "../rail-core/timelineScrollGeometry";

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
