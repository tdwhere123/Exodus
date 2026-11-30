import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import type { OrchestrationMessageContext } from "@exodus/contracts/content";
import type { MainHeldQueueDisposition, RoomMessage } from "@exodus/contracts/conversation";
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

import type { ComposerBannerStackItem } from "~/ui/surfaces/ComposerBanner";

import type {
  BotMentionSource,
  FileMentionCandidate,
  FileMentionSource,
} from "../controls/composerMentions";
import type {
  ConversationQueueState,
  QueuedSendDisposition,
  QueueReceiptOutcome,
} from "../queue/queueTypes";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type {
  ConversationDraft,
  DraftAttachmentRef,
  SelectionReference,
} from "../target/interactionTargetTypes";
import type { VoiceDictationControlProps } from "../voice/VoiceDictationControl";

export interface MainComposerTargetBinding {
  readonly kind: "main";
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

export type ComposerSendState =
  | { readonly phase: "idle" }
  | { readonly phase: "sending"; readonly requestId: RequestId }
  | { readonly phase: "accepted_running"; readonly requestId: RequestId }
  | { readonly phase: "accepted_queued"; readonly requestId: RequestId }
  | {
      readonly phase: "error";
      readonly requestId: RequestId;
      readonly reason: string;
      readonly message?: string;
    }
  | { readonly phase: "unknown"; readonly requestId: RequestId };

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

export interface ComposerSendEnvelopeBuildInput {
  readonly target: ComposerTargetBinding;
  readonly requestId: RequestId;
  readonly text: string;
  readonly attachments?: readonly DraftAttachmentRef[] | undefined;
  readonly selection?: SelectionReference | null | undefined;
  readonly queueState: ConversationQueueState;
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
  readonly effortLevels?: readonly ComposerModelEffortOption[];
}

export interface ComposerModelSummary {
  readonly selection: PiModelSelection | null;
  readonly modelLabel: string;
  readonly effortLabel?: string | null;
  readonly effortLevels?: readonly ComposerModelEffortOption[];
  readonly options?: readonly ComposerModelOption[];
}

export type ComposerDispatchResult =
  | CommandReceipt
  | ComposerSendReceiptClassification
  | AtomCommandResult<CommandReceipt, unknown>;

export type ComposerDispatchHandler = (
  envelope: CommandEnvelope,
) => Promise<ComposerDispatchResult>;

export interface ExodusComposerProps {
  readonly target: ComposerTargetBinding | null;
  readonly store?: InteractionTargetStore | undefined;
  readonly queueState?: ConversationQueueState | undefined;
  readonly resourceWait?: PhysicalResourceWaitSummary | null | undefined;
  readonly modelSummary?: ComposerModelSummary | undefined;
  readonly modelPickerSlot?: ReactNode;
  readonly topSlot?: ReactNode;
  readonly extraBanners?: readonly ComposerBannerStackItem[] | undefined;
  readonly leftToolbarSlot?: ReactNode;
  readonly mentionBots?: readonly BotMentionSource[] | undefined;
  readonly mentionPaths?: readonly FileMentionSource[] | undefined;
  readonly voiceControl?: Omit<VoiceDictationControlProps, "onInsertTranscript"> | undefined;
  readonly openQuestionCount?: number | undefined;
  readonly queueBusy?: boolean | undefined;
  readonly queueFailure?: Exclude<QueueReceiptOutcome, { kind: "success" }> | undefined;
  readonly pendingQueuedRunIds?: ReadonlySet<RunId> | undefined;
  readonly queuedItemFailures?:
    | ReadonlyMap<RunId, Exclude<QueueReceiptOutcome, { kind: "success" }>>
    | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnlyReason?: string | null | undefined;
  readonly placeholder?: string | undefined;
  readonly initialSendState?: ComposerSendState | undefined;
  readonly initialDispositionPrompt?: ComposerSendDispositionPromptState | null | undefined;
  readonly onDispatchEnvelope?: ComposerDispatchHandler | undefined;
  readonly onAttachFiles?: (() => void) | undefined;
  readonly onSelectMentionFile?: ((candidate: FileMentionCandidate) => void) | undefined;
  readonly onUpdateModel?:
    | ((selection: PiModelSelection, envelope: CommandEnvelope | null) => void | Promise<unknown>)
    | undefined;
  readonly createRequestId?: (() => RequestId) | undefined;
  readonly className?: string | undefined;
}

export interface ConnectedExodusComposerProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly store?: InteractionTargetStore | undefined;
  readonly targetOverride?: ComposerTargetBinding | null | undefined;
  readonly roomRecipientBotIds?: readonly BotId[] | undefined;
  readonly topSlot?: ReactNode;
  readonly extraBanners?: readonly ComposerBannerStackItem[] | undefined;
  readonly leftToolbarSlot?: ReactNode;
  readonly modelPickerSlot?: ReactNode;
  readonly mentionPaths?: readonly FileMentionSource[] | undefined;
  readonly voiceControl?: Omit<VoiceDictationControlProps, "onInsertTranscript"> | undefined;
  readonly onAttachFiles?: (() => void) | undefined;
  readonly onSelectMentionFile?: ((candidate: FileMentionCandidate) => void) | undefined;
  readonly className?: string | undefined;
}
