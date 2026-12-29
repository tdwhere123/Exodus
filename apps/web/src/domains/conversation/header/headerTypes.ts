import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import type {
  CurrentSegmentBindingView,
  ProjectSwitchTargetState,
  RestartSummaryConfirmationView,
} from "@exodus/client-runtime/conversation";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import type {
  RestartSummaryConfirmationCardL1,
  SegmentCommand,
  SegmentRestartResult,
  SegmentSwitchResult,
  SegmentSwitchSuccess,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import type {
  BindingId,
  Bot,
  BotId,
  BotProjectGrant,
  ConversationId,
  EntityVersion,
  ProjectId,
} from "@exodus/contracts/protocol/identity";

export type SegmentCommandTag = SegmentCommand["command"];

export interface HeaderProjectLike {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot?: string | undefined;
  readonly isScratch?: boolean | undefined;
  readonly archivedAt?: string | null | undefined;
}

export interface HeaderProjectOption {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string | null;
  readonly isCurrent: boolean;
  readonly hasGrant: boolean;
  readonly requiresGrantPrompt: boolean;
  readonly grant: BotProjectGrant | null;
  readonly pendingGrantRequest: ProjectGrantRequest | null;
  readonly existingValidBindingId: BindingId | null;
}

export interface HeaderRestorableSegment {
  readonly bindingId: BindingId;
  readonly generation: number;
  readonly projectId: ProjectId | null;
  readonly projectTitle: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly requiresGrantPrompt: boolean;
  readonly pendingGrantRequest: ProjectGrantRequest | null;
}

export interface HeaderCurrentProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string | null;
}

export interface ConversationHeaderProjection {
  readonly bot: Bot | null;
  readonly botId: BotId;
  readonly conversationId: ConversationId | null;
  readonly currentSegment: CurrentSegmentBindingView | null;
  readonly expectedVersion: EntityVersion | null;
  readonly currentProjectId: ProjectId | null;
  readonly currentProject: HeaderCurrentProject | null;
  readonly projectOptions: readonly HeaderProjectOption[];
  readonly restorableSegments: readonly HeaderRestorableSegment[];
  readonly canManageSegments: boolean;
  readonly canRestart: boolean;
  readonly isProjectless: boolean;
}

export interface ProjectGrantRequiredOutcome {
  readonly pointerVersion?: EntityVersion | null;
  readonly kind: "grantRequired";
  readonly botId: BotId;
  readonly projectId: ProjectId;
  readonly conversationId: ConversationId | null;
  readonly currentBindingId: BindingId | null;
  readonly pendingRequest: ProjectGrantRequest | null;
}

export interface SegmentActionUnavailableOutcome {
  readonly kind: "unavailable";
  readonly reason:
    | "bot_inactive"
    | "no_main_conversation"
    | "no_valid_segment"
    | "segment_not_restorable"
    | "source_segment_changed";
}

export type SegmentPlanResult<K extends SegmentCommandTag = SegmentCommandTag> =
  | {
      readonly kind: "envelope";
      readonly envelope: CommandEnvelope<K>;
      readonly expectedVersion: EntityVersion | null;
      readonly targetState?: ProjectSwitchTargetState;
    }
  | ProjectGrantRequiredOutcome
  | SegmentActionUnavailableOutcome;

export type SegmentDispatchInput =
  | CommandReceipt
  | AtomCommandResult<CommandReceipt, unknown>
  | SegmentDispatchOutcome
  | undefined;

export type SegmentDispatchOutcome =
  | { readonly kind: "switched"; readonly result: SegmentSwitchSuccess }
  | {
      readonly kind: "restartSummaryConfirmation";
      readonly card: RestartSummaryConfirmationCardL1;
      readonly preview: RestartSummaryConfirmationView;
    }
  | {
      readonly kind: "grantRequired";
      readonly botId: BotId;
      readonly projectId: ProjectId;
      readonly currentBindingId: BindingId | null;
      readonly grantRequestId: string | null;
    }
  | {
      readonly kind: "grantPending";
      readonly request: ProjectGrantRequest;
      readonly currentBindingId: BindingId | null;
    }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly errorTag: string;
    };

export type SegmentReceiptValue = SegmentRestartResult | SegmentSwitchResult;
