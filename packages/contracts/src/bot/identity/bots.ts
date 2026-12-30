import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import {
  Bot,
  BotVoiceProfile,
  Conversation,
  PiModelSelection,
} from "../../protocol/identity/domain.ts";
import { SkillId } from "../../execution/binding/execution.ts";
import { BotId, EntityVersion, RequestId, Revision } from "../../protocol/identity/ids.ts";
import { ProviderInstanceId } from "../../protocol/identity/providerInstance.ts";

export const CreateBotCommand = "bot.create";
export const RenameBotCommand = "bot.rename";
export const UpdateBotAvatarCommand = "bot.updateAvatar";
export const UpdateBotDefaultModelCommand = "bot.updateDefaultModel";
export const SetBotVoiceProfileCommand = "bot.setVoiceProfile";
export const SetMainBotCommand = "bot.setMain";
export const BatchCreateBotsCommand = "bot.batchCreate";
export const RetryFailedBotBatchCommand = "bot.batchRetryFailed";
export const SetBotSkillEnabledCommand = "bot.setSkillEnabled";
export const SetBotSkillsConfigCommand = "bot.setSkillsConfig";
export const ManageSkillPackageCommand = "bot.manageSkillPackage";
export const CreateBotsToolName = "exodus_create_bots";
export const ListBotModelsToolName = "exodus_list_bot_models";
export const ManagedSkillFileToolName = "exodus_skill_file";

export const BOT_MODEL_LIST_PAGE_SIZE = 16;
export const BotModelListInput = Schema.Struct({
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
  offset: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: BOT_MODEL_LIST_PAGE_SIZE })),
  ),
});
export type BotModelListInput = typeof BotModelListInput.Type;

const SafeCanonicalModelId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(240),
  Schema.isPattern(/^[a-z\d][a-z\d_.+-]*(?:\/[a-z\d][a-z\d_.:@+-]*)+$/i),
);
export const BotModelListEffortId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(40),
  Schema.isPattern(/^[a-z\d_-]+$/i),
);
export const BotModelListEntry = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: SafeCanonicalModelId,
  allowedEfforts: Schema.Array(BotModelListEffortId).check(Schema.isMaxLength(16)),
});
export const BotModelListResult = Schema.Struct({
  models: Schema.Array(BotModelListEntry).check(Schema.isMaxLength(BOT_MODEL_LIST_PAGE_SIZE)),
  nextOffset: Schema.NullOr(NonNegativeInt),
});
export type BotModelListResult = typeof BotModelListResult.Type;

export const BotUserCommands = [
  CreateBotCommand,
  RenameBotCommand,
  UpdateBotAvatarCommand,
  UpdateBotDefaultModelCommand,
  SetBotVoiceProfileCommand,
  SetMainBotCommand,
  RetryFailedBotBatchCommand,
  SetBotSkillEnabledCommand,
  SetBotSkillsConfigCommand,
  ManageSkillPackageCommand,
] as const;

export const CreateBotPayload = strictCommandStruct({
  name: TrimmedNonEmptyString,
  avatar: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  identityColor: TrimmedNonEmptyString,
  defaultModel: Schema.optionalKey(Schema.NullOr(PiModelSelection)),
});
export type CreateBotPayload = typeof CreateBotPayload.Type;

export const SetBotVoiceProfilePayload = strictCommandStruct({
  botId: BotId,
  voiceProfile: Schema.NullOr(BotVoiceProfile),
});
export type SetBotVoiceProfilePayload = typeof SetBotVoiceProfilePayload.Type;
export { BotVoiceProfile };

export const CreateBotResult = Schema.Struct({
  bot: Bot,
  mainConversation: Conversation,
  personaSeedRevision: Schema.NullOr(Revision),
});
export type CreateBotResult = typeof CreateBotResult.Type;

export const RenameBotPayload = strictCommandStruct({
  botId: BotId,
  name: TrimmedNonEmptyString,
});
export type RenameBotPayload = typeof RenameBotPayload.Type;

export const UpdateBotAvatarPayload = strictCommandStruct({
  botId: BotId,
  avatar: Schema.NullOr(TrimmedNonEmptyString),
});
export type UpdateBotAvatarPayload = typeof UpdateBotAvatarPayload.Type;

export const UpdateBotDefaultModelPayload = strictCommandStruct({
  botId: BotId,
  defaultModel: Schema.NullOr(PiModelSelection),
});
export type UpdateBotDefaultModelPayload = typeof UpdateBotDefaultModelPayload.Type;

export const SetMainBotPayload = strictCommandStruct({
  botId: BotId,
});
export type SetMainBotPayload = typeof SetMainBotPayload.Type;

