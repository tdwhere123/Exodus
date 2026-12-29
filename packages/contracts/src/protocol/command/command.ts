import * as Schema from "effect/Schema";

import {
  AuthorizationCommand,
  AuthorizationCommandDescriptors,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
} from "../../access/authorization.ts";
import {
  ApproveProjectGrantRequestCommand,
  ProjectGrantRequestCommand,
  ProjectGrantRequestCommandDescriptors,
  RejectProjectGrantRequestCommand,
} from "../../access/project-grants/commands.ts";
import {
  BotCommand,
  BotCommandDescriptors,
  CreateBotCommand,
  RenameBotCommand,
  RetryFailedBotBatchCommand,
  ManageSkillPackageCommand,
  SetBotSkillEnabledCommand,
  SetBotSkillsConfigCommand,
  SetBotVoiceProfileCommand,
  SetMainBotCommand,
  UpdateBotAvatarCommand,
  UpdateBotDefaultModelCommand,
} from "../../bot/identity/bots.ts";
import {
  commandPolicy,
  humanCommandPolicy,
  PermissionDenied,
  TargetInvalidated,
  UnknownOutcome,
  VersionConflict,
} from "./errors.ts";
import { completeCommandDescriptors, makeCommandReceiptSchema } from "./primitives.ts";
import {
  ForkBringBackConclusionCommand,
  ForkClearQueueCommand,
  ForkCommand,
  ForkCommandDescriptors,
  ForkCreateNativeCommand,
  ForkCreateSummaryContinuationCommand,
  ForkResumeQueueCommand,
  ForkSendMessageCommand,
  ForkStopRunCommand,
  ForkUpdateModelOverrideCommand,
} from "../../conversation/fork/fork.ts";
import {
  BotArchiveCommand,
  BotPermanentDeleteCommand,
  BotRestoreCommand,
  BotResumeDeletionCleanupCommand,
  LifecycleCommand,
  LifecycleCommandDescriptors,
} from "../../bot/lifecycle/lifecycle.ts";
import {
  MainCancelQueuedItemCommand,
  MainClearQueueCommand,
  MainCommand,
  MainCommandDescriptors,
  MainEditQueuedItemCommand,
  MainPromoteQueuedItemToSteerCommand,
  MainResumeQueueCommand,
  MainSendCommand,
  MainStopRunCommand,
  MainUpdateModelCommand,
} from "../../conversation/main/main.ts";
import {
  ObservationCommand,
  ObservationCommandDescriptors,
} from "../../automation/delivery/commands.ts";
import {
  AutomationPutGrantCommand,
  AutomationRevokeGrantCommand,
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
} from "../../automation/grant/commands.ts";
import {
  AutomationConfirmProposalCommand,
  AutomationRejectProposalCommand,
  AutomationRuleCreateCommand,
  AutomationRulePauseCommand,
  AutomationRuleResumeCommand,
  AutomationRuleRevokeCommand,
  AutomationRuleUpdateCommand,
  AutomationSetPausedCommand,
} from "../../automation/rule/commands.ts";
import {
  ObservationSubscriptionCreateCommand,
  ObservationSubscriptionDeleteCommand,
  ObservationSubscriptionPauseCommand,
  ObservationSubscriptionResumeCommand,
  ObservationSubscriptionUpdateCommand,
} from "../../observation/subscription/commands.ts";
import {
  EditAboutMeCommand,
  PersonaCommand,
  PersonaCommandDescriptors,
  PersonaDocumentTooLargeError,
  PersonaIntegrityError,
  ResetPersonaDocumentCommand,
  RevertPersonaDocumentCommand,
} from "../../bot/persona/persona.ts";
import {
  RichContentCommand,
  RichContentCommandDescriptors,
  RichViewActionCommand,
} from "../../content/rich/actions.ts";
import {
  RoomAddMemberCommand,
  RoomCancelDeliveryCommand,
  RoomChangeCoordinatorCommand,
  RoomClearMemberQueueCommand,
  RoomCommand,
  RoomCommandDescriptors,
  RoomCreateCommand,
  RoomRemoveMemberCommand,
  RoomRenameCommand,
  RoomResumeMemberQueueCommand,
  RoomRetryDeliveryCommand,
  RoomReconcileDeliveryCommand,
  RoomSendMessageCommand,
  RoomSetProjectCommand,
  RoomDecideInvitationCommand,
  RoomSetInvitationGrantCommand,
  RoomStopMemberRunCommand,
} from "../../conversation/room/commands.ts";
import {
  SegmentCommand,
  SegmentCommandDescriptors,
  SegmentConfirmRestartSummaryCommand,
  SegmentOpenNewCommand,
  SegmentRestartCommand,
  SegmentRestoreCommand,
  SegmentSwitchProjectCommand,
} from "../../conversation/segment/segments.ts";
import {
  ChapterCommand,
  ChapterCommandDescriptors,
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
} from "../../conversation/timeline/timeline.ts";
import {
  ConversationMarkAllReadCommand,
  ConversationMarkReadCommand,
  ConversationReadCursorCommand,
  ConversationReadCursorCommandDescriptors,
} from "../../conversation/read-cursor/readCursor.ts";
import {
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
  WorkCommand,
  WorkCommandDescriptors,
  WorkDecideHostGrantCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkRetryCommand,
  WorkSetForkRemoteFocusCommand,
} from "../../work/item/work.ts";

