import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, type ServerProvider } from "@exodus/contracts/host";
import {
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  BindingId,
  ConversationId,
  EntityVersion,
  RequestId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND, SkillId } from "@exodus/contracts/execution";
import {
  BotUserCommands,
  CreateBotCommand,
  CreateBotsToolName,
  RenameBotCommand,
  RetryFailedBotBatchCommand,
  ManageSkillPackageCommand,
  SetBotSkillEnabledCommand,
  SetBotSkillsConfigCommand,
  SetMainBotCommand,
  UpdateBotAvatarCommand,
  UpdateBotDefaultModelCommand,
  deriveBotSkillId,
  type BotBatchCreateResultCard,
  type CreateBotResult,
  type SetMainBotResult,
} from "@exodus/contracts/bot";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  AuthSettingsWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  type ExecutionCallerContext,
} from "@exodus/contracts/access";
import * as HostProcess from "@exodus/shared/HostProcess";
import { managedSkillDigest } from "@exodus/shared/exodusSkills";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import {
  resolveFrozenExecutionSkills,
  makeManagedSkillFiles,
  readManagedSkillFile,
} from "../../../src/execution/binding/skillResolution.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as ManagedProjectFolders from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import {
  CommandHandlers,
  layerCommandHandlers,
  makeCommandDispatch,
} from "../../../src/composition/runtime/CommandDispatch.ts";
import {
  caller,
  grantProject,
  insertBinding,
  insertConversation,
  persistUserMessageSource,
  layerAccessPorts,
  operatorPrincipal,
  projectA,
  projectB,
} from "../../access/session/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { makeProjectionSubscription } from "../../../src/transport/ws/streams/ProjectionStream.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import * as BotService from "../../../src/bot/identity/BotService.ts";
import { resolveBotSkills } from "../../../src/bot/identity/botSkills.ts";
import { readTimelineBotBatchCards } from "../../../src/bot/identity/botBatchRead.ts";
import { mainMessageSourceId } from "../../../src/source/reader/mainMessageSources.ts";

const piInstance = ProviderInstanceId.make("pi");
const readyModel = {
  instanceId: piInstance,
  model: "anthropic/claude-sonnet",
  effort: "high",
} as const;

const seedBatchExecution = Effect.fn("BotTest.seedBatchExecution")(function* (
  caller: ExecutionCallerContext,
) {
  const runId = RunId.make(`run:${caller.threadId}`);
  yield* seedExecutionRun({
    caller,
    runId,
    ordinal: 1,
    cwd: "/fixture",
    modelSelection: readyModel,
    allowedToolIds: [CreateBotsToolName],
  });
  return {
    threadId: caller.threadId,
    providerInstanceId: piInstance,
    execution: { runId, bindingId: caller.bindingId, bindingGeneration: caller.generation },
  };
});

const makePiProvider = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: piInstance,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: "2026-11-25T00:00:00.000Z",
  models: [
    { slug: "default", name: "Pi default", isCustom: false, capabilities: null },
    {
      slug: "anthropic/claude-sonnet",
      name: "Claude Sonnet",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "thinking",
            label: "Thinking",
            type: "select",
            role: "reasoning",
            options: [
              { id: "off", label: "Off" },
              { id: "high", label: "High" },
            ],
          },
        ],
      },
    },
  ],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const makeTestLayer = (
  initialProviders: ReadonlyArray<ServerProvider> = [makePiProvider()],
  existingStateDir?: string,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir =
        existingStateDir ?? (yield* fs.makeTempDirectoryScoped({ prefix: "exodus-bots-test-" }));
      const providersRef = yield* Ref.make(initialProviders);
      const registryLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Ref.get(providersRef),
        getProvidersAfterFirstCheck: () => Ref.get(providersRef),
        refresh: () => Ref.get(providersRef),
        refreshInstance: () => Ref.get(providersRef),
        reloadSecretsAndRefresh: () => Ref.get(providersRef),
        applySecretAndRefresh: () => Ref.get(providersRef),
        refreshWorkspaceSnapshot: () => Ref.get(providersRef),
        invalidateModelCaches: () => Effect.void,
        refreshModelCatalog: Effect.void,
        streamChanges: Stream.empty,
      });
      const foldersLayer = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/fixture",
      });
      const documentsLayer = PersonaDocuments.layer;
      const accessPorts = layerAccessPorts.pipe(
        Layer.provide(Layer.merge(admissionLayer, foldersLayer)),
      );
      const authLayer = Layer.merge(
        SourceAuthorization.layer.pipe(Layer.provide(accessPorts)),
        accessPorts,
      );
      const configLayer = Layer.mock(ServerConfig.ServerConfig)({
        stateDir,
        settings: DEFAULT_SERVER_SETTINGS,
      } as unknown as ServerConfig.ServerConfig["Service"]);
      const dbLayer = Sqlite.layerFromPath(path.join(stateDir, "state.sqlite"));
      return Layer.mergeAll(
        documentsLayer,
        authLayer,
        registryLayer,
        admissionLayer,
        layerCommandHandlers.pipe(Layer.provide(documentsLayer)),
        BotService.layer.pipe(
          Layer.provide(documentsLayer),
          Layer.provide(authLayer),
          Layer.provide(registryLayer),
          Layer.provide(EventStore.layer),
        ),
      ).pipe(
        Layer.provideMerge(EventStore.layer),
        Layer.provideMerge(dbLayer),
        Layer.provideMerge(configLayer),
      );
    }),
  ).pipe(Layer.provideMerge(NodeServices.layer));

const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);

const env = <K extends (typeof BotUserCommands)[number]>(
  requestId: string,
  command: K,
  payload: CommandEnvelope<K>["payload"],
  expectedVersion?: number | null,
): CommandEnvelope<K> =>
  (command === CreateBotCommand || command === RetryFailedBotBatchCommand
    ? {
        requestId: RequestId.make(requestId),
        command,
        payload,
      }
    : {
        requestId: RequestId.make(requestId),
        expectedVersion: expectedVersion == null ? null : EntityVersion.make(expectedVersion),
        command,
        payload,
      }) as CommandEnvelope<K>;