export const SetMainBotResult = Schema.Struct({
  mainBot: Bot,
  demotedBot: Schema.NullOr(Bot),
});
export type SetMainBotResult = typeof SetMainBotResult.Type;

export const BotModelReadinessReason = Schema.Literals([
  "unconfigured",
  "provider_unavailable",
  "model_unavailable",
  "effort_unavailable",
]);
export type BotModelReadinessReason = typeof BotModelReadinessReason.Type;

export const BotModelReadiness = Schema.Union([
  Schema.Struct({
    botId: BotId,
    status: Schema.Literal("ready"),
    model: PiModelSelection,
    reason: Schema.Null,
  }),
  Schema.Struct({
    botId: BotId,
    status: Schema.Literal("unready"),
    model: Schema.NullOr(PiModelSelection),
    reason: BotModelReadinessReason,
  }),
]);
export type BotModelReadiness = typeof BotModelReadiness.Type;

export const BotBatchCreateItem = Schema.Struct({
  itemKey: TrimmedNonEmptyString,
  // Per-item validation allows partial batch success and retrying failed items cleanly.
  name: Schema.String,
  avatar: Schema.optionalKey(Schema.NullOr(Schema.String)),
  identityColor: Schema.String,
  defaultModel: Schema.optionalKey(Schema.NullOr(PiModelSelection)),
});
export type BotBatchCreateItem = typeof BotBatchCreateItem.Type;

export const BatchCreateBotsPayload = Schema.Struct({
  batchRequestId: RequestId,
  items: Schema.Array(BotBatchCreateItem).check(Schema.isMinLength(1)),
  retryFailedOnly: Schema.optionalKey(Schema.Boolean),
});
export type BatchCreateBotsPayload = typeof BatchCreateBotsPayload.Type;

export const RetryFailedBotBatchPayload = strictCommandStruct({
  batchRequestId: RequestId,
  items: Schema.optionalKey(Schema.Array(BotBatchCreateItem)),
});
export type RetryFailedBotBatchPayload = typeof RetryFailedBotBatchPayload.Type;

export const BotBatchCreateItemErrorCode = Schema.Literals([
  "invalid_input",
  "persona_integrity_error",
  "conflict",
  "internal_error",
]);
export type BotBatchCreateItemErrorCode = typeof BotBatchCreateItemErrorCode.Type;

export const BotBatchCreateItemError = Schema.Struct({
  code: BotBatchCreateItemErrorCode,
  message: TrimmedNonEmptyString,
});
export type BotBatchCreateItemError = typeof BotBatchCreateItemError.Type;

export const BotBatchCreateResultItem = Schema.Union([
  Schema.Struct({
    itemKey: TrimmedNonEmptyString,
    name: TrimmedNonEmptyString,
    status: Schema.Literal("succeeded"),
    botId: BotId,
    bot: Bot,
    reusedExisting: Schema.Boolean,
  }),
  Schema.Struct({
    itemKey: TrimmedNonEmptyString,
    name: Schema.String,
    status: Schema.Literal("failed"),
    error: BotBatchCreateItemError,
  }),
]);
export type BotBatchCreateResultItem = typeof BotBatchCreateResultItem.Type;

export const BotBatchCreateResultCard = Schema.Struct({
  kind: Schema.Literal("bot_batch_create_result"),
  batchRequestId: RequestId,
  status: Schema.Literals(["succeeded", "partial_failure", "failed"]),
  canRetryFailed: Schema.Boolean,
  succeededCount: NonNegativeInt,
  failedCount: NonNegativeInt,
  items: Schema.Array(BotBatchCreateResultItem),
});
export type BotBatchCreateResultCard = typeof BotBatchCreateResultCard.Type;

/** History only needs what the result card actually presents, never a full Bot record. */
export const TimelineBotBatchResultItem = Schema.Union([
  BotBatchCreateResultItem.members[0].mapFields((fields) => ({
    ...fields,
    bot: Schema.Struct({ avatar: Schema.NullOr(TrimmedNonEmptyString) }),
    // The durable timeline has no historical command replay marker.
    reusedExisting: Schema.optionalKey(Schema.Boolean),
  })),
  BotBatchCreateResultItem.members[1],
]);
export type TimelineBotBatchResultItem = typeof TimelineBotBatchResultItem.Type;

export const TimelineBotBatchResultCard = BotBatchCreateResultCard.mapFields((fields) => ({
  ...fields,
  items: Schema.Array(TimelineBotBatchResultItem).check(Schema.isMaxLength(64)),
}));
export type TimelineBotBatchResultCard = typeof TimelineBotBatchResultCard.Type;

