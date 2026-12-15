import {
  CreateBotCommand,
  RenameBotCommand,
  RetryFailedBotBatchCommand,
  ManageSkillPackageCommand,
  type ManageSkillPackagePayload,
  SetBotSkillEnabledCommand,
  SetBotSkillsConfigCommand,
  SetMainBotCommand,
  UpdateBotAvatarCommand,
  SetBotVoiceProfileCommand,
  UpdateBotDefaultModelCommand,
  type BotBatchCreateItem,
  type BotBatchCreateResultCard,
  type BotSkillToggle,
} from "@exodus/contracts/bot";
import type {
  BotId,
  BotVoiceProfile,
  PiModelSelection,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { SkillId } from "@exodus/contracts/execution";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

export const makeCreateBotEnvelope = (input: {
  readonly requestId: string;
  readonly name: string;
  readonly avatar?: string | null;
  readonly identityColor: string;
  readonly defaultModel?: PiModelSelection | null;
}): CommandEnvelope<typeof CreateBotCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: CreateBotCommand,
    payload: {
      name: input.name,
      ...(input.avatar === undefined ? {} : { avatar: input.avatar }),
      identityColor: input.identityColor,
      ...(input.defaultModel === undefined ? {} : { defaultModel: input.defaultModel }),
    },
  });

export const makeRenameBotEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: number;
  readonly botId: BotId;
  readonly name: string;
}): CommandEnvelope<typeof RenameBotCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: RenameBotCommand,
    payload: {
      botId: input.botId,
      name: input.name,
    },
  });

export const makeUpdateBotAvatarEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: number;
  readonly botId: BotId;
  readonly avatar: string | null;
}): CommandEnvelope<typeof UpdateBotAvatarCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: UpdateBotAvatarCommand,
    payload: {
      botId: input.botId,
      avatar: input.avatar,
    },
  });

export const makeUpdateBotDefaultModelEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: number;
  readonly botId: BotId;
  readonly defaultModel: PiModelSelection | null;
}): CommandEnvelope<typeof UpdateBotDefaultModelCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: UpdateBotDefaultModelCommand,
    payload: {
      botId: input.botId,
      defaultModel: input.defaultModel,
    },
  });

export const makeSetBotVoiceProfileEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: number;
  readonly botId: BotId;
  readonly voiceProfile: BotVoiceProfile | null;
}): CommandEnvelope<typeof SetBotVoiceProfileCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: SetBotVoiceProfileCommand,
    payload: {
      botId: input.botId,
      voiceProfile: input.voiceProfile,
    },
  });

export const makeSetMainBotEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: number;
  readonly botId: BotId;
}): CommandEnvelope<typeof SetMainBotCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: SetMainBotCommand,
    payload: {
      botId: input.botId,
    },
  });

export const makeManageSkillPackageEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: number | null;
  readonly payload: ManageSkillPackagePayload;
}): CommandEnvelope<typeof ManageSkillPackageCommand> =>
  makeCommandEnvelope({ ...input, command: ManageSkillPackageCommand });

export const makeSetBotSkillEnabledEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly skillId: SkillId;
  readonly enabled: boolean;
  readonly delegatedWorkers?: boolean;
  readonly automation?: boolean;
}): CommandEnvelope<typeof SetBotSkillEnabledCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: SetBotSkillEnabledCommand,
    payload: {
      botId: input.botId,
      skillId: input.skillId,
      enabled: input.enabled,
      ...(input.delegatedWorkers === undefined ? {} : { delegatedWorkers: input.delegatedWorkers }),
      ...(input.automation === undefined ? {} : { automation: input.automation }),
    },
  });

export const makeSetBotSkillsConfigEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly skills: ReadonlyArray<BotSkillToggle>;
}): CommandEnvelope<typeof SetBotSkillsConfigCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: SetBotSkillsConfigCommand,
    payload: {
      botId: input.botId,
      skills: [...input.skills],
    },
  });

export const makeRetryFailedBotBatchEnvelope = (input: {
  readonly requestId: string;
  readonly batchRequestId: RequestId;
  readonly items?: ReadonlyArray<BotBatchCreateItem>;
}): CommandEnvelope<typeof RetryFailedBotBatchCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: RetryFailedBotBatchCommand,
    payload: {
      batchRequestId: input.batchRequestId,
      ...(input.items === undefined ? {} : { items: [...input.items] }),
    },
  });

export const makeRetryFailedBatchFromCardEnvelope = (input: {
  readonly requestId: string;
  readonly card: Pick<BotBatchCreateResultCard, "batchRequestId">;
  readonly updatedFailedItems?: ReadonlyArray<BotBatchCreateItem>;
}): CommandEnvelope<typeof RetryFailedBotBatchCommand> =>
  makeRetryFailedBotBatchEnvelope({
    requestId: input.requestId,
    batchRequestId: input.card.batchRequestId,
    ...(input.updatedFailedItems === undefined ? {} : { items: input.updatedFailedItems }),
  });
