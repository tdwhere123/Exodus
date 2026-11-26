import {
  CreateBotCommand,
  CreateBotPayload,
  RenameBotCommand,
  RenameBotPayload,
  RetryFailedBotBatchCommand,
  RetryFailedBotBatchPayload,
  SetBotSkillEnabledCommand,
  SetBotSkillEnabledPayload,
  SetBotSkillsConfigCommand,
  SetBotSkillsConfigPayload,
  SetMainBotCommand,
  SetMainBotPayload,
  UpdateBotAvatarCommand,
  UpdateBotAvatarPayload,
  UpdateBotDefaultModelCommand,
  UpdateBotDefaultModelPayload,
  type CommandEnvelope,
  type CommandReceipt,
  type CommandError,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CommandAdmission } from "../admission/CommandAdmission.ts";
import type { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { readRetryItems, retryFailedBatchInTx } from "./botBatch.ts";
import { setBotSkillEnabledInTx, setBotSkillsConfigInTx } from "./botSkills.ts";
import {
  createBotInTx,
  withBotSeeds,
  renameBotInTx,
  setMainBotInTx,
  updateBotAvatarInTx,
  updateBotDefaultModelInTx,
} from "./botStore.ts";

type BotCommandWrite = Parameters<CommandAdmission["Service"]["admit"]>[1];

const decodeCreate = Schema.decodeUnknownEffect(CreateBotPayload);
const decodeRename = Schema.decodeUnknownEffect(RenameBotPayload);
const decodeUpdateAvatar = Schema.decodeUnknownEffect(UpdateBotAvatarPayload);
const decodeUpdateDefaultModel = Schema.decodeUnknownEffect(UpdateBotDefaultModelPayload);
const decodeSetMain = Schema.decodeUnknownEffect(SetMainBotPayload);
const decodeRetryBatch = Schema.decodeUnknownEffect(RetryFailedBotBatchPayload);
const decodeSetSkillEnabled = Schema.decodeUnknownEffect(SetBotSkillEnabledPayload);
const decodeSetSkillsConfig = Schema.decodeUnknownEffect(SetBotSkillsConfigPayload);

const unavailableError = { _tag: "configuration_unavailable" as const };
const deniedError = { _tag: "permission_denied" as const };

function decodePayload<A>(
  decode: (input: unknown) => Effect.Effect<A, Schema.SchemaError>,
  raw: unknown,
) {
  return decode(raw).pipe(Effect.mapError(() => unavailableError));
}

function requireUserActor(actor: { readonly kind: string } | undefined) {
  return actor !== undefined && actor.kind !== "user" ? Effect.fail(deniedError) : Effect.void;
}

const createBot = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("BotCommands.create")(function* (envelope: CommandEnvelope) {
    if (envelope.expectedVersion !== null) return yield* Effect.fail(unavailableError);
    const payload = yield* decodePayload(decodeCreate, envelope.payload);
    const { result, changes } = yield* createBotInTx(payload, documents);
    return { value: result, changes, effects: [] as const };
  });

const renameBot = Effect.fn("BotCommands.rename")(function* (envelope: CommandEnvelope) {
  const payload = yield* decodePayload(decodeRename, envelope.payload);
  const { bot, changes } = yield* renameBotInTx({
    ...payload,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: bot, changes, effects: [] as const };
});

const updateAvatar = Effect.fn("BotCommands.updateAvatar")(function* (envelope: CommandEnvelope) {
  const payload = yield* decodePayload(decodeUpdateAvatar, envelope.payload);
  const { bot, changes } = yield* updateBotAvatarInTx({
    ...payload,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: bot, changes, effects: [] as const };
});

const updateDefaultModel = Effect.fn("BotCommands.updateDefaultModel")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodePayload(decodeUpdateDefaultModel, envelope.payload);
  const { bot, changes } = yield* updateBotDefaultModelInTx({
    ...payload,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: bot, changes, effects: [] as const };
});

const setMain = Effect.fn("BotCommands.setMain")(function* (envelope: CommandEnvelope) {
  const payload = yield* decodePayload(decodeSetMain, envelope.payload);
  const { result, changes } = yield* setMainBotInTx({
    ...payload,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: result, changes, effects: [] as const };
});

const retryFailedBatch = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("BotCommands.retryFailedBatch")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodePayload(decodeRetryBatch, envelope.payload);
    yield* requireUserActor(payload.actor);
    const { card, changes } = yield* retryFailedBatchInTx(
      {
        batchRequestId: payload.batchRequestId,
        ...(payload.items === undefined ? {} : { items: payload.items }),
      },
      documents,
      undefined,
    ).pipe(
      Effect.mapError((error) => (error._tag === "request_conflict" ? unavailableError : error)),
    );
    return { value: card, changes, effects: [] as const };
  });

const setSkillEnabled = Effect.fn("BotCommands.setSkillEnabled")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodePayload(decodeSetSkillEnabled, envelope.payload);
  yield* requireUserActor(payload.actor);
  const { config, changes } = yield* setBotSkillEnabledInTx({
    botId: payload.botId,
    skillId: payload.skillId,
    enabled: payload.enabled,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: config, changes, effects: [] as const };
});

