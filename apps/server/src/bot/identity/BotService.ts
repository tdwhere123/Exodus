import { readBotSkillCatalog, type SkillCatalogFreshness } from "@exodus/shared/exodusSkills";
import * as Clock from "effect/Clock";
import {
  EventId,
  type ProjectId,
  type Bot,
  type BotId,
  type EntityVersion,
  type PiModelSelection,
  type RequestId,
  type SourceId,
} from "@exodus/contracts/protocol/identity";
import type {
  AvailableSkillEntry,
  BotBatchCreateItem,
  BotBatchCreateResultCard,
  BotModelListInput,
  BotModelListResult,
  BotModelReadiness,
  BotSkillConfig,
  BotSkillToggle,
  CreateBotResult,
  SetMainBotResult,
} from "@exodus/contracts/bot";
import type { CommandError } from "@exodus/contracts/protocol/command";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { SkillId } from "@exodus/contracts/execution";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { persistableModelSelection } from "../readiness/botModelReadiness.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import type { ToolExecutionCredential } from "../../source/reader/personaAccess.ts";
import { PersonaDocuments } from "../persona/storage/PersonaDocuments.ts";
import { executeBatchCreateInTx, readRetryItems, retryFailedBatchInTx } from "./botBatch.ts";
import {
  authorizeBatchCreateCaller,
  authorizeBotModelCatalog,
  requireBatchExecutionCaller,
} from "./botBatchAuth.ts";
import { listBotBatchModels } from "./botBatchConfiguration.ts";
import {
  evaluateBotModelReadiness,
  evaluateBotsModelReadiness,
} from "../readiness/botModelReadiness.ts";
import {
  readBotSkillInputs,
  resolveBotSkills,
  setBotSkillEnabledInTx,
  setBotSkillsConfigInTx,
  type DiscoveredBotSkill,
} from "./botSkills.ts";
import {
  createBotInTx,
  withBotSeeds,
  listAllBots,
  readBotById,
  renameBotInTx,
  setMainBotInTx,
  updateBotAvatarInTx,
  updateBotDefaultModelInTx,
} from "./botStore.ts";