export { CommandError } from "./errors.ts";
export { InternalFault } from "./primitives.ts";

const versionedHumanPolicy = humanCommandPolicy(TargetInvalidated, VersionConflict);
const personaPolicy = humanCommandPolicy(
  TargetInvalidated,
  PersonaDocumentTooLargeError,
  PersonaIntegrityError,
);
const mainMutationPolicy = commandPolicy(TargetInvalidated, PermissionDenied, VersionConflict);
const mainControlPolicy = commandPolicy(
  TargetInvalidated,
  PermissionDenied,
  VersionConflict,
  UnknownOutcome,
);
const segmentPolicy = commandPolicy(TargetInvalidated, PermissionDenied, VersionConflict);
const forkControlPolicy = commandPolicy(
  TargetInvalidated,
  PermissionDenied,
  VersionConflict,
  UnknownOutcome,
);
const workMutationPolicy = commandPolicy(TargetInvalidated, VersionConflict);

const ExodusCommandCatalog = {
  ...completeCommandDescriptors(AuthorizationCommandDescriptors, {
    [GrantBotProjectCommand]: versionedHumanPolicy,
    [RevokeBotProjectCommand]: versionedHumanPolicy,
  }),
  ...completeCommandDescriptors(ProjectGrantRequestCommandDescriptors, {
    [ApproveProjectGrantRequestCommand]: versionedHumanPolicy,
    [RejectProjectGrantRequestCommand]: versionedHumanPolicy,
  }),
  ...completeCommandDescriptors(BotCommandDescriptors, {
    [CreateBotCommand]: personaPolicy,
    [RenameBotCommand]: versionedHumanPolicy,
    [UpdateBotAvatarCommand]: versionedHumanPolicy,
    [UpdateBotDefaultModelCommand]: versionedHumanPolicy,
    [SetBotVoiceProfileCommand]: versionedHumanPolicy,
    [SetMainBotCommand]: versionedHumanPolicy,
    [RetryFailedBotBatchCommand]: humanCommandPolicy(TargetInvalidated),
    [ManageSkillPackageCommand]: versionedHumanPolicy,
    [SetBotSkillEnabledCommand]: versionedHumanPolicy,
    [SetBotSkillsConfigCommand]: versionedHumanPolicy,
  }),
  ...completeCommandDescriptors(PersonaCommandDescriptors, {
    [EditAboutMeCommand]: personaPolicy,
    [RevertPersonaDocumentCommand]: personaPolicy,
    [ResetPersonaDocumentCommand]: personaPolicy,
  }),
  ...completeCommandDescriptors(MainCommandDescriptors, {
    [MainSendCommand]: mainMutationPolicy,
    [MainStopRunCommand]: mainControlPolicy,
    [MainEditQueuedItemCommand]: mainControlPolicy,
    [MainCancelQueuedItemCommand]: mainControlPolicy,
    [MainPromoteQueuedItemToSteerCommand]: mainControlPolicy,
    [MainResumeQueueCommand]: mainControlPolicy,
    [MainClearQueueCommand]: mainControlPolicy,
    [MainUpdateModelCommand]: mainMutationPolicy,
  }),
  ...completeCommandDescriptors(SegmentCommandDescriptors, {
    [SegmentSwitchProjectCommand]: segmentPolicy,
    [SegmentOpenNewCommand]: segmentPolicy,
    [SegmentRestoreCommand]: segmentPolicy,
    [SegmentRestartCommand]: segmentPolicy,
    [SegmentConfirmRestartSummaryCommand]: segmentPolicy,
  }),
  ...completeCommandDescriptors(ChapterCommandDescriptors, {
    [ChapterCreateMarkCommand]: commandPolicy(TargetInvalidated),
    [ChapterRenameMarkCommand]: commandPolicy(TargetInvalidated, PermissionDenied, VersionConflict),
    [ChapterDeleteMarkCommand]: commandPolicy(TargetInvalidated, PermissionDenied, VersionConflict),
  }),
  ...completeCommandDescriptors(ConversationReadCursorCommandDescriptors, {
    [ConversationMarkReadCommand]: humanCommandPolicy(TargetInvalidated),
    [ConversationMarkAllReadCommand]: humanCommandPolicy(TargetInvalidated),
  }),
  ...RoomCommandDescriptors,
  ...completeCommandDescriptors(ForkCommandDescriptors, {
    [ForkCreateNativeCommand]: commandPolicy(TargetInvalidated, PermissionDenied),
    [ForkCreateSummaryContinuationCommand]: commandPolicy(TargetInvalidated, PermissionDenied),
    [ForkUpdateModelOverrideCommand]: commandPolicy(TargetInvalidated, VersionConflict),
    [ForkSendMessageCommand]: commandPolicy(TargetInvalidated, PermissionDenied),
    [ForkBringBackConclusionCommand]: commandPolicy(TargetInvalidated, PermissionDenied),
    [ForkStopRunCommand]: forkControlPolicy,
    [ForkResumeQueueCommand]: forkControlPolicy,
    [ForkClearQueueCommand]: forkControlPolicy,
  }),
  ...completeCommandDescriptors(WorkCommandDescriptors, {
    [WorkCancelCommand]: workMutationPolicy,
    [WorkRetryCommand]: commandPolicy(TargetInvalidated, PermissionDenied, VersionConflict),
    [WorkMarkUiDeliveredCommand]: workMutationPolicy,
    [WorkMarkUserViewedCommand]: workMutationPolicy,
    [WorkAnswerRuntimeRequestCommand]: humanCommandPolicy(TargetInvalidated),
    [WorkSetForkRemoteFocusCommand]: humanCommandPolicy(TargetInvalidated),
    [WorkDecideHostGrantCommand]: humanCommandPolicy(TargetInvalidated),
  }),
  ...completeCommandDescriptors(LifecycleCommandDescriptors, {
    [BotArchiveCommand]: versionedHumanPolicy,
    [BotRestoreCommand]: versionedHumanPolicy,
    [BotPermanentDeleteCommand]: versionedHumanPolicy,
    [BotResumeDeletionCleanupCommand]: humanCommandPolicy(TargetInvalidated),
  }),
  ...completeCommandDescriptors(RichContentCommandDescriptors, {
    [RichViewActionCommand]: commandPolicy(TargetInvalidated, PermissionDenied, VersionConflict),
  }),
  ...ObservationCommandDescriptors,
} as const;