const skillDelegation = {
  delegatedWorkers: Schema.optionalKey(Schema.Boolean),
  automation: Schema.optionalKey(Schema.Boolean),
};
export const BotSkillConfig = Schema.Struct({
  ...skillDelegation,
  botId: BotId,
  skillId: SkillId,
  enabled: Schema.Boolean,
  version: EntityVersion,
  updatedAt: IsoDateTime,
});
export type BotSkillConfig = typeof BotSkillConfig.Type;

// Upload selected UTF-8 contents only. Relative names are package keys, never Host paths.
const skillFile = strictCommandStruct({
  path: Schema.String.check(Schema.isBetweenLength(1, 192)),
  contents: Schema.String.check(Schema.isMaxLength(32_768)),
});
export const ManagedSkillFiles = Schema.Array(skillFile).check(Schema.isBetweenLength(1, 32));
export type ManagedSkillFiles = typeof ManagedSkillFiles.Type;
const skillDigest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
export const PiPackageFiles = Schema.Array(skillFile).check(Schema.isBetweenLength(1, 96));
export type PiPackageFiles = typeof PiPackageFiles.Type;
const piComponents = Schema.Struct({
  name: TrimmedNonEmptyString,
  skills: Schema.Array(TrimmedNonEmptyString),
  references: Schema.Array(TrimmedNonEmptyString),
  prompts: Schema.Array(TrimmedNonEmptyString),
  extensions: Schema.Array(TrimmedNonEmptyString),
  hooks: Schema.Array(TrimmedNonEmptyString),
  disabledFeatures: Schema.Array(TrimmedNonEmptyString),
});

// A fresh id names each installed revision. An old grant cannot follow a replacement.
export const ManagedSkillPackage = Schema.Struct({
  skillId: SkillId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  description: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  release: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  digest: skillDigest,
  source: Schema.Literals(["local_markdown", "local_directory", "pi_package"]),
  components: Schema.optionalKey(piComponents),
  fileCount: Schema.optionalKey(PositiveInt),
  enabled: Schema.Boolean,
  supported: Schema.Boolean,
  version: EntityVersion,
  updatedAt: IsoDateTime,
});
export type ManagedSkillPackage = typeof ManagedSkillPackage.Type;

const skillSource = {
  piPackage: Schema.optionalKey(
    strictCommandStruct({
      files: PiPackageFiles,
      digest: skillDigest,
      acceptNativeHooks: Schema.Literal(true),
    }),
  ),
  document: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(32_768)),
  directory: Schema.optionalKey(
    strictCommandStruct({
      files: ManagedSkillFiles,
      digest: skillDigest,
    }),
  ),
};
export const ManageSkillPackagePayload = Schema.Union([
  strictCommandStruct({ operation: Schema.Literal("install"), ...skillSource }),
  strictCommandStruct({
    operation: Schema.Literal("upgrade"),
    skillId: SkillId,
    ...skillSource,
  }),
  strictCommandStruct({
    operation: Schema.Literals(["enable", "disable", "remove"]),
    skillId: SkillId,
  }),
]);
export type ManageSkillPackagePayload = typeof ManageSkillPackagePayload.Type;

export const SetBotSkillEnabledPayload = strictCommandStruct({
  ...skillDelegation,
  botId: BotId,
  skillId: SkillId,
  enabled: Schema.Boolean,
});
export type SetBotSkillEnabledPayload = typeof SetBotSkillEnabledPayload.Type;

export const BotSkillToggle = strictCommandStruct({
  skillId: SkillId,
  enabled: Schema.Boolean,
});
export type BotSkillToggle = typeof BotSkillToggle.Type;

export const SetBotSkillsConfigPayload = strictCommandStruct({
  botId: BotId,
  skills: Schema.Array(BotSkillToggle),
});
export type SetBotSkillsConfigPayload = typeof SetBotSkillsConfigPayload.Type;

export const BotSkillScope = Schema.Literals(["pi_global", "project"]);
export type BotSkillScope = typeof BotSkillScope.Type;

export const ShadowedBySkillInfo = Schema.Struct({
  skillId: SkillId,
  name: TrimmedNonEmptyString,
  scope: BotSkillScope,
  projectId: Schema.NullOr(ProjectId),
  path: TrimmedNonEmptyString,
});
export type ShadowedBySkillInfo = typeof ShadowedBySkillInfo.Type;

