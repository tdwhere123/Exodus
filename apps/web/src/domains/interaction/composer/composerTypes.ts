import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import type { BotModelReadinessReason } from "@exodus/contracts/bot";
import type { OrchestrationMessageContext } from "@exodus/contracts/content";
import type { MainHeldQueueDisposition, RoomMessage } from "@exodus/contracts/conversation";
import type { ClientSettings } from "@exodus/contracts/host";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import type {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  PiModelSelection,
  ProjectId,
  ProviderInstanceId,
  RequestId,
  RoomId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type { ReactNode } from "react";

import type { BotContextUsage } from "~/domains/relations/companion/companionTypes";
import type { ComposerBannerStackItem } from "~/ui/surfaces/ComposerBanner";

import type {
  ComposerAttachmentUploadTarget,
  UploadedComposerAttachment,
} from "../controls/attachments/composerAttachments";
import type {
  BotMentionSource,
  FileMentionCandidate,
  FileMentionSource,
} from "../controls/composerMentions";
import type {
  ConversationQueueState,
  QueueDispatchAction,
  QueuedSendDisposition,
  QueueReceiptOutcome,
} from "../queue/queueTypes";
import type {
  ComposerPullRequestSource,
  ComposerSkillSource,
  ComposerSlashCommandSource,
} from "./composerTriggers";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type {
  ComposerSendState,
  ConversationDraft,
  FrozenComposerSubmission,
  SelectionReference,
} from "../target/interactionTargetTypes";
import type { VoiceDictationControlProps } from "../voice/VoiceDictationControl";

export interface MainComposerTargetBinding {
  readonly kind: "main";
  readonly currentMatterId?: string | null;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly targetLabel: string;
  readonly projectName: string | null;
  readonly projectId: ProjectId | null;
  readonly expectedVersion?: number | null;
  readonly botVersion?: number | null;
}

export interface ForkComposerTargetBinding {
  readonly kind: "fork";
  readonly modelSource?: "inherited" | "override";
  readonly canUpdateModelOverride?: boolean;
  readonly conversationId: ConversationId;
  readonly forkConversationId: ConversationId;
  readonly botId: BotId;
  readonly targetLabel: string;
  readonly projectName: string | null;
  readonly projectId: ProjectId | null;
  readonly expectedVersion?: EntityVersion | null;
}

export interface RoomComposerTargetBinding {
  readonly kind: "room";
  readonly conversationId: ConversationId;
  readonly roomId: RoomId;
  readonly targetLabel: string;
  readonly projectName: string | null;
  readonly projectId: ProjectId | null;
  readonly activeMemberBotIds: readonly BotId[];
  readonly projectMemberBotIds?: ReadonlySet<BotId>;
  readonly coordinatorBotId: BotId | null;
  readonly explicitRecipientBotIds: readonly BotId[];
  readonly unavailableNames?: ReadonlyMap<BotId, string>;
  readonly roomRecipientSelectionInvalid?: true | undefined;
  readonly recipientBotIds: readonly BotId[];
  readonly recipientBindings?: readonly {
    readonly botId: BotId;
    readonly bindingId: BindingId;
  }[];
}

export type ComposerTargetBinding =
  | MainComposerTargetBinding
  | ForkComposerTargetBinding
  | RoomComposerTargetBinding;

export type ComposerSendPhase =
  | "idle"
  | "sending"
  | "accepted_running"
  | "accepted_queued"
  | "error"
  | "unknown";

export type { ComposerSendState, FrozenComposerSubmission };

export type ComposerSendReceiptClassification =
  | {
      readonly kind: "accepted_running";
      readonly accepted: true;
      readonly messageId?: string;
    }
  | {
      readonly kind: "accepted_queued";
      readonly accepted: true;
      readonly messageId?: string;
    }
  | {
      readonly kind: "error";
      readonly accepted: false;
      readonly reason: string;
      readonly message?: string;
    }
  | {
      readonly kind: "unknown";
      readonly accepted: false;
      readonly requestId?: RequestId;
    };

export interface RoomRecipientQueue {
  readonly botId: BotId;
  readonly bindingId: BindingId | null;
  readonly queueState: ConversationQueueState;
}

export interface RoomRecipientChoice extends QueuedSendDisposition {
  readonly botId: BotId;
  readonly bindingId: BindingId;
}

export interface ComposerSendEnvelopeBuildInput {
  readonly fileTaskReview?: true | undefined;
  readonly matterId?: string | null | undefined;
  readonly target: ComposerTargetBinding;
  readonly requestId: RequestId;
  readonly text: string;
  readonly attachments?: readonly UploadedComposerAttachment[] | undefined;
  readonly selection?: SelectionReference | null | undefined;
  readonly queueState: ConversationQueueState;
  readonly roomRecipientQueues?: readonly RoomRecipientQueue[] | undefined;
  readonly roomRecipientChoices?: readonly RoomRecipientChoice[] | undefined;
  readonly chosenDisposition?: QueuedSendDisposition | undefined;
  readonly knownBotIds?: readonly BotId[] | ReadonlySet<BotId> | undefined;
  readonly botLabelsById?:
    | ReadonlyMap<BotId, string>
    | Readonly<Record<string, string>>
    | undefined;
  readonly composerContext?: OrchestrationMessageContext | undefined;
  readonly explicitSources?: readonly SourceRevisionRef[] | undefined;
  readonly steerTargetRunId?: RunId | undefined;
  readonly replyToMessageId?: RoomMessage["messageId"] | null | undefined;
  readonly recordOnly?: boolean | undefined;
}

export type ComposerSendEnvelopeBuildResult =
  | {
      readonly kind: "ready";
      readonly envelope: CommandEnvelope;
      readonly heldQueueDisposition: MainHeldQueueDisposition | undefined;
      readonly scopeKey: string;
    }
  | {
      readonly kind: "disposition_required";
      readonly pauseVersion: number;
      readonly heldCount: number;
      readonly scopeKey: string;
    }
  | { readonly kind: "stale_pause_version"; readonly scopeKey: string }
  | { readonly kind: "empty" };

export interface ComposerSendDispositionPromptState {
  readonly scopeKey: string;
  readonly pauseVersion: number;
  readonly submittedDraft: ConversationDraft | undefined;
}

export interface ComposerModelEffortOption {
  readonly id: string;
  readonly label: string;
}

export interface ComposerModelOption {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly label: string;
  readonly providerLabel?: string | undefined;
  readonly subProvider?: string | undefined;
  readonly supportsFastMode?: boolean | undefined;
  readonly effortLevels?: readonly ComposerModelEffortOption[];
}

export interface ComposerModelFavorite {
  readonly provider: string;
  readonly model: string;
}

export type ComposerEffortDisplayMode = "label" | "dots" | "bars";

export interface ComposerModelSummary {
  readonly selection: PiModelSelection | null;
  readonly blockedReason?: BotModelReadinessReason | "unknown";
  readonly modelLabel: string;
  readonly effortLabel?: string | null;
  readonly effortLevels?: readonly ComposerModelEffortOption[];
  readonly effortDisplay?: ComposerEffortDisplayMode | undefined;
  readonly options?: readonly ComposerModelOption[];
}

export type ComposerDispatchResult =
  | CommandReceipt
  | ComposerSendReceiptClassification
  | AtomCommandResult<CommandReceipt, unknown>;

export type ComposerDispatchHandler = (
  envelope: CommandEnvelope,
) => Promise<ComposerDispatchResult>;

type ComposerQueueActionHandler = (
  action: QueueDispatchAction,
) => Promise<ComposerDispatchResult | QueueReceiptOutcome>;

export interface ExodusComposerProps {
  readonly canUseFileTaskReview?: boolean | undefined;
  readonly canRecord?: boolean;
  readonly target: ComposerTargetBinding | null;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly attachmentUploadTarget?: ComposerAttachmentUploadTarget | undefined;
  readonly store?: InteractionTargetStore | undefined;
  readonly queueState?: ConversationQueueState | undefined;
  readonly roomRecipientQueues?: readonly RoomRecipientQueue[] | undefined;
  readonly resourceWait?: PhysicalResourceWaitSummary | null | undefined;
  readonly modelSummary?: ComposerModelSummary | undefined;
  readonly effortDisplay?: ComposerEffortDisplayMode | undefined;
  readonly modelFavorites?: readonly ComposerModelFavorite[] | undefined;
  readonly onToggleModelFavorite?:
    | ((instanceId: ProviderInstanceId, model: string) => void)
    | undefined;
  readonly onManageModels?: (() => void) | undefined;
  readonly onOpenSelection?: ((selection: SelectionReference) => boolean) | undefined;
  readonly onCursorOffsetChange?: ((offset: number) => void) | undefined;
  readonly topSlot?: ReactNode;
  readonly extraBanners?: readonly ComposerBannerStackItem[] | undefined;
  readonly leftToolbarSlot?: ReactNode;
  readonly mentionBots?: readonly BotMentionSource[] | undefined;
  readonly mentionPaths?: readonly FileMentionSource[] | undefined;
  readonly slashCommands?: readonly ComposerSlashCommandSource[] | undefined;
  readonly skills?: readonly ComposerSkillSource[] | undefined;
  readonly pullRequests?: readonly ComposerPullRequestSource[] | undefined;
  readonly voiceControl?: Omit<VoiceDictationControlProps, "onInsertTranscript"> | undefined;
  readonly openQuestionCount?: number | null | undefined;
  readonly showTargetStrip?: boolean | undefined;
  readonly queueBusy?: boolean | undefined;
  readonly queueFailure?: Exclude<QueueReceiptOutcome, { kind: "success" }> | undefined;
  readonly pendingQueuedRunIds?: ReadonlySet<RunId> | undefined;
  readonly queuedItemFailures?:
    | ReadonlyMap<RunId, Exclude<QueueReceiptOutcome, { kind: "success" }>>
    | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnlyReason?: string | null | undefined;
  readonly placeholder?: string | undefined;
  readonly sendShortcut?: ClientSettings["sendShortcut"] | undefined;
  readonly followUpBehavior?: ClientSettings["followUpBehavior"] | undefined;
  readonly workLocation?: ReactNode;
  readonly contextUsage?: BotContextUsage | null | undefined;
  readonly contextCompaction?:
    | {
        readonly busy: boolean;
        readonly compacting?: boolean;
        readonly hasRun: (messageId: string) => boolean;
      }
    | undefined;
  readonly initialSendState?: ComposerSendState | undefined;
  readonly initialDispositionPrompt?: ComposerSendDispositionPromptState | null | undefined;
  readonly onDispatchEnvelope?: ComposerDispatchHandler | undefined;
  readonly onDispatchQueueAction?: ComposerQueueActionHandler | undefined;
  readonly onAttachFiles?: (() => void) | undefined;
  readonly onFilesSelected?: ((files: FileList) => void) | undefined;
  readonly onSelectMentionFile?: ((candidate: FileMentionCandidate) => void) | undefined;
  readonly onSendAccepted?: (() => void) | undefined;
  readonly onUpdateModel?:
    | ((
        selection: PiModelSelection | null,
        envelope: CommandEnvelope | null,
      ) => void | Promise<unknown>)
    | undefined;
  readonly onDetachToFloat?:
    | ((bounds: { x: number; y: number; width: number; height: number }) => void)
    | undefined;
  readonly createRequestId?: (() => RequestId) | undefined;
  readonly className?: string | undefined;
}

export interface ConnectedExodusComposerProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly conversationId?: ConversationId | null | undefined;
  /** Dock shares the timeline slot. Float is the single window-local island. */
  readonly placement?: "dock" | "float" | undefined;
  /** Render the floating editor without mutating saved Space composer mode (e.g. fullscreen avatar bloom). */
  readonly ephemeralFloat?: boolean | undefined;
  readonly store?: InteractionTargetStore | undefined;
  readonly targetOverride?: ComposerTargetBinding | null | undefined;
  readonly roomRecipientBotIds?: readonly BotId[] | undefined;
  readonly showTargetStrip?: boolean | undefined;
  readonly topSlot?: ReactNode;
  readonly extraBanners?: readonly ComposerBannerStackItem[] | undefined;
  readonly leftToolbarSlot?: ReactNode;
  readonly mentionPaths?: readonly FileMentionSource[] | undefined;
  readonly slashCommands?: readonly ComposerSlashCommandSource[] | undefined;
  readonly skills?: readonly ComposerSkillSource[] | undefined;
  readonly pullRequests?: readonly ComposerPullRequestSource[] | undefined;
  readonly voiceControl?: Omit<VoiceDictationControlProps, "onInsertTranscript"> | undefined;
  readonly onAttachFiles?: (() => void) | undefined;
  readonly onSelectMentionFile?: ((candidate: FileMentionCandidate) => void) | undefined;
  readonly onSendAccepted?: (() => void) | undefined;
  readonly onManageModels?: (() => void) | undefined;
  readonly className?: string | undefined;
}
