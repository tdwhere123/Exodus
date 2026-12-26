import {
  CreateBotCommand,
  CreateBotPayload,
  RenameBotCommand,
  RenameBotPayload,
  RetryFailedBotBatchCommand,
  RetryFailedBotBatchPayload,
  ManageSkillPackageCommand,
  SetBotSkillEnabledCommand,
  SetBotSkillEnabledPayload,
  SetBotSkillsConfigCommand,
  SetBotSkillsConfigPayload,
  SetBotVoiceProfileCommand,
  SetBotVoiceProfilePayload,
  SetMainBotCommand,
  SetMainBotPayload,
  UpdateBotAvatarCommand,
  UpdateBotAvatarPayload,
  UpdateBotDefaultModelCommand,
  UpdateBotDefaultModelPayload,
  type BotCommand,
} from "@exodus/contracts/bot";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { CommandWrite } from "../../execution/binding/CommandAdmission.ts";
import { retryFailedBatchInTx } from "./botBatch.ts";
import { readEligibleBotBatchResultsInTx } from "./botBatchAuth.ts";
import { manageSkillPackageInTx } from "./managedSkills.ts";
import { setBotSkillEnabledInTx, setBotSkillsConfigInTx } from "./botSkills.ts";
import { persistableModelSelection } from "../readiness/botModelReadiness.ts";
import {
  createBotInTx,
  renameBotInTx,
  setMainBotInTx,
  setBotVoiceProfileInTx,
  updateBotAvatarInTx,
  updateBotDefaultModelInTx,
} from "./botStore.ts";

export type BotCommandTag = BotCommand["command"];

const decodeCreate = Schema.decodeUnknownEffect(CreateBotPayload);
const decodeRename = Schema.decodeUnknownEffect(RenameBotPayload);
const decodeUpdateAvatar = Schema.decodeUnknownEffect(UpdateBotAvatarPayload);
const decodeUpdateDefaultModel = Schema.decodeUnknownEffect(UpdateBotDefaultModelPayload);
const decodeSetVoiceProfile = Schema.decodeUnknownEffect(SetBotVoiceProfilePayload);
const decodeSetMain = Schema.decodeUnknownEffect(SetMainBotPayload);
const decodeRetryBatch = Schema.decodeUnknownEffect(RetryFailedBotBatchPayload);
const decodeSetSkillEnabled = Schema.decodeUnknownEffect(SetBotSkillEnabledPayload);
const decodeSetSkillsConfig = Schema.decodeUnknownEffect(SetBotSkillsConfigPayload);

const unavailableError = { _tag: "configuration_unavailable" as const };

function decodeBotPayload<A>(
  decode: (input: unknown) => Effect.Effect<A, Schema.SchemaError>,
  raw: unknown,
) {
  return decode(raw).pipe(Effect.mapError(() => unavailableError));
}

const applyCreateBot = Effect.fn("BotCommands.create")(function* (
  envelope: CommandEnvelope<typeof CreateBotCommand>,
) {
  const payload = yield* decodeBotPayload(decodeCreate, envelope.payload);
  const { result, changes } = yield* createBotInTx(payload);
  return { value: result, changes, effects: [] as const };
});