it.effect(
  "creates first Bot as Main with main conversation and empty initial persona, supports CRUD and atomic setMain",
  () =>
    Effect.gen(function* () {
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const bots = yield* BotService.BotService;
      const sql = yield* SqlClient.SqlClient;

      const firstReceipt = yield* dispatch(
        env("req:create-1", CreateBotCommand, {
          name: "Orchid",
          identityColor: "sage",
        }),
      );
      assert.equal(firstReceipt.outcome.kind, "success");
      const first = (firstReceipt.outcome as { kind: "success"; value: CreateBotResult }).value;
      assert.isTrue(first.bot.isMain);
      assert.equal(first.bot.defaultModel, null);
      assert.equal(first.mainConversation.kind, "main");
      if (first.mainConversation.kind === "main") {
        assert.equal(first.mainConversation.botId, first.bot.botId);
      }
      assert.isNull(first.personaSeedRevision);

      const initialHabits = yield* documents.readDocument({
        kind: "self_habits",
        botId: first.bot.botId,
      });
      assert.isNull(initialHabits.revision);
      assert.equal(initialHabits.content, "");
      assert.isNull(initialHabits.triggerSource);
      const initialAgreement = yield* documents.readDocument({
        kind: "self_agreement",
        botId: first.bot.botId,
      });
      assert.isNull(initialAgreement.revision);
      assert.equal(initialAgreement.content, "");

      // Binding is not eagerly created during Bot creation.
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_execution_bindings`, [
        { count: 0 },
      ]);

      const secondReceipt = yield* dispatch(
        env("req:create-2", CreateBotCommand, {
          name: "Cedar",
          avatar: "cedar.png",
          identityColor: "blue",
          defaultModel: readyModel,
        }),
      );
      assert.equal(secondReceipt.outcome.kind, "success");
      const second = (secondReceipt.outcome as { kind: "success"; value: CreateBotResult }).value;
      assert.isFalse(second.bot.isMain);
      assert.isNull(second.personaSeedRevision);
      const secondHabits = yield* documents.readDocument({
        kind: "self_habits",
        botId: second.bot.botId,
      });
      assert.isNull(secondHabits.revision);
      assert.equal(secondHabits.content, "");
      assert.isNull(secondHabits.triggerSource);

      const renamed = yield* dispatch(
        env("req:rename-2", RenameBotCommand, { botId: second.bot.botId, name: "Cedar Pro" }, 1),
      );
      assert.equal(renamed.outcome.kind, "success");
      const staleRename = yield* dispatch(
        env("req:rename-stale", RenameBotCommand, { botId: second.bot.botId, name: "Old" }, 1),
      );
      assert.deepEqual(staleRename.outcome, {
        kind: "error",
        error: { _tag: "version_conflict", expectedVersion: 1, actualVersion: 2 },
      });

      const avatarUpdated = yield* dispatch(
        env("req:avatar-2", UpdateBotAvatarCommand, { botId: second.bot.botId, avatar: null }, 2),
      );
      assert.equal(avatarUpdated.outcome.kind, "success");

      const modelUpdated = yield* dispatch(
        env(
          "req:model-1",
          UpdateBotDefaultModelCommand,
          {
            botId: first.bot.botId,
            defaultModel: { instanceId: piInstance, model: "missing/m", effort: null },
          },
          1,
        ),
      );
      assert.equal(modelUpdated.outcome.kind, "success");

      // Transfer main atomically from first -> second.
      const promoted = yield* dispatch(
        env("req:set-main-2", SetMainBotCommand, { botId: second.bot.botId }, 3),
      );
      assert.equal(promoted.outcome.kind, "success");
      const setMainVal = (promoted.outcome as { kind: "success"; value: SetMainBotResult }).value;
      assert.isTrue(setMainVal.mainBot.isMain);
      assert.equal(setMainVal.mainBot.botId, second.bot.botId);
      assert.equal(setMainVal.mainBot.version, 4);
      assert.equal(setMainVal.demotedBot?.botId, first.bot.botId);
      assert.isFalse(setMainVal.demotedBot?.isMain);
      assert.equal(setMainVal.demotedBot?.version, 3);

      // Archived target cannot become main.
      yield* sql`UPDATE exodus_bots SET lifecycle = 'archived', is_main = 0 WHERE bot_id = ${first.bot.botId}`;
      const archivedMain = yield* bots.setMainBot({ botId: first.bot.botId }).pipe(Effect.flip);
      assert.deepEqual(archivedMain, { _tag: "target_invalidated" });

      // Ensure no Bot-to-Bot private session command exists anywhere.
      const handlers = yield* CommandHandlers;
      for (const cmd of handlers.keys()) {
        assert.isFalse(cmd.includes("bot_to_bot") || cmd.includes("private_session"));
      }
      assert.isFalse(BotUserCommands.some((cmd) => cmd.includes("private")));
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "evaluates model readiness honestly without fabricating ready state and projects into snapshot",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const subscribe = yield* makeProjectionSubscription();

      const unconfigured = (yield* bots.createBot({
        name: "Unconfigured",
        identityColor: "gray",
        defaultModel: null,
      })).bot;
      const badModel = (yield* bots.createBot({
        name: "BadModel",
        identityColor: "amber",
        defaultModel: { instanceId: piInstance, model: "anthropic/absent", effort: null },
      })).bot;
      const badInstance = (yield* bots.createBot({
        name: "BadInstance",
        identityColor: "red",
        defaultModel: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "openai/gpt",
          effort: null,
        },
      })).bot;
      const defaultPlaceholder = (yield* bots.createBot({
        name: "Placeholder",
        identityColor: "teal",
        defaultModel: { instanceId: piInstance, model: "default", effort: null },
      })).bot;
      const good = (yield* bots.createBot({
        name: "Ready",
        identityColor: "green",
        defaultModel: readyModel,
      })).bot;

      assert.deepEqual(yield* bots.getModelReadiness(unconfigured.botId), {
        botId: unconfigured.botId,
        status: "unready",
        model: null,
        reason: "unconfigured",
      });
      assert.deepEqual(yield* bots.getModelReadiness(badModel.botId), {
        botId: badModel.botId,
        status: "unready",
        model: badModel.defaultModel,
        reason: "model_unavailable",
      });
      assert.deepEqual(yield* bots.getModelReadiness(badInstance.botId), {
        botId: badInstance.botId,
        status: "unready",
        model: badInstance.defaultModel,
        reason: "provider_unavailable",
      });
      assert.deepEqual(yield* bots.getModelReadiness(defaultPlaceholder.botId), {
        botId: defaultPlaceholder.botId,
        status: "unready",
        model: defaultPlaceholder.defaultModel,
        reason: "model_unavailable",
      });
      assert.deepEqual(yield* bots.getModelReadiness(good.botId), {
        botId: good.botId,
        status: "ready",
        model: readyModel,
        reason: null,
      });

      const [snapshotItem] = yield* subscribe({ after: null }).pipe(
        Stream.take(1),
        Stream.runCollect,
      );
      if (snapshotItem?.kind !== "snapshot") return yield* Effect.die("Expected snapshot");
      const readinessMap = new Map(
        (snapshotItem.snapshot.botReadiness ?? []).map((item) => [item.botId, item]),
      );
      expect(readinessMap.get(good.botId)).toEqual({
        botId: good.botId,
        status: "ready",
        model: readyModel,
        reason: null,
      });
      expect(readinessMap.get(unconfigured.botId)).toEqual({
        botId: unconfigured.botId,
        status: "unready",
        model: null,
        reason: "unconfigured",
      });
      expect(readinessMap.get(badModel.botId)).toEqual({
        botId: badModel.botId,
        status: "unready",
        model: badModel.defaultModel,
        reason: "model_unavailable",
      });
    }).pipe(
      Effect.provide(
        makeTestLayer([
          makePiProvider(),
          makePiProvider({
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
          }),
        ]),
      ),
    ),
);

it.effect(
  "enforces Main-Bot non-Worker authorization + user sourceRef on batchCreateBots and retries failed items without duplicating succeeded Bots",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const sql = yield* SqlClient.SqlClient;

      const main = yield* bots.createBot({ name: "Main", identityColor: "green" });
      const other = yield* bots.createBot({ name: "Helper", identityColor: "blue" });

      const mainThreadId = ThreadId.make("thread:main-bot");
      const workerThreadId = ThreadId.make("thread:main-worker");
      const otherThreadId = ThreadId.make("thread:other-bot");

      const mainBinding = caller({
        bindingId: BindingId.make("binding:main"),
        conversationId: main.mainConversation.conversationId,
        botId: main.bot.botId,
        kind: "bot_main",
        projectId: projectA,
        threadId: mainThreadId,
      });
      yield* insertBinding(mainBinding);
      yield* sql`
        INSERT INTO exodus_current_bindings
          (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
        VALUES (${mainBinding.bindingId}, ${mainBinding.conversationId}, ${mainBinding.botId}, 'bot_main',
          1, '2026-11-25T00:00:00.000Z')
      `;

      const workerConvId = ConversationId.make("conv:worker");
      yield* insertConversation(workerConvId, "fork", main.bot.botId, null);
      const workerBinding = caller({
        bindingId: BindingId.make("binding:worker"),
        conversationId: workerConvId,
        botId: main.bot.botId,
        kind: "ephemeral_worker",
        projectId: projectA,
        threadId: workerThreadId,
      });
      yield* insertBinding(workerBinding);

      const otherBinding = caller({
        bindingId: BindingId.make("binding:other"),
        conversationId: other.mainConversation.conversationId,
        botId: other.bot.botId,
        kind: "bot_main",
        projectId: projectA,
        threadId: otherThreadId,
      });
      yield* insertBinding(otherBinding);
      yield* grantProject("grant-main", { botId: main.bot.botId, projectId: projectA });
      yield* grantProject("grant-other", { botId: other.bot.botId, projectId: projectA });
      const mainCredential = yield* seedBatchExecution(mainBinding);
      const workerCredential = yield* seedBatchExecution(workerBinding);
      const otherCredential = yield* seedBatchExecution(otherBinding);

      const validUserSource = yield* persistUserMessageSource({
        sourceId: mainMessageSourceId(MessageId.make("msg:user-valid")),
        botId: main.bot.botId,
        threadId: mainThreadId,
        messageId: "msg:user-valid",
        ownerKind: "project",
        ownerId: projectA,
      });
      const botAuthoredSource = yield* persistUserMessageSource({
        sourceId: "source:bot-authored",
        botId: main.bot.botId,
        threadId: mainThreadId,
        messageId: "msg:bot-authored",
        createdBy: "agent",
      });
      const otherUserSource = yield* persistUserMessageSource({
        sourceId: "source:other-user",
        botId: other.bot.botId,
        threadId: otherThreadId,
        messageId: "msg:other-user",
      });

      const sampleItems = [{ itemKey: "k1", name: "Scout", identityColor: "teal" }] as const;

      // Reject non-main Bot, Worker binding, missing sourceRef, and non-user / cross-bot sourceRefs.
      for (const bad of [
        { batchRequestId: "b:non-main", credential: otherCredential, sourceRef: otherUserSource },
        { batchRequestId: "b:worker", credential: workerCredential, sourceRef: validUserSource },
        { batchRequestId: "b:missing-src", credential: mainCredential, sourceRef: null },
        { batchRequestId: "b:bot-src", credential: mainCredential, sourceRef: botAuthoredSource },
        {
          batchRequestId: "b:cross-bot-src",
          credential: mainCredential,
          sourceRef: otherUserSource,
        },
      ] as const) {
        const err = yield* bots
          .batchCreateBots({
            batchRequestId: RequestId.make(bad.batchRequestId),
            credential: bad.credential,
            sourceRef: bad.sourceRef,
            items: sampleItems,
          })
          .pipe(Effect.flip);
        assert.deepEqual(err, { _tag: "permission_denied" });
      }

      // Partial batch success: item 1 & 3 succeed, item 2 fails (empty name).
      const batchId = RequestId.make("batch:mixed");
      const firstCard = yield* bots.batchCreateBots({
        batchRequestId: batchId,
        credential: mainCredential,
        sourceRef: validUserSource,
        items: [
          { itemKey: "alpha", name: "Alpha", identityColor: "emerald" },
          { itemKey: "beta", name: "   ", identityColor: "blue" },
          { itemKey: "gamma", name: "Gamma", identityColor: "violet" },
        ],
      });
      assert.equal(firstCard.status, "partial_failure");
      assert.isTrue(firstCard.canRetryFailed);
      assert.equal(firstCard.succeededCount, 2);
      assert.equal(firstCard.failedCount, 1);
      const alphaItem = firstCard.items[0]!;
      const betaItem = firstCard.items[1]!;
      const gammaItem = firstCard.items[2]!;
      assert.equal(alphaItem.status, "succeeded");
      assert.equal(betaItem.status, "failed");
      assert.equal(gammaItem.status, "succeeded");
      if (alphaItem.status === "succeeded" && gammaItem.status === "succeeded") {
        const documents = yield* PersonaDocuments.PersonaDocuments;
        for (const createdId of [alphaItem.botId, gammaItem.botId]) {
          const habits = yield* documents.readDocument({ kind: "self_habits", botId: createdId });
          const agreement = yield* documents.readDocument({
            kind: "self_agreement",
            botId: createdId,
          });
          assert.isNull(habits.revision);
          assert.equal(habits.content, "");
          assert.isNull(habits.triggerSource);
          assert.isNull(agreement.revision);
          assert.equal(agreement.content, "");
        }
      }
      if (betaItem.status === "failed") {
        assert.equal(betaItem.error.code, "invalid_input");
      }

      const [countAfterPartial] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM exodus_bots
      `;
      assert.equal(countAfterPartial?.count, 4); // Main + Helper + Alpha + Gamma
      yield* sql`UPDATE exodus_runs SET status = 'completed'
        WHERE run_id = ${mainCredential.execution.runId}`;

      // Spoofed actor payloads MUST fail CommandEnvelope schema decode.
      assert.throws(() =>
        decodeEnvelope({
          requestId: RequestId.make("req:retry-bot-denied"),
          command: RetryFailedBotBatchCommand,
          payload: {
            batchRequestId: batchId,
            actor: { kind: "bot" },
          },
        }),
      );

      // The fixture's synthetic source clock is independent from the command's effect clock.
      // Establish an ordered, independently stored source timestamp rather than a caller claim.
      yield* sql`
        UPDATE exodus_source_refs SET updated_at = (
          SELECT strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-1 day')
          FROM exodus_bot_batches WHERE batch_request_id = ${batchId}
        ) WHERE source_id = ${validUserSource}
      `;
      const originMessageId = MessageId.make("msg:user-valid");
      const query = { conversationId: mainBinding.conversationId, messageIds: [originMessageId] };
      assert.equal(
        (yield* readTimelineBotBatchCards(query)).get(originMessageId)?.[0]?.status,
        "partial_failure",
      );
      assert.equal(
        (yield* readTimelineBotBatchCards({
          ...query,
          conversationId: otherBinding.conversationId,
        })).size,
        0,
      );
      assert.equal(
        (yield* readTimelineBotBatchCards({
          ...query,
          messageIds: [MessageId.make("msg:other-user")],
        })).size,
        0,
      );

      // Retry failed items only with fixed beta item: Alpha and Gamma are NOT duplicated!
      const retriedReceipt = yield* dispatch(
        env("req:retry-user", RetryFailedBotBatchCommand, {
          batchRequestId: batchId,
          items: [{ itemKey: "beta", name: "Beta", identityColor: "blue" }],
        }),
      );
      assert.equal(retriedReceipt.outcome.kind, "success");
      const retriedCard = (
        retriedReceipt.outcome as { kind: "success"; value: BotBatchCreateResultCard }
      ).value;
      assert.equal(retriedCard.status, "succeeded");
      assert.isFalse(retriedCard.canRetryFailed);
      assert.equal(retriedCard.succeededCount, 3);
      assert.equal(retriedCard.failedCount, 0);

      if (
        alphaItem.status === "succeeded" &&
        gammaItem.status === "succeeded" &&
        retriedCard.items[0]?.status === "succeeded" &&
        retriedCard.items[1]?.status === "succeeded" &&
        retriedCard.items[2]?.status === "succeeded"
      ) {
        assert.equal(retriedCard.items[0].botId, alphaItem.botId);
        assert.isTrue(retriedCard.items[0].reusedExisting);
        assert.isFalse(retriedCard.items[1].reusedExisting);
        assert.equal(retriedCard.items[2].botId, gammaItem.botId);
        assert.isTrue(retriedCard.items[2].reusedExisting);
      }

      const [countAfterRetry] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM exodus_bots
      `;
      assert.equal(countAfterRetry?.count, 5); // Main + Helper + Alpha + Gamma + Beta
      assert.equal(
        (yield* readTimelineBotBatchCards(query)).get(originMessageId)?.[0]?.status,
        "succeeded",
      );

      // If the source revision's relative order cannot be established, the card and retry agree.
      yield* sql`
        UPDATE exodus_source_refs SET updated_at = (
          SELECT created_at FROM exodus_bot_batches WHERE batch_request_id = ${batchId}
        ) WHERE source_id = ${validUserSource}
      `;
      assert.equal((yield* readTimelineBotBatchCards(query)).size, 0);
      const ambiguous = yield* dispatch(
        env("req:retry-ambiguous-source", RetryFailedBotBatchCommand, {
          batchRequestId: batchId,
        }),
      );
      assert.equal(ambiguous.outcome.kind, "error");

      yield* sql`
        UPDATE exodus_source_refs SET updated_at = (
          SELECT strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-1 day')
          FROM exodus_bot_batches WHERE batch_request_id = ${batchId}
        ) WHERE source_id = ${validUserSource}
      `;
      yield* sql`
        DELETE FROM exodus_bot_project_grants WHERE bot_id = ${main.bot.botId} AND project_id = ${projectA}
      `;
      assert.equal((yield* readTimelineBotBatchCards(query)).size, 0);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "enforces user-only Bot Skills config and Pi collision precedence (disabling project winner never exposes shadowed global skill)",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const events = yield* EventStore.OrchestrationEventStore;

      const bot = (yield* bots.createBot({ name: "SkillBot", identityColor: "sage" })).bot;
      const globalDeploy = deriveBotSkillId({
        scope: "pi_global",
        projectId: null,
        path: "/home/.pi/skills/deploy/SKILL.md",
      });
      const projectDeploy = deriveBotSkillId({
        scope: "project",
        projectId: projectA,
        path: "/repo-a/.agents/skills/deploy/SKILL.md",
      });
      const globalNotes = deriveBotSkillId({
        scope: "pi_global",
        projectId: null,
        path: "/home/.pi/skills/notes/SKILL.md",
      });
      const otherProjectOnly = deriveBotSkillId({
        scope: "project",
        projectId: projectB,
        path: "/repo-b/.agents/skills/other/SKILL.md",
      });

      // Intentionally place pi_global BEFORE project in discovery order to prove project-local wins regardless.
      const discovered = [
        {
          skillId: globalDeploy,
          name: "deploy",
          scope: "pi_global" as const,
          projectId: null,
          path: "/home/.pi/skills/deploy/SKILL.md",
        },
        {
          skillId: globalNotes,
          name: "notes",
          scope: "pi_global" as const,
          projectId: null,
          path: "/home/.pi/skills/notes/SKILL.md",
        },
        {
          skillId: projectDeploy,
          name: "deploy",
          scope: "project" as const,
          projectId: projectA,
          path: "/repo-a/.agents/skills/deploy/SKILL.md",
        },
        {
          skillId: otherProjectOnly,
          name: "other",
          scope: "project" as const,
          projectId: projectB,
          path: "/repo-b/.agents/skills/other/SKILL.md",
        },
      ];

      // Default: all winning skills in scope enabled, projectB excluded, globalDeploy shadowed by projectDeploy.
      const initial = yield* bots.listAvailableSkills({
        botId: bot.botId,
        projectId: projectA,
        discovered,
      });
      assert.deepEqual(initial.allowedSkillIds, [globalNotes, projectDeploy]);
      assert.deepEqual(
        initial.entries.map((entry) => ({
          skillId: entry.skillId,
          scope: entry.scope,
          enabled: entry.enabled,
          effective: entry.effective,
          shadowedById: entry.shadowedBy?.skillId ?? null,
        })),
        [
          {
            skillId: globalDeploy,
            scope: "pi_global",
            enabled: true,
            effective: false,
            shadowedById: projectDeploy,
          },
          {
            skillId: globalNotes,
            scope: "pi_global",
            enabled: true,
            effective: true,
            shadowedById: null,
          },
          {
            skillId: projectDeploy,
            scope: "project",
            enabled: true,
            effective: true,
            shadowedById: null,
          },
        ],
      );

      // Spoofed actor payloads MUST fail Schema decode before reaching Bot skill handlers.
      for (const actorKind of ["bot", "model", "system"] as const) {
        assert.throws(() =>
          decodeEnvelope({
            requestId: RequestId.make(`req:skill-deny-${actorKind}`),
            expectedVersion: null,
            command: SetBotSkillEnabledCommand,
            payload: {
              botId: bot.botId,
              skillId: projectDeploy,
              enabled: false,
              actor: { kind: actorKind },
            },
          }),
        );
      }

      // User disables winning project-local "deploy": shadowed global "deploy" MUST NOT become effective!
      const disabled = yield* dispatch(
        env("req:skill-disable", SetBotSkillEnabledCommand, {
          botId: bot.botId,
          skillId: projectDeploy,
          enabled: false,
        }),
      );
      assert.equal(disabled.outcome.kind, "success");

      const afterDisable = yield* bots.listAvailableSkills({
        botId: bot.botId,
        projectId: projectA,
        discovered,
      });
      assert.deepEqual(afterDisable.allowedSkillIds, [globalNotes]);
      assert.isFalse(
        afterDisable.entries.find((entry) => entry.skillId === globalDeploy)?.effective ?? true,
      );
      assert.isFalse(
        afterDisable.entries.find((entry) => entry.skillId === projectDeploy)?.effective ?? true,
      );

      // In a projectless session (projectId: null), no project skills exist so globalDeploy is unshadowed.
      const projectless = yield* bots.listAvailableSkills({
        botId: bot.botId,
        projectId: null,
        discovered,
      });
      assert.deepEqual(projectless.allowedSkillIds, [globalDeploy, globalNotes]);

      // Batch skills update command works for user and emits skill_config domain event.
      const batchSkills = yield* dispatch(
        env("req:skills-batch", SetBotSkillsConfigCommand, {
          botId: bot.botId,
          skills: [
            { skillId: projectDeploy, enabled: true },
            { skillId: globalNotes, enabled: false },
          ],
        }),
      );
      assert.equal(batchSkills.outcome.kind, "success");
      const afterBatch = yield* bots.listAvailableSkills({
        botId: bot.botId,
        projectId: projectA,
        discovered,
      });
      assert.deepEqual(afterBatch.allowedSkillIds, [projectDeploy]);

      // Verify same-scope discovery order collision winner also blocks shadowed sibling.
      const firstLocal = SkillId.make("project:a:first");
      const secondLocal = SkillId.make("project:a:second");
      const sameScope = resolveBotSkills({
        discovered: [
          {
            skillId: firstLocal,
            name: "lint",
            scope: "project",
            projectId: projectA,
            path: "/a/1",
          },
          {
            skillId: secondLocal,
            name: "lint",
            scope: "project",
            projectId: projectA,
            path: "/a/2",
          },
        ],
        configs: [{ skillId: firstLocal, enabled: false }],
        targetProjectId: projectA,
      });
      assert.deepEqual(sameScope.allowedSkillIds, []);
      assert.equal(sameScope.entries[1]?.shadowedBy?.skillId, firstLocal);

      // Verify skill_config domain events were emitted.
      const log = yield* events.readExodusEventsPage({
        afterSequence: 0,
        throughSequence: yield* events.latestExodusSequence,
        limit: 50,
      });
      const entities = log.map(({ event }) =>
        event.change.kind === "upsert"
          ? event.change.entity.entity
          : event.change.kind === "remove"
            ? event.change.key.entity
            : event.change.scope,
      );
      expect(entities).toContain("skill_config");
    }).pipe(Effect.provide(makeTestLayer())),
);

const settingsPrincipal = verifyHumanOperatePrincipal({
  subject: "owner",
  sessionId: "skill-settings",
  scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
});

it.effect("reopens the same Host database with one local skill and the original receipt", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-skill-reopen-" });
    const install = env("reopen", ManageSkillPackageCommand, {
      operation: "install",
      document: "---\nname: meeting-notes\ndescription: Minutes\nversion: 1.1\n---\nRead notes.",
    });
    const open = () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dispatch = yield* makeCommandDispatch(settingsPrincipal);
          const receipt = yield* dispatch(install);
          if (
            receipt.command !== ManageSkillPackageCommand ||
            receipt.outcome.kind !== "success" ||
            !receipt.outcome.value
          )
            return yield* Effect.die("Expected install");
          const subscribe = yield* makeProjectionSubscription();
          const pages = yield* subscribe({ after: null }).pipe(
            Stream.takeUntil((item) => item.kind === "snapshot" && item.last),
            Stream.runCollect,
          );
          const skills = pages.flatMap((page) =>
            page.kind === "snapshot" ? (page.snapshot.managedSkills ?? []) : [],
          );
          assert.deepEqual(skills, [receipt.outcome.value]);
          assert.equal(skills[0]?.release, "1.1");
          assert.equal(skills[0]?.enabled, false);
          return receipt;
        }).pipe(Effect.provide(makeTestLayer(undefined, stateDir))),
      );
    const first = yield* open();
    assert.deepEqual(yield* open(), first);
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.Architecture, "x64"),
  ),
);

it.effect(
  "installs local skills without grants and checks the current Bot, package bytes and version again at launch",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const helper = yield* bots.createBot({
        name: "Helper",
        identityColor: "sage",
        defaultModel: readyModel,
      });
      const botId = helper.bot.botId;
      const other = yield* bots.createBot({
        name: "Other",
        identityColor: "blue",
        defaultModel: readyModel,
      });
      const operator = yield* makeCommandDispatch(operatorPrincipal);
      const dispatch = yield* makeCommandDispatch(settingsPrincipal);
      const document =
        "---\nname: local-notes\ndescription: Notes from this host\nversion: 1.0\n---\nPrivate document body";
      const files = [
        { path: "references/notes.md", contents: "Private reference" },
        { path: "scripts/archive.py", contents: "Private script" },
      ];
      const digest = managedSkillDigest(document, files);
      const install = env("install", ManageSkillPackageCommand, {
        operation: "install",
        document,
        directory: { files, digest },
      });
      const mismatch = env("mismatch", ManageSkillPackageCommand, {
        operation: "install",
        document,
        directory: { files: [files[0]!], digest },
      });
      expect((yield* dispatch(mismatch)).outcome.kind).toBe("error");
      assert.deepEqual(yield* Effect.flip(operator(install)), { _tag: "permission_denied" });
      const received = yield* dispatch(install);
      assert.deepEqual(yield* dispatch(install), received);
      if (
        received.command !== ManageSkillPackageCommand ||
        received.outcome.kind !== "success" ||
        !received.outcome.value
      )
        return yield* Effect.die("Expected installation");
      const item = received.outcome.value;
      expect(item).toMatchObject({ source: "local_directory", digest, fileCount: 3 });
      const { skillId } = item;
      assert.equal(item.enabled, false);
      const list = (id = botId) =>
        bots.listAvailableSkills({ botId: id, projectId: null, discovered: [] });
      assert.deepEqual((yield* list()).allowedSkillIds, []);
      const grant = (requestId: string) =>
        operator(env(requestId, SetBotSkillEnabledCommand, { botId, skillId, enabled: true }));
      assert.equal((yield* grant("not-ready")).outcome.kind, "error");
      const enable = (requestId: string, version: number) =>
        dispatch(
          env(requestId, ManageSkillPackageCommand, { operation: "enable", skillId }, version),
        );
      assert.equal((yield* enable("enable", 1)).outcome.kind, "success");
      assert.deepEqual((yield* list()).allowedSkillIds, []);
      assert.equal((yield* grant("grant")).outcome.kind, "success");
      assert.deepEqual((yield* list()).allowedSkillIds, [skillId]);
      assert.deepEqual((yield* list(other.bot.botId)).allowedSkillIds, []);
      const snapshotStream = yield* makeProjectionSubscription();
      const pages = yield* snapshotStream({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "snapshot" && item.last),
        Stream.runCollect,
      );
      const page = pages.find(
        (item) => item.kind === "snapshot" && item.snapshot.managedSkills?.length,
      );
      if (page?.kind !== "snapshot") return yield* Effect.die("Expected snapshot");
      expect(page.snapshot.managedSkills).toEqual([
        { ...item, enabled: true, version: 2, updatedAt: expect.any(String) },
      ]);
      const wire = JSON.stringify(pages);
      expect(wire).not.toContain("Private document body");
      expect(wire).not.toContain("Private reference");
      expect(wire).not.toContain("Private script");
      const configs = pages.flatMap((entry) =>
        entry.kind === "snapshot" ? entry.snapshot.skillConfigs : [],
      );
      expect(configs).toContainEqual(
        expect.objectContaining({
          skillId,
          enabled: true,
          delegatedWorkers: true,
          automation: false,
        }),
      );
      const binding = caller({
        bindingId: BindingId.make("managed-grant"),
        conversationId: helper.mainConversation.conversationId,
        botId,
        kind: "bot_main",
        projectId: projectA,
        threadId: ThreadId.make("managed-thread"),
      });
      yield* insertBinding(binding);
      const snapshot = yield* seedExecutionRun({
        caller: binding,
        runId: RunId.make("managed-skill-run"),
        ordinal: 1,
        cwd: "/fixture",
        modelSelection: readyModel,
        allowedSkillIds: [skillId],
      });
      let directoryRequests = 0;
      const resolve = yield* makeManagedSkillFiles(sql).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          makeTempDirectoryScoped: (options) => {
            directoryRequests += 1;
            return fs.makeTempDirectoryScoped(options);
          },
        }),
      );
      expect(yield* resolve({ ...snapshot, allowedSkillIds: [] })).toEqual([]);
      expect(directoryRequests).toBe(0);
      const frozen = resolveFrozenExecutionSkills(
        snapshot,
        [
          {
            id: SkillId.make("native"),
            name: "unrelated",
            path: "ignored",
            enabled: true,
            projectId: null,
          },
        ],
        undefined,
        resolve,
      );
      const [file] = yield* frozen;
      if (!file) return yield* Effect.die("Expected a staged file");
      expect(directoryRequests).toBe(1);
      expect(yield* fs.readFileString(file.path)).toContain("Private document body");
      const staged = yield* fs.readFileString(file.path);
      expect(staged).toContain("references/notes.md");
      expect(staged).not.toContain("Private reference");
      expect(staged).not.toContain("Private script");
      expect(yield* fs.readDirectory((yield* Path.Path).dirname(file.path))).toHaveLength(1);
      const resource = readManagedSkillFile(sql, snapshot, digest, "references/notes.md");
      expect(yield* resource).toBe("Private reference");
      expect(yield* readManagedSkillFile(sql, snapshot, digest, "scripts/archive.py")).toBe(
        "Private script",
      );
      expect(
        yield* Effect.flip(
          readManagedSkillFile(
            sql,
            { ...snapshot, allowedSkillIds: [] },
            digest,
            "scripts/archive.py",
          ),
        ),
      ).toMatchObject({ _tag: "target_invalidated" });
      expect(
        yield* Effect.flip(
          readManagedSkillFile(sql, snapshot, digest, "references/../scripts/archive.py"),
        ),
      ).toMatchObject({ _tag: "target_invalidated" });
      yield* sql`UPDATE exodus_managed_skills SET files_json=json_set(files_json,'$[0].contents','changed') WHERE skill_id=${skillId}`;
      expect(yield* Effect.flip(resource)).toMatchObject({ _tag: "target_invalidated" });
      yield* sql`UPDATE exodus_managed_skills SET files_json=json_set(files_json,'$[0].contents','Private reference') WHERE skill_id=${skillId}`;
      expect(yield* frozen.pipe(Effect.provideService(HostProcess.Platform, "darwin"))).toEqual([
        file,
      ]);
      expect(
        yield* Effect.flip(frozen.pipe(Effect.provideService(HostProcess.Architecture, "arm64"))),
      ).toMatchObject({ _tag: "ExecutionSkillDiscoveryError" });
      const update = (requestId: string, version: number, doc: string) =>
        dispatch(
          env(
            requestId,
            ManageSkillPackageCommand,
            { operation: "upgrade", skillId, document: doc },
            version,
          ),
        );
      const updatedDocument = document.replace("1.0", "2.0");
      assert.equal((yield* update("stale", 1, updatedDocument)).outcome.kind, "error");
      assert.equal((yield* update("bad", 2, "not a skill")).outcome.kind, "error");
      assert.equal((yield* update("same", 2, document)).outcome.kind, "error");
      // Fail after the old revision and its grants have been retired in the transaction.
      yield* sql`CREATE TRIGGER reject_replacement BEFORE INSERT ON exodus_managed_skills
        BEGIN SELECT RAISE(ABORT, 'fixture: replacement unavailable'); END`;
      assert.equal(
        (yield* Effect.flip(update("rollback", 2, updatedDocument)))._tag,
        "internal_fault",
      );
      yield* sql`DROP TRIGGER reject_replacement`;
      assert.deepEqual((yield* list()).allowedSkillIds, [skillId]);
      assert.deepEqual(yield* frozen, [file]);
      expect(directoryRequests).toBe(1);
      assert.deepEqual(yield* sql`SELECT release FROM exodus_managed_skills`, [{ release: "1.0" }]);
      assert.equal(
        (yield* dispatch(
          env("disable", ManageSkillPackageCommand, { operation: "disable", skillId }, 2),
        )).outcome.kind,
        "success",
      );
      assert.equal((yield* enable("re-enable", 3)).outcome.kind, "success");
      // A reconnection may retry the old successful request; replay must not grant again.
      assert.equal((yield* grant("grant")).outcome.kind, "success");
      assert.deepEqual((yield* list()).allowedSkillIds, []);
      assert.equal((yield* Effect.flip(frozen))._tag, "ExecutionSkillDiscoveryError");
      assert.equal((yield* grant("re-grant")).outcome.kind, "success");
      expect(yield* Effect.flip(resource)).toMatchObject({ _tag: "target_invalidated" });
      const toggle = (requestId: string, version: number) =>
        operator(
          env(
            requestId,
            SetBotSkillEnabledCommand,
            {
              botId,
              skillId,
              enabled: true,
              delegatedWorkers: false,
              automation: true,
            },
            version,
          ),
        );
      expect((yield* toggle("stale-mode", 1)).outcome.kind).toBe("error");
      expect((yield* toggle("mode", 3)).outcome).toMatchObject({
        kind: "success",
        value: { delegatedWorkers: false, automation: true, version: 4 },
      });
      const updated = yield* update("upgrade", 4, updatedDocument);
      if (
        updated.command !== ManageSkillPackageCommand ||
        updated.outcome.kind !== "success" ||
        !updated.outcome.value
      )
        return yield* Effect.die("Expected upgrade");
      const next = updated.outcome.value;
      expect(next.skillId).not.toBe(skillId);
      assert.equal(next.enabled, false);
      assert.equal((yield* Effect.flip(frozen))._tag, "ExecutionSkillDiscoveryError");
      assert.equal((yield* grant("missing")).outcome.kind, "error");
      assert.equal(
        (yield* dispatch(
          env(
            "remove",
            ManageSkillPackageCommand,
            { operation: "remove", skillId: next.skillId },
            1,
          ),
        )).outcome.kind,
        "success",
      );
      assert.deepEqual((yield* list()).entries, []);
      const reinstall = yield* dispatch({ ...install, requestId: RequestId.make("reinstall") });
      if (reinstall.command !== ManageSkillPackageCommand || reinstall.outcome.kind !== "success")
        return yield* Effect.die("Expected reinstallation");
      expect(reinstall.outcome.value?.skillId).not.toBe(skillId);
      assert.deepEqual((yield* list()).allowedSkillIds, []);
    }).pipe(
      Effect.provide(makeTestLayer()),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Architecture, "x64"),
    ),
);

it.effect("allows Main Bot room_member binding with granted project user sourceRef", () =>
  Effect.gen(function* () {
    const bots = yield* BotService.BotService;
    const main = yield* bots.createBot({ name: "Main", identityColor: "green" });
    const roomConvId = ConversationId.make("conv:room-main");
    yield* insertConversation(roomConvId, "room", null, RoomId.make("room:main"));
    const roomBinding = caller({
      bindingId: BindingId.make("binding:main-room"),
      conversationId: roomConvId,
      botId: main.bot.botId,
      kind: "room_member",
      projectId: projectA,
      threadId: ThreadId.make("thread:main-room"),
    });
    yield* insertBinding(roomBinding);
    const credential = yield* seedBatchExecution(roomBinding);
    const projectUserSource = yield* persistUserMessageSource({
      sourceId: "source:room-project-user",
      botId: main.bot.botId,
      threadId: roomBinding.threadId,
      messageId: "msg:room-project-user",
      ownerKind: "project",
      ownerId: ProjectId.make(projectA),
    });

    // Without project grant, Main Bot cannot read project sourceRef.
    const deniedNoGrant = yield* bots
      .batchCreateBots({
        batchRequestId: RequestId.make("batch:room-no-grant"),
        credential,
        sourceRef: projectUserSource,
        items: [{ itemKey: "a", name: "Alpha", identityColor: "blue" }],
      })
      .pipe(Effect.flip);
    assert.deepEqual(deniedNoGrant, { _tag: "permission_denied" });

    // Once project is granted, Main Bot's non-Worker binding succeeds.
    yield* grantProject("req:grant-room-main", { botId: main.bot.botId, projectId: projectA });
    const card = yield* bots.batchCreateBots({
      batchRequestId: RequestId.make("batch:room-granted"),
      credential,
      sourceRef: projectUserSource,
      items: [{ itemKey: "a", name: "Alpha", identityColor: "blue" }],
    });
    assert.equal(card.status, "succeeded");
    assert.equal(card.succeededCount, 1);
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "admits a portrait once, replays the same request and rejects duplicate active appearances",
  () =>
    Effect.gen(function* () {
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const create = (id: string, avatar: string) =>
        dispatch(env(id, CreateBotCommand, { name: "Mira", avatar, identityColor: "sage" }));
      const first = yield* create("req:mira", "mira");
      assert.equal(first.outcome.kind, "success");
      const replay = yield* create("req:mira", "mira");
      assert.deepEqual(replay.outcome, first.outcome);
      const duplicate = yield* create("req:same", "look1:mira:0000001");
      assert.deepEqual(duplicate.outcome, {
        kind: "error",
        error: {
          _tag: "configuration_unavailable",
          message: "This Bot portrait is already in use.",
        },
      });
      const variant = yield* create("req:variant", "look1:mira:0010003");
      assert.equal(variant.outcome.kind, "success");
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_bots`, [{ count: 2 }]);
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_conversations`, [
        { count: 2 },
      ]);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "reserves the same visible appearance across portrait versions and action-only changes",
  () =>
    Effect.gen(function* () {
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const create = (id: string, avatar: string) =>
        dispatch(env(id, CreateBotCommand, { name: id, avatar, identityColor: "sage" }));
      const occupied = {
        kind: "error",
        error: {
          _tag: "configuration_unavailable",
          message: "This Bot portrait is already in use.",
        },
      } as const;

      const original = yield* create("req:v1", "look1:noah:1010012");
      assert.equal(original.outcome.kind, "success");
      const changedAction = yield* create("req:v2-action", "look2:noah:10100180000");
      assert.deepEqual(changedAction.outcome, occupied);
      const changedFrames = yield* create("req:v2-frame", "look2:noah:10100182000");
      assert.equal(changedFrames.outcome.kind, "success");
      const sameFrames = yield* create("req:v2-frame-action", "look2:noah:10100112000");
      assert.deepEqual(sameFrames.outcome, occupied);

      const expanded = yield* create("req:v2", "look2:mira:00000080000");
      assert.equal(expanded.outcome.kind, "success");
      const earlier = yield* create("req:back-to-v1", "look1:mira:0000002");
      assert.deepEqual(earlier.outcome, occupied);
      const bare = yield* create("req:bare", "mira");
      assert.deepEqual(bare.outcome, occupied);

      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_bots`, [{ count: 3 }]);
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_conversations`, [
        { count: 3 },
      ]);
    }).pipe(Effect.provide(makeTestLayer())),
);
