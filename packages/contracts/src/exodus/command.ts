import * as Schema from "effect/Schema";

import {
  AuthorizationCommand,
  AuthorizationCommandDescriptors,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
} from "./authorization.ts";
import {
  BotCommand,
  BotCommandDescriptors,
  CreateBotCommand,
  RenameBotCommand,
  RetryFailedBotBatchCommand,
  SetBotSkillEnabledCommand,
  SetBotSkillsConfigCommand,
  SetMainBotCommand,
  UpdateBotAvatarCommand,
  UpdateBotDefaultModelCommand,
} from "./bots/bots.ts";
import { CommandError } from "./commands/errors.ts";
import {
  type CommandDescriptor,
  type CommandEnvelopeFields,
  defineCommandDescriptor,
  InternalFault,
  makeCommandEnvelopeSchema,
  makeCommandOutcomeSchema,
  makeCommandReceiptSchema,
  strictCommandStruct,
} from "./commands/primitives.ts";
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
} from "./fork/fork.ts";
import {
  BotArchiveCommand,
  BotPermanentDeleteCommand,
  BotRestoreCommand,
  BotResumeDeletionCleanupCommand,
  LifecycleCommand,
  LifecycleCommandDescriptors,
} from "./lifecycle/lifecycle.ts";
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
} from "./main/main.ts";
import {
  AutomationConfirmProposalCommand,
  AutomationPutGrantCommand,
  AutomationRejectProposalCommand,
  AutomationRevokeGrantCommand,
  AutomationSetPausedCommand,
  GrantSourceDisclosureCommand,
  ObservationSubscriptionCreateCommand,
  ObservationSubscriptionUpdateCommand,
  ObservationSubscriptionPauseCommand,
  ObservationSubscriptionResumeCommand,
  ObservationSubscriptionDeleteCommand,
  AutomationRuleCreateCommand,
  AutomationRuleUpdateCommand,
  AutomationRulePauseCommand,
  AutomationRuleResumeCommand,
  AutomationRuleRevokeCommand,
  ObservationCommand,
  ObservationCommandDescriptors,
  RevokeSourceDisclosureCommand,
} from "./observation/commands.ts";
import {
  EditAboutMeCommand,
  PersonaCommand,
  PersonaCommandDescriptors,
  ResetPersonaDocumentCommand,
  RevertPersonaDocumentCommand,
} from "./persona.ts";
import {
  RichContentCommand,
  RichContentCommandDescriptors,
  RichViewActionCommand,
} from "./rich-content/actions.ts";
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
  RoomSendMessageCommand,
  RoomSetProjectCommand,
  RoomStopMemberRunCommand,
} from "./rooms/commands.ts";
import {
  SegmentCommand,
  SegmentCommandDescriptors,
  SegmentConfirmRestartSummaryCommand,
  SegmentOpenNewCommand,
  SegmentRestartCommand,
  SegmentRestoreCommand,
  SegmentSwitchProjectCommand,
} from "./segments/segments.ts";
import {
  ChapterCommand,
  ChapterCommandDescriptors,
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
} from "./timeline/timeline.ts";
import {
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
  WorkCommand,
  WorkCommandDescriptors,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkRetryCommand,
  WorkStartWorkerCommand,
} from "./work/work.ts";

export {
  type CommandDescriptor,
  type CommandEnvelopeFields,
  CommandError,
  defineCommandDescriptor,
  InternalFault,
  makeCommandEnvelopeSchema,
  makeCommandOutcomeSchema,
  makeCommandReceiptSchema,
  strictCommandStruct,
};

export const ExodusCommandCatalog = {
  ...AuthorizationCommandDescriptors,
  ...BotCommandDescriptors,
  ...PersonaCommandDescriptors,
  ...MainCommandDescriptors,
  ...SegmentCommandDescriptors,
  ...ChapterCommandDescriptors,
  ...RoomCommandDescriptors,
  ...ForkCommandDescriptors,
  ...WorkCommandDescriptors,
  ...LifecycleCommandDescriptors,
  ...RichContentCommandDescriptors,
  ...ObservationCommandDescriptors,
} as const;