export const AvailableSkillEntry = Schema.Struct({
  skillId: SkillId,
  name: TrimmedNonEmptyString,
  scope: BotSkillScope,
  projectId: Schema.NullOr(ProjectId),
  path: TrimmedNonEmptyString,
  description: Schema.optionalKey(TrimmedNonEmptyString),
  displayName: Schema.optionalKey(TrimmedNonEmptyString),
  shortDescription: Schema.optionalKey(TrimmedNonEmptyString),
  userInvocable: Schema.optionalKey(Schema.Boolean),
  providerEnabled: Schema.Boolean,
  enabled: Schema.Boolean,
  effective: Schema.Boolean,
  shadowedBy: Schema.NullOr(ShadowedBySkillInfo),
});
export type AvailableSkillEntry = typeof AvailableSkillEntry.Type;

export function deriveBotSkillId(input: {
  readonly scope: BotSkillScope;
  readonly projectId: ProjectId | null;
  readonly path: string;
}): SkillId {
  const normalizedPath = input.path.replaceAll("\\", "/").trim();
  return input.scope === "pi_global"
    ? SkillId.make(`pi_global:${normalizedPath}`)
    : SkillId.make(`project:${input.projectId ?? ""}:${normalizedPath}`);
}

export const BotCommandDescriptors = {
  [CreateBotCommand]: defineCommandDescriptor({
    command: CreateBotCommand,
    precondition: {},
    payload: CreateBotPayload,
    result: CreateBotResult,
  }),
  [RenameBotCommand]: defineCommandDescriptor({
    command: RenameBotCommand,
    precondition: { expectedVersion: EntityVersion },
    payload: RenameBotPayload,
    result: Bot,
  }),
  [UpdateBotAvatarCommand]: defineCommandDescriptor({
    command: UpdateBotAvatarCommand,
    precondition: { expectedVersion: EntityVersion },
    payload: UpdateBotAvatarPayload,
    result: Bot,
  }),
  [UpdateBotDefaultModelCommand]: defineCommandDescriptor({
    command: UpdateBotDefaultModelCommand,
    precondition: { expectedVersion: EntityVersion },
    payload: UpdateBotDefaultModelPayload,
    result: Bot,
  }),
  [SetBotVoiceProfileCommand]: defineCommandDescriptor({
    command: SetBotVoiceProfileCommand,
    precondition: { expectedVersion: EntityVersion },
    payload: SetBotVoiceProfilePayload,
    result: Bot,
  }),
  [SetMainBotCommand]: defineCommandDescriptor({
    command: SetMainBotCommand,
    precondition: { expectedVersion: EntityVersion },
    payload: SetMainBotPayload,
    result: SetMainBotResult,
  }),
  [RetryFailedBotBatchCommand]: defineCommandDescriptor({
    command: RetryFailedBotBatchCommand,
    precondition: {},
    payload: RetryFailedBotBatchPayload,
    result: BotBatchCreateResultCard,
  }),
  [ManageSkillPackageCommand]: defineCommandDescriptor({
    command: ManageSkillPackageCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: ManageSkillPackagePayload,
    result: Schema.NullOr(ManagedSkillPackage),
  }),
  [SetBotSkillEnabledCommand]: defineCommandDescriptor({
    command: SetBotSkillEnabledCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: SetBotSkillEnabledPayload,
    result: BotSkillConfig,
  }),
  [SetBotSkillsConfigCommand]: defineCommandDescriptor({
    command: SetBotSkillsConfigCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: SetBotSkillsConfigPayload,
    result: Schema.Array(BotSkillConfig),
  }),
} as const;

export const BotCommand = Schema.Union([
  makeCommandEnvelopeSchema(BotCommandDescriptors[CreateBotCommand]),
  makeCommandEnvelopeSchema(BotCommandDescriptors[RenameBotCommand]),
  makeCommandEnvelopeSchema(BotCommandDescriptors[UpdateBotAvatarCommand]),
  makeCommandEnvelopeSchema(BotCommandDescriptors[UpdateBotDefaultModelCommand]),
  makeCommandEnvelopeSchema(BotCommandDescriptors[SetBotVoiceProfileCommand]),
  makeCommandEnvelopeSchema(BotCommandDescriptors[SetMainBotCommand]),
  makeCommandEnvelopeSchema(BotCommandDescriptors[RetryFailedBotBatchCommand]),
  makeCommandEnvelopeSchema(BotCommandDescriptors[ManageSkillPackageCommand]),
  makeCommandEnvelopeSchema(BotCommandDescriptors[SetBotSkillEnabledCommand]),
  makeCommandEnvelopeSchema(BotCommandDescriptors[SetBotSkillsConfigCommand]),
]);
export type BotCommand = typeof BotCommand.Type;