const setSkillsConfig = Effect.fn("BotCommands.setSkillsConfig")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodePayload(decodeSetSkillsConfig, envelope.payload);
  yield* requireUserActor(payload.actor);
  const { configs, changes } = yield* setBotSkillsConfigInTx({
    botId: payload.botId,
    skills: payload.skills,
    expectedVersion: envelope.expectedVersion,
  });
  return { value: configs, changes, effects: [] as const };
});

export const makeBotCommandHandlers = (
  documents: PersonaDocuments["Service"],
): ReadonlyMap<string, (envelope: CommandEnvelope) => BotCommandWrite> =>
  new Map<string, (envelope: CommandEnvelope) => BotCommandWrite>([
    [CreateBotCommand, Object.assign(createBot(documents), { prepare: prepareBotCommand(documents) })],
    [RenameBotCommand, renameBot],
    [UpdateBotAvatarCommand, updateAvatar],
    [UpdateBotDefaultModelCommand, updateDefaultModel],
    [SetMainBotCommand, setMain],
    [RetryFailedBotBatchCommand, Object.assign(retryFailedBatch(documents), { prepare: prepareBotCommand(documents) })],
    [SetBotSkillEnabledCommand, setSkillEnabled],
    [SetBotSkillsConfigCommand, setSkillsConfig],
  ]);

const decodeCreateBotPayloadOption = Schema.decodeUnknownOption(CreateBotPayload);
const decodeRetryFailedBotBatchPayloadOption = Schema.decodeUnknownOption(
  RetryFailedBotBatchPayload,
);

const prepareBotCommand = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("BotCommands.prepare")(function* (
    envelope: CommandEnvelope,
    use: Effect.Effect<CommandReceipt, CommandError>,
  ) {
    if (envelope.command === CreateBotCommand) {
      const payload = decodeCreateBotPayloadOption(envelope.payload);
      if (Option.isSome(payload)) {
        return yield* withBotSeeds(documents, [payload.value], use).pipe(
          Effect.catchTags({ PersonaStorageError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
        );
      }
    }
    if (envelope.command === RetryFailedBotBatchCommand) {
      const payload = decodeRetryFailedBotBatchPayloadOption(envelope.payload);
      if (Option.isSome(payload) && (payload.value.actor === undefined || payload.value.actor.kind === "user")) {
        const { failedItems } = yield* readRetryItems(payload.value).pipe(
          Effect.mapError(() => ({ _tag: "internal_fault" } as const)),
        );
        return yield* withBotSeeds(documents, failedItems, use).pipe(
          Effect.catchTags({ PersonaStorageError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
        );
      }
    }
    return yield* use;
  });
