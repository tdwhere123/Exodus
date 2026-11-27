import type { EnvironmentProject } from "@exodus/client-runtime/execution";
import type {
  CurrentSegmentBindingView,
  ProjectSwitchTargetState,
  RoomCoordinatorView,
} from "@exodus/client-runtime/conversation";
import type {
  ObservationCursorHealthView,
  SuppressedDeliveryBreakdown,
} from "@exodus/client-runtime/observation";
import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/protocol/projection";
import type {
  EnvironmentId,
  ProjectId,
  RunId,
  Bot,
  BotId,
  ConversationId,
  ExecutionBindingProjection,
  ReceiptId,
  RequestId,
  RoomId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2RunStatus } from "@exodus/contracts/execution";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import type { EvidenceQueryRequest, EvidenceQueryResponse } from "@exodus/contracts/source";
import type {
  ForkMode,
  ForkProjection,
  HandoffId,
  MainBindingView,
  Room,
  RoomMember,
  SegmentRestartMode,
} from "@exodus/contracts/conversation";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type {
  PersonaBotDocuments,
  PersonaDocumentKind,
  PersonaDocumentSelector,
  PersonaHistoryEntry,
} from "@exodus/contracts/bot";
import type {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";

export type DebugInspectorStatus = "loading" | "empty" | "error" | "ready";
export type DebugDetailsTab = "telemetry" | "observation" | "evidence" | "persona";
export type ObservationCoverageLabel = "complete" | "partial" | "history_gap" | "uninitialized";

export interface DebugWorkItemTelemetry {
  readonly workItem: WorkItemProjection;
  readonly currentAttempt: WorkAttemptProjection | null;
  readonly latestDelivery: WorkDeliveryProjection | null;
}

export interface DebugRoomTelemetry {
  readonly room: Room;
  readonly coordinator: RoomCoordinatorView | null;
  readonly activeMembers: ReadonlyArray<RoomMember>;
}

export interface DebugHandoffCandidate {
  readonly handoffId: HandoffId;
  readonly source: "fork" | "chapter_anchor" | "receipt";
  readonly detail: string;
}

export type DebugEvidenceCandidate =
  | {
      readonly kind: "request";
      readonly id: RequestId;
      readonly label: string;
    }
  | {
      readonly kind: "receipt";
      readonly id: ReceiptId;
      readonly label: string;
    }
  | {
      readonly kind: "attempt";
      readonly id: WorkAttemptId;
      readonly label: string;
    };

export interface DebugRuntimeTelemetry {
  readonly selectedBot: Bot | null;
  readonly mainConversationId: ConversationId | null;
  readonly mainBinding: MainBindingView | null;
  readonly currentSegment: CurrentSegmentBindingView | null;
  readonly pointerVersion: number | null;
  readonly segments: ReadonlyArray<ExecutionBindingProjection>;
  readonly projectSwitchState: ProjectSwitchTargetState | null;
  readonly workItems: ReadonlyArray<DebugWorkItemTelemetry>;
  readonly forks: ReadonlyArray<ForkProjection>;
  readonly activeThreadRunId: RunId | null;
  readonly activeThreadRunStatus: OrchestrationV2RunStatus | "idle" | null;
  readonly latestCompletedRunId: RunId | null;
  readonly roomDetail: DebugRoomTelemetry | null;
  readonly handoffCandidates: ReadonlyArray<DebugHandoffCandidate>;
  readonly evidenceCandidates: ReadonlyArray<DebugEvidenceCandidate>;
}

export interface ObservationSubscriptionRowView {
  readonly subscription: ObservationSubscription;
  readonly cursorHealth: ObservationCursorHealthView;
  readonly coverageLabel: ObservationCoverageLabel;
}

export interface ObservationHealthView {
  readonly subscriptions: ReadonlyArray<ObservationSubscriptionRowView>;
  readonly coverageCounts: {
    readonly complete: number;
    readonly partial: number;
    readonly historyGap: number;
    readonly uninitialized: number;
  };
  readonly suppressed: SuppressedDeliveryBreakdown;
  readonly awaitingApprovalRuleCount: number;
  readonly activeAutomationGrantCount: number;
  readonly activeDisclosureGrantCount: number;
  readonly lastRefreshedAt: string | null;
}

export interface DebugCommandReceiptSummary {
  readonly command: string;
  readonly requestId: RequestId;
  readonly receiptId: ReceiptId;
  readonly outcomeKind: CommandReceipt["outcome"]["kind"];
  readonly errorTag: string | null;
  readonly summary: string;
  readonly createdAt: string;
  readonly payloadJson: string;
  readonly handoffId: HandoffId | null;
}

export interface TriggerWorkerInput {
  readonly goal: string;
  readonly completionCondition: string;
  readonly prompt: string;
  readonly grantProjectAccessOnConfirm: boolean;
}

export interface TriggerForkInput {
  readonly mode: ForkMode;
  readonly title: string;
  readonly originCutRunId: string;
}

export interface DebugObservationController {
  readonly status: "loading" | "error" | "ready";
  readonly errorMessage: string | null;
  readonly refreshing: boolean;
  readonly health: ObservationHealthView;
  readonly refresh: () => Promise<void>;
}

export interface DebugActionsController {
  readonly busyCommand: string | null;
  readonly lastReceipt: DebugCommandReceiptSummary | null;
  readonly lastError: string | null;
  readonly canStartWorker: boolean;
  readonly canCreateFork: boolean;
  readonly canSwitchSegment: boolean;
  readonly canRestartSegment: boolean;
  readonly triggerWorker: (input: TriggerWorkerInput) => Promise<void>;
  readonly triggerFork: (input: TriggerForkInput) => Promise<void>;
  readonly triggerSegmentSwitch: (createNew?: boolean) => Promise<void>;
  readonly triggerSegmentRestart: (mode: SegmentRestartMode) => Promise<void>;
}

export interface DebugEvidenceController {
  readonly status: "idle" | "loading" | "error" | "ready";
  readonly lastRequest: EvidenceQueryRequest | null;
  readonly result: EvidenceQueryResponse | null;
  readonly errorMessage: string | null;
  readonly query: (request: EvidenceQueryRequest) => Promise<void>;
}

export interface DebugPersonaController {
  readonly status: "idle" | "loading" | "error" | "ready";
  readonly loadedBotId: BotId | null;
  readonly documents: PersonaBotDocuments | null;
  readonly historyByKind: Partial<Record<PersonaDocumentKind, ReadonlyArray<PersonaHistoryEntry>>>;
  readonly historyLoadingKind: PersonaDocumentKind | null;
  readonly errorMessage: string | null;
  readonly refreshCurrent: (botId: BotId) => Promise<void>;
  readonly loadHistory: (selector: PersonaDocumentSelector) => Promise<void>;
}

export interface ExodusDebugInspectorController {
  readonly status: DebugInspectorStatus;
  readonly errorMessage: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly projectionCursorLabel: string | null;
  readonly bots: ReadonlyArray<Bot>;
  readonly selectedBotId: BotId | null;
  readonly onSelectBotId: (botId: BotId | null) => void;
  readonly rooms: ReadonlyArray<Room>;
  readonly selectedRoomId: RoomId | null;
  readonly onSelectRoomId: (roomId: RoomId | null) => void;
  readonly projects: ReadonlyArray<Pick<EnvironmentProject, "id" | "title" | "workspaceRoot">>;
  readonly selectedProjectId: ProjectId | null;
  readonly onSelectProjectId: (projectId: ProjectId | null) => void;
  readonly telemetry: DebugRuntimeTelemetry;
  readonly physicalResource: PhysicalResourceWaitSummary;
  readonly observation: DebugObservationController;
  readonly actions: DebugActionsController;
  readonly evidence: DebugEvidenceController;
  readonly persona: DebugPersonaController;
}