export type ExodusCommandCatalog = typeof ExodusCommandCatalog;
export type ExodusCommandTag = keyof ExodusCommandCatalog;

export const ExodusCommandTags = Object.keys(ExodusCommandCatalog) as ReadonlyArray<ExodusCommandTag>;

export function isExodusCommandTag(command: string): command is ExodusCommandTag {
  return Object.hasOwn(ExodusCommandCatalog, command);
}

export const CommandEnvelope = Schema.Union([
  AuthorizationCommand,
  BotCommand,
  PersonaCommand,
  MainCommand,
  SegmentCommand,
  ChapterCommand,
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
export type CommandEnvelopeFor<K extends ExodusCommandTag = ExodusCommandTag> = CommandEnvelope<K>;
export type CommandPayloadFor<K extends ExodusCommandTag = ExodusCommandTag> =
  ExodusCommandCatalog[K]["payload"]["Type"];
export type CommandResultFor<K extends ExodusCommandTag = ExodusCommandTag> =
  ExodusCommandCatalog[K]["result"]["Type"];

const AuthorizationCommandResult = Schema.Union([
  AuthorizationCommandDescriptors[GrantBotProjectCommand].result,
  AuthorizationCommandDescriptors[RevokeBotProjectCommand].result,
]);
const BotCommandResult = Schema.Union([
  BotCommandDescriptors[CreateBotCommand].result,
  BotCommandDescriptors[RenameBotCommand].result,
  BotCommandDescriptors[UpdateBotAvatarCommand].result,
  BotCommandDescriptors[UpdateBotDefaultModelCommand].result,
  BotCommandDescriptors[SetMainBotCommand].result,
  BotCommandDescriptors[RetryFailedBotBatchCommand].result,
  BotCommandDescriptors[SetBotSkillEnabledCommand].result,
  BotCommandDescriptors[SetBotSkillsConfigCommand].result,
]);
const PersonaCommandResult = Schema.Union([
  PersonaCommandDescriptors[EditAboutMeCommand].result,
  PersonaCommandDescriptors[RevertPersonaDocumentCommand].result,
  PersonaCommandDescriptors[ResetPersonaDocumentCommand].result,
]);
const MainCommandResult = Schema.Union([
  MainCommandDescriptors[MainSendCommand].result,
  MainCommandDescriptors[MainStopRunCommand].result,
  MainCommandDescriptors[MainEditQueuedItemCommand].result,
  MainCommandDescriptors[MainCancelQueuedItemCommand].result,
  MainCommandDescriptors[MainPromoteQueuedItemToSteerCommand].result,
  MainCommandDescriptors[MainResumeQueueCommand].result,
  MainCommandDescriptors[MainClearQueueCommand].result,
  MainCommandDescriptors[MainUpdateModelCommand].result,
]);
const SegmentCommandResult = Schema.Union([
  SegmentCommandDescriptors[SegmentSwitchProjectCommand].result,
  SegmentCommandDescriptors[SegmentOpenNewCommand].result,
  SegmentCommandDescriptors[SegmentRestoreCommand].result,
  SegmentCommandDescriptors[SegmentRestartCommand].result,
  SegmentCommandDescriptors[SegmentConfirmRestartSummaryCommand].result,
]);
const ChapterCommandResult = Schema.Union([
  ChapterCommandDescriptors[ChapterCreateMarkCommand].result,
  ChapterCommandDescriptors[ChapterRenameMarkCommand].result,
  ChapterCommandDescriptors[ChapterDeleteMarkCommand].result,
]);
const RoomCommandResult = Schema.Union([
  RoomCommandDescriptors[RoomCreateCommand].result,
  RoomCommandDescriptors[RoomRenameCommand].result,
  RoomCommandDescriptors[RoomAddMemberCommand].result,
  RoomCommandDescriptors[RoomRemoveMemberCommand].result,
  RoomCommandDescriptors[RoomChangeCoordinatorCommand].result,
  RoomCommandDescriptors[RoomSetProjectCommand].result,
  RoomCommandDescriptors[RoomSendMessageCommand].result,
  RoomCommandDescriptors[RoomRetryDeliveryCommand].result,
  RoomCommandDescriptors[RoomCancelDeliveryCommand].result,
  RoomCommandDescriptors[RoomStopMemberRunCommand].result,
  RoomCommandDescriptors[RoomResumeMemberQueueCommand].result,
  RoomCommandDescriptors[RoomClearMemberQueueCommand].result,
]);
const ForkCommandResult = Schema.Union([
  ForkCommandDescriptors[ForkCreateNativeCommand].result,
  ForkCommandDescriptors[ForkCreateSummaryContinuationCommand].result,
  ForkCommandDescriptors[ForkUpdateModelOverrideCommand].result,
  ForkCommandDescriptors[ForkSendMessageCommand].result,
  ForkCommandDescriptors[ForkBringBackConclusionCommand].result,
  ForkCommandDescriptors[ForkStopRunCommand].result,
  ForkCommandDescriptors[ForkResumeQueueCommand].result,
  ForkCommandDescriptors[ForkClearQueueCommand].result,
]);
const WorkCommandResult = Schema.Union([
  WorkCommandDescriptors[WorkStartWorkerCommand].result,
  WorkCommandDescriptors[WorkCancelCommand].result,
  WorkCommandDescriptors[WorkRetryCommand].result,
  WorkCommandDescriptors[WorkMarkUiDeliveredCommand].result,
  WorkCommandDescriptors[WorkMarkUserViewedCommand].result,
  WorkCommandDescriptors[WorkAnswerRuntimeRequestCommand].result,
]);
const LifecycleCommandResult = Schema.Union([
  LifecycleCommandDescriptors[BotArchiveCommand].result,
  LifecycleCommandDescriptors[BotRestoreCommand].result,
  LifecycleCommandDescriptors[BotPermanentDeleteCommand].result,
  LifecycleCommandDescriptors[BotResumeDeletionCleanupCommand].result,
]);
const RichContentCommandResult = RichContentCommandDescriptors[RichViewActionCommand].result;
const ObservationCommandResult = Schema.Union([
  ObservationCommandDescriptors[ObservationSubscriptionCreateCommand].result,
  ObservationCommandDescriptors[ObservationSubscriptionUpdateCommand].result,
  ObservationCommandDescriptors[ObservationSubscriptionPauseCommand].result,
  ObservationCommandDescriptors[ObservationSubscriptionResumeCommand].result,
  ObservationCommandDescriptors[ObservationSubscriptionDeleteCommand].result,
  ObservationCommandDescriptors[AutomationRuleCreateCommand].result,
  ObservationCommandDescriptors[AutomationRuleUpdateCommand].result,
  ObservationCommandDescriptors[AutomationRulePauseCommand].result,
  ObservationCommandDescriptors[AutomationRuleResumeCommand].result,
  ObservationCommandDescriptors[AutomationRuleRevokeCommand].result,
  ObservationCommandDescriptors[AutomationPutGrantCommand].result,
  ObservationCommandDescriptors[AutomationRevokeGrantCommand].result,
  ObservationCommandDescriptors[AutomationConfirmProposalCommand].result,
  ObservationCommandDescriptors[AutomationRejectProposalCommand].result,
  ObservationCommandDescriptors[AutomationSetPausedCommand].result,
  ObservationCommandDescriptors[GrantSourceDisclosureCommand].result,
  ObservationCommandDescriptors[RevokeSourceDisclosureCommand].result,
]);

export const ExodusCommandResult = Schema.Union([
  AuthorizationCommandResult,
  BotCommandResult,
  PersonaCommandResult,
  MainCommandResult,
  SegmentCommandResult,
  ChapterCommandResult,
  RoomCommandResult,
  ForkCommandResult,
  WorkCommandResult,
  LifecycleCommandResult,
  RichContentCommandResult,
  ObservationCommandResult,
]);
export type ExodusCommandResult = typeof ExodusCommandResult.Type;

export const CommandOutcome = makeCommandOutcomeSchema(ExodusCommandResult, CommandError);

const AuthorizationCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(AuthorizationCommandDescriptors[GrantBotProjectCommand], CommandError),
  makeCommandReceiptSchema(AuthorizationCommandDescriptors[RevokeBotProjectCommand], CommandError),
]);
const BotCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(BotCommandDescriptors[CreateBotCommand], CommandError),
  makeCommandReceiptSchema(BotCommandDescriptors[RenameBotCommand], CommandError),
  makeCommandReceiptSchema(BotCommandDescriptors[UpdateBotAvatarCommand], CommandError),
  makeCommandReceiptSchema(BotCommandDescriptors[UpdateBotDefaultModelCommand], CommandError),
  makeCommandReceiptSchema(BotCommandDescriptors[SetMainBotCommand], CommandError),
  makeCommandReceiptSchema(BotCommandDescriptors[RetryFailedBotBatchCommand], CommandError),
  makeCommandReceiptSchema(BotCommandDescriptors[SetBotSkillEnabledCommand], CommandError),
  makeCommandReceiptSchema(BotCommandDescriptors[SetBotSkillsConfigCommand], CommandError),
]);
const PersonaCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(PersonaCommandDescriptors[EditAboutMeCommand], CommandError),
  makeCommandReceiptSchema(PersonaCommandDescriptors[RevertPersonaDocumentCommand], CommandError),
  makeCommandReceiptSchema(PersonaCommandDescriptors[ResetPersonaDocumentCommand], CommandError),
]);
const MainCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(MainCommandDescriptors[MainSendCommand], CommandError),
  makeCommandReceiptSchema(MainCommandDescriptors[MainStopRunCommand], CommandError),
  makeCommandReceiptSchema(MainCommandDescriptors[MainEditQueuedItemCommand], CommandError),
  makeCommandReceiptSchema(MainCommandDescriptors[MainCancelQueuedItemCommand], CommandError),
  makeCommandReceiptSchema(MainCommandDescriptors[MainPromoteQueuedItemToSteerCommand], CommandError),
  makeCommandReceiptSchema(MainCommandDescriptors[MainResumeQueueCommand], CommandError),
  makeCommandReceiptSchema(MainCommandDescriptors[MainClearQueueCommand], CommandError),
  makeCommandReceiptSchema(MainCommandDescriptors[MainUpdateModelCommand], CommandError),
]);
const SegmentCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(SegmentCommandDescriptors[SegmentSwitchProjectCommand], CommandError),
  makeCommandReceiptSchema(SegmentCommandDescriptors[SegmentOpenNewCommand], CommandError),
  makeCommandReceiptSchema(SegmentCommandDescriptors[SegmentRestoreCommand], CommandError),
  makeCommandReceiptSchema(SegmentCommandDescriptors[SegmentRestartCommand], CommandError),
  makeCommandReceiptSchema(
    SegmentCommandDescriptors[SegmentConfirmRestartSummaryCommand],
    CommandError,
  ),
]);
const ChapterCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ChapterCommandDescriptors[ChapterCreateMarkCommand], CommandError),
  makeCommandReceiptSchema(ChapterCommandDescriptors[ChapterRenameMarkCommand], CommandError),
  makeCommandReceiptSchema(ChapterCommandDescriptors[ChapterDeleteMarkCommand], CommandError),
]);
const RoomCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomCreateCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomRenameCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomAddMemberCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomRemoveMemberCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomChangeCoordinatorCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomSetProjectCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomSendMessageCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomRetryDeliveryCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomCancelDeliveryCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomStopMemberRunCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomResumeMemberQueueCommand], CommandError),
  makeCommandReceiptSchema(RoomCommandDescriptors[RoomClearMemberQueueCommand], CommandError),
]);
const ForkCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ForkCommandDescriptors[ForkCreateNativeCommand], CommandError),
  makeCommandReceiptSchema(
    ForkCommandDescriptors[ForkCreateSummaryContinuationCommand],
    CommandError,
  ),
  makeCommandReceiptSchema(ForkCommandDescriptors[ForkUpdateModelOverrideCommand], CommandError),
  makeCommandReceiptSchema(ForkCommandDescriptors[ForkSendMessageCommand], CommandError),
  makeCommandReceiptSchema(ForkCommandDescriptors[ForkBringBackConclusionCommand], CommandError),
  makeCommandReceiptSchema(ForkCommandDescriptors[ForkStopRunCommand], CommandError),
  makeCommandReceiptSchema(ForkCommandDescriptors[ForkResumeQueueCommand], CommandError),
  makeCommandReceiptSchema(ForkCommandDescriptors[ForkClearQueueCommand], CommandError),
]);
const WorkCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(WorkCommandDescriptors[WorkStartWorkerCommand], CommandError),
  makeCommandReceiptSchema(WorkCommandDescriptors[WorkCancelCommand], CommandError),
  makeCommandReceiptSchema(WorkCommandDescriptors[WorkRetryCommand], CommandError),
  makeCommandReceiptSchema(WorkCommandDescriptors[WorkMarkUiDeliveredCommand], CommandError),
  makeCommandReceiptSchema(WorkCommandDescriptors[WorkMarkUserViewedCommand], CommandError),
  makeCommandReceiptSchema(WorkCommandDescriptors[WorkAnswerRuntimeRequestCommand], CommandError),
]);
const LifecycleCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(LifecycleCommandDescriptors[BotArchiveCommand], CommandError),
  makeCommandReceiptSchema(LifecycleCommandDescriptors[BotRestoreCommand], CommandError),
  makeCommandReceiptSchema(LifecycleCommandDescriptors[BotPermanentDeleteCommand], CommandError),
  makeCommandReceiptSchema(
    LifecycleCommandDescriptors[BotResumeDeletionCleanupCommand],
    CommandError,
  ),
]);
const RichContentCommandReceipt = makeCommandReceiptSchema(
  RichContentCommandDescriptors[RichViewActionCommand],
  CommandError,
);
const ObservationCommandReceipt = Schema.Union([
  makeCommandReceiptSchema(ObservationCommandDescriptors[ObservationSubscriptionCreateCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[ObservationSubscriptionUpdateCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[ObservationSubscriptionPauseCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[ObservationSubscriptionResumeCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[ObservationSubscriptionDeleteCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[AutomationRuleCreateCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[AutomationRuleUpdateCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[AutomationRulePauseCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[AutomationRuleResumeCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[AutomationRuleRevokeCommand], CommandError),
  makeCommandReceiptSchema(ObservationCommandDescriptors[AutomationPutGrantCommand], CommandError),
  makeCommandReceiptSchema(
    ObservationCommandDescriptors[AutomationRevokeGrantCommand],
    CommandError,
  ),
  makeCommandReceiptSchema(
    ObservationCommandDescriptors[AutomationConfirmProposalCommand],
    CommandError,
  ),
  makeCommandReceiptSchema(
    ObservationCommandDescriptors[AutomationRejectProposalCommand],
    CommandError,
  ),
  makeCommandReceiptSchema(ObservationCommandDescriptors[AutomationSetPausedCommand], CommandError),
  makeCommandReceiptSchema(
    ObservationCommandDescriptors[GrantSourceDisclosureCommand],
    CommandError,
  ),
  makeCommandReceiptSchema(
    ObservationCommandDescriptors[RevokeSourceDisclosureCommand],
    CommandError,
  ),
]);

export const CommandReceipt = Schema.Union([
  AuthorizationCommandReceipt,
  BotCommandReceipt,
  PersonaCommandReceipt,
  MainCommandReceipt,
  SegmentCommandReceipt,
  ChapterCommandReceipt,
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
  | { readonly kind: "error"; readonly error: CommandError };
export type CommandOutcomeFor<K extends ExodusCommandTag = ExodusCommandTag> = CommandOutcome<K>;
export type CommandReceipt<K extends ExodusCommandTag = ExodusCommandTag> =
  CommandReceiptByTag[K];
export type CommandReceiptFor<K extends ExodusCommandTag = ExodusCommandTag> = CommandReceipt<K>;