export class BotService extends Context.Service<
  BotService,
  {
    readonly createBot: (input: {
      readonly name: string;
      readonly avatar?: string | null;
      readonly identityColor: string;
      readonly defaultModel?: PiModelSelection | null;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<CreateBotResult, CommandError>;
    readonly renameBot: (input: {
      readonly botId: BotId;
      readonly name: string;
      readonly expectedVersion?: EntityVersion | null;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<Bot, CommandError>;
    readonly updateAvatar: (input: {
      readonly botId: BotId;
      readonly avatar: string | null;
      readonly expectedVersion?: EntityVersion | null;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<Bot, CommandError>;
    readonly updateDefaultModel: (input: {
      readonly botId: BotId;
      readonly defaultModel: PiModelSelection | null;
      readonly expectedVersion?: EntityVersion | null;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<Bot, CommandError>;
    readonly setMainBot: (input: {
      readonly botId: BotId;
      readonly expectedVersion?: EntityVersion | null;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<SetMainBotResult, CommandError>;
    readonly listBotModels: (
      input: BotModelListInput,
      credential: ToolExecutionCredential,
    ) => Effect.Effect<BotModelListResult, CommandError>;
    readonly batchCreateBots: (input: {
      readonly batchRequestId: RequestId;
      readonly credential: ToolExecutionCredential;
      readonly sourceRef: SourceId | null | undefined;
      readonly items: ReadonlyArray<BotBatchCreateItem>;
      readonly retryFailedOnly?: boolean;
    }) => Effect.Effect<BotBatchCreateResultCard, CommandError>;
    readonly retryFailedBatch: (input: {
      readonly batchRequestId: RequestId;
      readonly items?: ReadonlyArray<BotBatchCreateItem>;
    }) => Effect.Effect<BotBatchCreateResultCard, CommandError>;
    readonly setSkillEnabled: (input: {
      readonly botId: BotId;
      readonly skillId: SkillId;
      readonly enabled: boolean;
      readonly expectedVersion?: EntityVersion | null;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<BotSkillConfig, CommandError>;
    readonly setSkillsConfig: (input: {
      readonly botId: BotId;
      readonly skills: ReadonlyArray<BotSkillToggle>;
      readonly expectedVersion?: EntityVersion | null;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<ReadonlyArray<BotSkillConfig>, CommandError>;
    readonly getModelReadiness: (
      botId: BotId,
      cwd?: string | null,
    ) => Effect.Effect<BotModelReadiness, CommandError>;
    readonly listModelReadiness: (
      cwd?: string | null,
    ) => Effect.Effect<ReadonlyArray<BotModelReadiness>, CommandError>;
    readonly listAvailableSkills: (input: {
      readonly botId: BotId;
      readonly projectId: ProjectId | null;
      readonly cwd?: string | null;
      readonly discovered?: ReadonlyArray<DiscoveredBotSkill>;
    }) => Effect.Effect<
      {
        readonly freshness: SkillCatalogFreshness;
        readonly entries: ReadonlyArray<AvailableSkillEntry>;
        readonly allowedSkillIds: ReadonlyArray<SkillId>;
      },
      CommandError
    >;
  }
>()("@exodus/server/bot/identity/BotService") {}

function mapSqlError(error: CommandError | SqlError): CommandError {
  return typeof error === "object" && error !== null && "_tag" in error && error._tag === "SqlError"
    ? ({ _tag: "internal_fault" } as const)
    : (error as CommandError);
}

function makeCommitWrite(sql: SqlClient.SqlClient, events: OrchestrationEventStore["Service"]) {
  return <A, E extends CommandError>(
    requestId: RequestId | null,
    runWrite: Effect.Effect<
      { readonly value: A; readonly changes: ReadonlyArray<DomainProjectionChange> },
      E | SqlError,
      SqlClient.SqlClient
    >,
    seeds?: {
      readonly documents: PersonaDocuments["Service"] | undefined;
      readonly items: Parameters<typeof withBotSeeds>[1];
    },
  ): Effect.Effect<A, CommandError> => {
    const commit = Effect.uninterruptibleMask((restore) =>
      sql
        .withTransaction(
          restore(
            Effect.gen(function* () {
              const committed = yield* runWrite;
              if (committed.changes.length > 0) {
                const occurredAt = DateTime.formatIso(yield* DateTime.now);
                yield* events
                  .appendExodusEvents(
                    committed.changes.map((change) => ({
                      eventId: EventId.make(uuidV4Unsafe()),
                      requestId,
                      occurredAt,
                      change,
                    })),
                  )
                  .pipe(Effect.mapError(() => ({ _tag: "internal_fault" as const })));
              }
              return committed;
            }),
          ),
        )
        .pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.tap(({ changes }) =>
            changes.length > 0 ? events.notifyExodusCommitted : Effect.void,
          ),
          Effect.map(({ value }) => value),
          Effect.mapError(mapSqlError),
        ),
    );
    if (seeds === undefined) return commit;
    return withBotSeeds(seeds.documents, seeds.items, commit).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catchTags({
        PersonaStorageError: () => Effect.fail({ _tag: "internal_fault" } as const),
      }),
    );
  };
}

function makeReadOps(
  sql: SqlClient.SqlClient,
  providerRegistry: ProviderRegistry["Service"] | undefined,
): Pick<BotService["Service"], "getModelReadiness" | "listModelReadiness" | "listAvailableSkills"> {
  const readProviders = () =>
    providerRegistry === undefined ? Effect.succeed([]) : providerRegistry.getProviders;
  const runRead = <A, E extends CommandError>(
    effect: Effect.Effect<A, E | SqlError, SqlClient.SqlClient>,
  ) =>
    sql
      .withTransaction(effect)
      .pipe(
        NodeSqliteClient.readOnly,
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(mapSqlError),
      );

  const getModelReadiness: BotService["Service"]["getModelReadiness"] = Effect.fn(
    "BotService.getModelReadiness",
  )(function* (botId, cwd) {
    const bot = yield* runRead(readBotById(botId));
    if (bot === undefined || bot.lifecycle === "deleting" || bot.lifecycle === "deleted") {
      return yield* Effect.fail({ _tag: "target_invalidated" as const });
    }
    return evaluateBotModelReadiness(bot, yield* readProviders(), cwd);
  });

  const listModelReadiness: BotService["Service"]["listModelReadiness"] = Effect.fn(
    "BotService.listModelReadiness",
  )(function* (cwd) {
    const bots = yield* runRead(listAllBots());
    return evaluateBotsModelReadiness(bots, yield* readProviders(), cwd);
  });

  const listAvailableSkills: BotService["Service"]["listAvailableSkills"] = Effect.fn(
    "BotService.listAvailableSkills",
  )(function* (input) {
    const { instanceId, skillInputs } = yield* runRead(
      Effect.gen(function* () {
        const bot = yield* readBotById(input.botId);
        if (bot === undefined || bot.lifecycle === "deleting" || bot.lifecycle === "deleted") {
          return yield* Effect.fail({ _tag: "target_invalidated" as const });
        }
        return {
          instanceId: bot.defaultModel?.instanceId,
          skillInputs: yield* readBotSkillInputs(input.botId, true),
        };
      }),
    );
    const catalog =
      input.discovered === undefined
        ? readBotSkillCatalog(
            (yield* readProviders()).find((provider) => provider.instanceId === instanceId),
            input.projectId,
            input.cwd,
            yield* Clock.currentTimeMillis,
          )
        : {
            discovered: input.discovered,
            freshness: input.discovered.length ? ("fresh" as const) : ("valid_empty" as const),
          };
    const ready = catalog.freshness === "fresh" || catalog.freshness === "valid_empty";
    return {
      freshness: ready && skillInputs.managed.length ? ("fresh" as const) : catalog.freshness,
      ...resolveBotSkills({
        discovered: catalog.discovered,
        configs: skillInputs.configs,
        managed: ready ? skillInputs.managed : [],
        targetProjectId: input.projectId,
      }),
    };
  });

  return { getModelReadiness, listModelReadiness, listAvailableSkills };
}

function makeCrudOps(
  commitWrite: ReturnType<typeof makeCommitWrite>,
  documents: PersonaDocuments["Service"] | undefined,
): Pick<
  BotService["Service"],
  "createBot" | "renameBot" | "updateAvatar" | "updateDefaultModel" | "setMainBot"
> {
  return {
    createBot: Effect.fn("BotService.createBot")(function* (input) {
      const defaultModel =
        input.defaultModel == null
          ? (input.defaultModel ?? null)
          : yield* persistableModelSelection(input.defaultModel);
      return yield* commitWrite(
        input.requestId ?? null,
        createBotInTx({ ...input, defaultModel }, documents).pipe(
          Effect.map(({ result, changes }) => ({ value: result, changes })),
        ),
        { documents, items: [{}] },
      );
    }),
    renameBot: Effect.fn("BotService.renameBot")((input) =>
      commitWrite(
        input.requestId ?? null,
        renameBotInTx({
          botId: input.botId,
          name: input.name,
          expectedVersion: input.expectedVersion ?? null,
        }).pipe(Effect.map(({ bot, changes }) => ({ value: bot, changes }))),
      ),
    ),
    updateAvatar: Effect.fn("BotService.updateAvatar")((input) =>
      commitWrite(
        input.requestId ?? null,
        updateBotAvatarInTx({
          botId: input.botId,
          avatar: input.avatar,
          expectedVersion: input.expectedVersion ?? null,
        }).pipe(Effect.map(({ bot, changes }) => ({ value: bot, changes }))),
      ),
    ),
    updateDefaultModel: Effect.fn("BotService.updateDefaultModel")(function* (input) {
      const defaultModel =
        input.defaultModel === null ? null : yield* persistableModelSelection(input.defaultModel);
      return yield* commitWrite(
        input.requestId ?? null,
        updateBotDefaultModelInTx({
          botId: input.botId,
          defaultModel,
          expectedVersion: input.expectedVersion ?? null,
        }).pipe(Effect.map(({ bot, changes }) => ({ value: bot, changes }))),
      );
    }),
    setMainBot: Effect.fn("BotService.setMainBot")((input) =>
      commitWrite(
        input.requestId ?? null,
        setMainBotInTx({
          botId: input.botId,
          expectedVersion: input.expectedVersion ?? null,
        }).pipe(Effect.map(({ result, changes }) => ({ value: result, changes }))),
      ),
    ),
  };
}

function makeBatchOps(
  sql: SqlClient.SqlClient,
  commitWrite: ReturnType<typeof makeCommitWrite>,
  documents: PersonaDocuments["Service"] | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
  providerRegistry: ProviderRegistry["Service"] | undefined,
): Pick<BotService["Service"], "batchCreateBots" | "retryFailedBatch" | "listBotModels"> {
  return {
    listBotModels: Effect.fn("BotService.listBotModels")(function* (input, credential) {
      if (authorization === undefined)
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      const check = authorizeBotModelCatalog(authorization, credential);
      yield* sql
        .withTransaction(check)
        .pipe(
          NodeSqliteClient.readOnly,
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(mapSqlError),
        );
      const providers = providerRegistry === undefined ? [] : yield* providerRegistry.getProviders;
      return listBotBatchModels(input, providers);
    }),
    batchCreateBots: Effect.fn("BotService.batchCreateBots")(function* (input) {
      if (input.sourceRef == null || authorization === undefined) {
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      }
      const sourceRef = input.sourceRef;
      const caller = yield* requireBatchExecutionCaller(authorization, input.credential);
      yield* authorizeBatchCreateCaller(caller, sourceRef, authorization).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(mapSqlError),
      );
      return yield* commitWrite(
        input.batchRequestId,
        Effect.gen(function* () {
          const caller = yield* requireBatchExecutionCaller(authorization, input.credential);
          const { card, changes } = yield* executeBatchCreateInTx(
            {
              batchRequestId: input.batchRequestId,
              initiator: { kind: "bot", caller, sourceRef },
              items: input.items,
              ...(input.retryFailedOnly === undefined
                ? {}
                : { retryFailedOnly: input.retryFailedOnly }),
            },
            documents,
            authorization,
            providerRegistry,
          );
          return { value: card, changes };
        }),
        { documents, items: input.items },
      );
    }),
    retryFailedBatch: Effect.fn("BotService.retryFailedBatch")(function* (input) {
      const { failedItems } = yield* readRetryItems(input).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(mapSqlError),
      );
      return yield* commitWrite(
        input.batchRequestId,
        Effect.gen(function* () {
          const { card, changes } = yield* retryFailedBatchInTx(
            {
              batchRequestId: input.batchRequestId,
              ...(input.items === undefined ? {} : { items: input.items }),
            },
            documents,
            authorization,
            providerRegistry,
          );
          return { value: card, changes };
        }),
        { documents, items: failedItems },
      );
    }),
  };
}

function makeSkillOps(
  commitWrite: ReturnType<typeof makeCommitWrite>,
): Pick<BotService["Service"], "setSkillEnabled" | "setSkillsConfig"> {
  return {
    setSkillEnabled: Effect.fn("BotService.setSkillEnabled")((input) =>
      commitWrite(
        input.requestId ?? null,
        Effect.gen(function* () {
          const { config, changes } = yield* setBotSkillEnabledInTx({
            botId: input.botId,
            skillId: input.skillId,
            enabled: input.enabled,
            expectedVersion: input.expectedVersion ?? null,
          });
          return { value: config, changes };
        }),
      ),
    ),
    setSkillsConfig: Effect.fn("BotService.setSkillsConfig")((input) =>
      commitWrite(
        input.requestId ?? null,
        Effect.gen(function* () {
          const { configs, changes } = yield* setBotSkillsConfigInTx({
            botId: input.botId,
            skills: input.skills,
            expectedVersion: input.expectedVersion ?? null,
          });
          return { value: configs, changes };
        }),
      ),
    ),
  };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const documents = Option.getOrUndefined(yield* Effect.serviceOption(PersonaDocuments));
  const authorization = Option.getOrUndefined(yield* Effect.serviceOption(SourceAuthorization));
  const providerRegistry = Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry));
  const commitWrite = makeCommitWrite(sql, events);
  return BotService.of({
    ...makeCrudOps(commitWrite, documents),
    ...makeBatchOps(sql, commitWrite, documents, authorization, providerRegistry),
    ...makeSkillOps(commitWrite),
    ...makeReadOps(sql, providerRegistry),
  });
});

export const layer = Layer.effect(BotService, make);
