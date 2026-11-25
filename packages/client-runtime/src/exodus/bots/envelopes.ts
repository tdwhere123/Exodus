import {
  CreateBotCommand,
  EXODUS_WS_METHODS,
  RenameBotCommand,
  RetryFailedBotBatchCommand,
  SetBotSkillEnabledCommand,
  SetBotSkillsConfigCommand,
  SetMainBotCommand,
  UpdateBotAvatarCommand,
  UpdateBotDefaultModelCommand,
  type BotBatchCreateItem,
  type BotBatchCreateResultCard,
  type BotId,
  type BotSkillToggle,
  type CommandEnvelope,
  type PiModelSelection,
  type RequestId,
  type SkillId,
} from "@exodus/contracts/exodus";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../../state/runtime.ts";
import { makeCommandEnvelope } from "../command.ts";

export function createBotDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:bots",
    tag: EXODUS_WS_METHODS.dispatchCommand,
  });
}

export const makeCreateBotEnvelope = (input: {
  readonly requestId: string;
  readonly name: string;
  readonly avatar?: string | null;
  readonly identityColor: string;
  readonly defaultModel?: PiModelSelection | null;
  readonly personaSeed?: string | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: CreateBotCommand,
    payload: {
      name: input.name,
      ...(input.avatar === undefined ? {} : { avatar: input.avatar }),
      identityColor: input.identityColor,
      ...(input.defaultModel === undefined ? {} : { defaultModel: input.defaultModel }),
      ...(input.personaSeed === undefined ? {} : { personaSeed: input.personaSeed }),
    },
  });

export const makeRenameBotEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly name: string;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: RenameBotCommand,
    payload: {
      botId: input.botId,
      name: input.name,
    },
  });

export const makeUpdateBotAvatarEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly avatar: string | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: UpdateBotAvatarCommand,
    payload: {
      botId: input.botId,
      avatar: input.avatar,
    },
  });

export const makeUpdateBotDefaultModelEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly defaultModel: PiModelSelection | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: UpdateBotDefaultModelCommand,
    payload: {
      botId: input.botId,
      defaultModel: input.defaultModel,
    },
  });

export const makeSetMainBotEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: SetMainBotCommand,
    payload: {
      botId: input.botId,
    },
  });

export const makeSetBotSkillEnabledEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly skillId: SkillId;
  readonly enabled: boolean;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: SetBotSkillEnabledCommand,
    payload: {
      botId: input.botId,
      skillId: input.skillId,
      enabled: input.enabled,
      actor: { kind: "user" },
    },
  });

export const makeSetBotSkillsConfigEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly skills: ReadonlyArray<BotSkillToggle>;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: SetBotSkillsConfigCommand,
    payload: {
      botId: input.botId,
      skills: [...input.skills],
      actor: { kind: "user" },
    },
  });

export const makeRetryFailedBotBatchEnvelope = (input: {
  readonly requestId: string;
  readonly batchRequestId: RequestId;
  readonly items?: ReadonlyArray<BotBatchCreateItem>;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: RetryFailedBotBatchCommand,
    payload: {
      batchRequestId: input.batchRequestId,
      ...(input.items === undefined ? {} : { items: [...input.items] }),
      actor: { kind: "user" },
    },
  });

export const makeRetryFailedBatchFromCardEnvelope = (input: {
  readonly requestId: string;
  readonly card: BotBatchCreateResultCard;
  readonly updatedFailedItems?: ReadonlyArray<BotBatchCreateItem>;
}): CommandEnvelope =>
  makeRetryFailedBotBatchEnvelope({
    requestId: input.requestId,
    batchRequestId: input.card.batchRequestId,
    ...(input.updatedFailedItems === undefined ? {} : { items: input.updatedFailedItems }),
  });