type ExodusCommandCatalog = typeof ExodusCommandCatalog;
export type ExodusCommandTag = keyof ExodusCommandCatalog;

export const ExodusCommandTags = Object.keys(
  ExodusCommandCatalog,
) as ReadonlyArray<ExodusCommandTag>;

export function commandRequiresHumanPrincipal(command: string): boolean {
  return (
    Object.hasOwn(ExodusCommandCatalog, command) &&
    ExodusCommandCatalog[command as ExodusCommandTag].requiresHumanPrincipal
  );
}

export const CommandEnvelope = Schema.Union([
  AuthorizationCommand,
  ProjectGrantRequestCommand,
  BotCommand,
  PersonaCommand,
  MainCommand,
  SegmentCommand,
  ChapterCommand,
  ConversationReadCursorCommand,
  RoomCommand,
  ForkCommand,
  WorkCommand,
  LifecycleCommand,
  RichContentCommand,
  ObservationCommand,
]);
type CommandEnvelopeUnion = typeof CommandEnvelope.Type;
type CommandEnvelopeByTag = {
  readonly [K in ExodusCommandTag]: Extract<CommandEnvelopeUnion, { readonly command: K }>;
};
export type CommandEnvelope<K extends ExodusCommandTag = ExodusCommandTag> =
  CommandEnvelopeByTag[K];
export type CommandPayloadFor<K extends ExodusCommandTag = ExodusCommandTag> =
  ExodusCommandCatalog[K]["payload"]["Type"];
export type CommandResultFor<K extends ExodusCommandTag = ExodusCommandTag> =
  ExodusCommandCatalog[K]["result"]["Type"];

const AuthorizationCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[GrantBotProjectCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RevokeBotProjectCommand]),
]);
const ProjectGrantRequestCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[ApproveProjectGrantRequestCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RejectProjectGrantRequestCommand]),
]);
const BotCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[CreateBotCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RenameBotCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[UpdateBotAvatarCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[UpdateBotDefaultModelCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[SetBotVoiceProfileCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[SetMainBotCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RetryFailedBotBatchCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ManageSkillPackageCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[SetBotSkillEnabledCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[SetBotSkillsConfigCommand]),
]);
const PersonaCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[EditAboutMeCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RevertPersonaDocumentCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ResetPersonaDocumentCommand]),
]);
const MainCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[MainSendCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[MainStopRunCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[MainEditQueuedItemCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[MainCancelQueuedItemCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[MainPromoteQueuedItemToSteerCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[MainResumeQueueCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[MainClearQueueCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[MainUpdateModelCommand]),
]);
const SegmentCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[SegmentSwitchProjectCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[SegmentOpenNewCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[SegmentRestoreCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[SegmentRestartCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[SegmentConfirmRestartSummaryCommand]),
]);
const ChapterCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[ChapterCreateMarkCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ChapterRenameMarkCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ChapterDeleteMarkCommand]),
]);
const ConversationReadCursorCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[ConversationMarkReadCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ConversationMarkAllReadCommand]),
]);
const RoomCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomCreateCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomRenameCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomAddMemberCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomRemoveMemberCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomChangeCoordinatorCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomSetProjectCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomDecideInvitationCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomSetInvitationGrantCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomSendMessageCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomRetryDeliveryCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomReconcileDeliveryCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomCancelDeliveryCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomStopMemberRunCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomResumeMemberQueueCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RoomClearMemberQueueCommand]),
]);
const ForkCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[ForkCreateNativeCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ForkCreateSummaryContinuationCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ForkUpdateModelOverrideCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ForkSendMessageCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ForkBringBackConclusionCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ForkStopRunCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ForkResumeQueueCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ForkClearQueueCommand]),
]);
const WorkCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[WorkCancelCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[WorkRetryCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[WorkMarkUiDeliveredCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[WorkMarkUserViewedCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[WorkAnswerRuntimeRequestCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[WorkSetForkRemoteFocusCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[WorkDecideHostGrantCommand]),
]);
const LifecycleCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[BotArchiveCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[BotRestoreCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[BotPermanentDeleteCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[BotResumeDeletionCleanupCommand]),
]);
const RichContentCommandReceipt = makeCommandReceiptSchema(
  ExodusCommandCatalog[RichViewActionCommand],
);
const ObservationCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ExodusCommandCatalog[ObservationSubscriptionCreateCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ObservationSubscriptionUpdateCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ObservationSubscriptionPauseCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ObservationSubscriptionResumeCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[ObservationSubscriptionDeleteCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationRuleCreateCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationRuleUpdateCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationRulePauseCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationRuleResumeCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationRuleRevokeCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationPutGrantCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationRevokeGrantCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationConfirmProposalCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationRejectProposalCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[AutomationSetPausedCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[GrantSourceDisclosureCommand]),
  makeCommandReceiptSchema(ExodusCommandCatalog[RevokeSourceDisclosureCommand]),
]);

export const CommandReceipt = Schema.Union([
  AuthorizationCommandReceipt,
  ProjectGrantRequestCommandReceipt,
  BotCommandReceipt,
  PersonaCommandReceipt,
  MainCommandReceipt,
  SegmentCommandReceipt,
  ChapterCommandReceipt,
  ConversationReadCursorCommandReceipt,
  RoomCommandReceipt,
  ForkCommandReceipt,
  WorkCommandReceipt,
  LifecycleCommandReceipt,
  RichContentCommandReceipt,
  ObservationCommandReceipt,
]);
type CommandReceiptUnion = typeof CommandReceipt.Type;
type CommandReceiptByTag = {
  readonly [K in ExodusCommandTag]: Extract<CommandReceiptUnion, { readonly command: K }>;
};
export type CommandOutcome<K extends ExodusCommandTag = ExodusCommandTag> =
  | { readonly kind: "success"; readonly value: CommandResultFor<K> }
  | { readonly kind: "error"; readonly error: ExodusCommandCatalog[K]["businessError"]["Type"] };
export type CommandReceipt<K extends ExodusCommandTag = ExodusCommandTag> = CommandReceiptByTag[K];