const applyRenameBot = Effect.fn("BotCommands.rename")(function* (
  envelope: CommandEnvelope<typeof RenameBotCommand>,
) {
  const payload = yield* decodeBotPayload(decodeRename, envelope.payload);
  const { bot, changes } = yield* renameBotInTx({
    ...payload,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: bot, changes, effects: [] as const };
});

const applyUpdateBotAvatar = Effect.fn("BotCommands.updateAvatar")(function* (
  envelope: CommandEnvelope<typeof UpdateBotAvatarCommand>,
) {
  const payload = yield* decodeBotPayload(decodeUpdateAvatar, envelope.payload);
  const { bot, changes } = yield* updateBotAvatarInTx({
    ...payload,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: bot, changes, effects: [] as const };
});

const applyUpdateBotDefaultModel = Effect.fn("BotCommands.updateDefaultModel")(function* (
  envelope: CommandEnvelope<typeof UpdateBotDefaultModelCommand>,
) {
  const payload = yield* decodeBotPayload(decodeUpdateDefaultModel, envelope.payload);
  const defaultModel =
    payload.defaultModel === null ? null : yield* persistableModelSelection(payload.defaultModel);
  const { bot, changes } = yield* updateBotDefaultModelInTx({
    ...payload,
    defaultModel,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: bot, changes, effects: [] as const };
});

const applySetVoiceProfile = Effect.fn("BotCommands.setVoiceProfile")(function* (
  envelope: CommandEnvelope<typeof SetBotVoiceProfileCommand>,
) {
  const payload = yield* decodeBotPayload(decodeSetVoiceProfile, envelope.payload);
  const { bot, changes } = yield* setBotVoiceProfileInTx({
    ...payload,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: bot, changes, effects: [] as const };
});

const applySetMainBot = Effect.fn("BotCommands.setMain")(function* (
  envelope: CommandEnvelope<typeof SetMainBotCommand>,
) {
  const payload = yield* decodeBotPayload(decodeSetMain, envelope.payload);
  const { result, changes } = yield* setMainBotInTx({
    ...payload,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: result, changes, effects: [] as const };
});

const applyRetryFailedBotBatch = Effect.fn("BotCommands.retryFailedBatch")(function* (
  envelope: CommandEnvelope<typeof RetryFailedBotBatchCommand>,
) {
  const payload = yield* decodeBotPayload(decodeRetryBatch, envelope.payload);
  const eligible = yield* readEligibleBotBatchResultsInTx({
    batchRequestId: payload.batchRequestId,
  });
  if (eligible.length === 0) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  const { card, changes } = yield* retryFailedBatchInTx(
    {
      batchRequestId: payload.batchRequestId,
      ...(payload.items === undefined ? {} : { items: payload.items }),
    },
    undefined,
  ).pipe(
    Effect.mapError((error) => (error._tag === "request_conflict" ? unavailableError : error)),
  );
  return { value: card, changes, effects: [] as const };
});

const applySetBotSkillEnabled = Effect.fn("BotCommands.setSkillEnabled")(function* (
  envelope: CommandEnvelope<typeof SetBotSkillEnabledCommand>,
) {
  const payload = yield* decodeBotPayload(decodeSetSkillEnabled, envelope.payload);
  const { config, changes } = yield* setBotSkillEnabledInTx({
    ...payload,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: config, changes, effects: [] as const };
});

const applySetBotSkillsConfig = Effect.fn("BotCommands.setSkillsConfig")(function* (
  envelope: CommandEnvelope<typeof SetBotSkillsConfigCommand>,
) {
  const payload = yield* decodeBotPayload(decodeSetSkillsConfig, envelope.payload);
  const { configs, changes } = yield* setBotSkillsConfigInTx({
    botId: payload.botId,
    skills: payload.skills,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: configs, changes, effects: [] as const };
});

export function buildBotCommandWrite<K extends BotCommandTag>(
  envelope: CommandEnvelope<K>,
): CommandWrite<K>;
export function buildBotCommandWrite(
  envelope: CommandEnvelope<BotCommandTag>,
): CommandWrite<BotCommandTag> {
  switch (envelope.command) {
    case CreateBotCommand:
      return applyCreateBot(envelope);
    case RenameBotCommand:
      return applyRenameBot(envelope);
    case UpdateBotAvatarCommand:
      return applyUpdateBotAvatar(envelope);
    case UpdateBotDefaultModelCommand:
      return applyUpdateBotDefaultModel(envelope);
    case SetBotVoiceProfileCommand:
      return applySetVoiceProfile(envelope);
    case SetMainBotCommand:
      return applySetMainBot(envelope);
    case RetryFailedBotBatchCommand:
      return applyRetryFailedBotBatch(envelope);
    case ManageSkillPackageCommand:
      return manageSkillPackageInTx(envelope);
    case SetBotSkillEnabledCommand:
      return applySetBotSkillEnabled(envelope);
    case SetBotSkillsConfigCommand:
      return applySetBotSkillsConfig(envelope);
  }
}
