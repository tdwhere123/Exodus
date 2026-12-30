import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned executable at suite registration.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  BindingId,
  ConversationId,
  RequestId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  BotBatchCreateResultCard,
  BotModelListResult,
  ListBotModelsToolName,
  BotUserCommands,
  BUILT_IN_BOT_PORTRAIT_IDS,
  CreateBotsToolName,
} from "@exodus/contracts/bot";
import { BotHistoryToolNames } from "@exodus/contracts/conversation";
import type { ExplicitPiModelSelection } from "@exodus/contracts/execution";
import { type McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as SqlClient from "effect/sql/SqlClient";

import {
  McpInvocationContext,
  type McpInvocationScope,
} from "../../../src/protocol/command/McpInvocationContext.ts";
import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import { HandlersLayer } from "../../../src/transport/mcp/access/McpToolAccess.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { traceSqlRouting } from "../sqlite/SqliteRouting.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import {
  caller,
  grantProject,
  insertBinding,
  insertConversation,
  insertSource,
} from "../../access/session/Authorization.testkit.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { layer as layerExodusHandlers } from "../../../src/transport/mcp/toolkits/communication/collaboration/handlers.ts";
import { ExodusToolkit } from "../../../src/transport/mcp/toolkits/communication/collaboration/tools.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { discoverExecutionSkills } from "../../../src/execution/binding/skillResolution.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import { readContextEvidence } from "../../../src/execution/context/contextEvidence.ts";
import { initializeMcp, mcpRequest, seedExecutionRun } from "./executionHttpTestkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const modelSelection = (pi: Effect.Success<ReturnType<typeof makePiTestHarness>>) =>
  ({
    instanceId: pi.instanceId,
    model: "local-contract/baseline",
    effort: "off",
  }) satisfies ExplicitPiModelSelection;

const decodeCard = Schema.decodeUnknownSync(BotBatchCreateResultCard);
const decodeModels = Schema.decodeUnknownSync(BotModelListResult);
const outsideToken = "batch-outside-client";
const outsideScope: McpInvocationScope = {
  environmentId: EnvironmentId.make("batch-test"),
  capabilities: new Set(["orchestration"]),
  requestNamespace: "outside",
  issuedAt: 1,
  thread: undefined,
  client: { sessionId: "outside", label: "Outside client", access: "full-access" },
};

const mcp = Effect.fn("BotBatchTest.mcp")(function* (
  config: McpProviderSessionConfig,
  session: string,
  method: string,
  params: object,
  exposure?: "deferred",
) {
  const response = yield* mcpRequest(config, method, params, session, exposure);
  expect(response.status).toBe(200);
  const body = yield* Effect.promise(() => response.text());
  type Reply = {
    readonly id?: number;
    readonly result?: {
      readonly tools?: ReadonlyArray<{ readonly name: string }>;
      readonly structuredContent?: unknown;
      readonly isError?: boolean;
      readonly content?: ReadonlyArray<{ readonly text?: string }>;
    };
    readonly error?: unknown;
  };
  if (body.trimStart().startsWith("{")) return JSON.parse(body) as Reply;
  const reply = body
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)) as Reply)
    .find(({ id }) => id === 1);
  if (reply === undefined) return yield* Effect.die(`MCP ${method} returned no reply: ${body}`);
  return reply;
});

const listTools = (config: McpProviderSessionConfig, session: string) =>
  mcp(config, session, "tools/list", {}).pipe(
    Effect.map((response) => {
      expect(response.result?.tools).toBeDefined();
      return response.result?.tools?.map((tool) => tool.name) ?? [];
    }),
  );

const callTool = (config: McpProviderSessionConfig, session: string, args: object) =>
  mcp(config, session, "tools/call", { name: CreateBotsToolName, arguments: args });

const callModelList = (config: McpProviderSessionConfig, session: string, args: object) =>
  mcp(config, session, "tools/call", { name: ListBotModelsToolName, arguments: args });

const searchForBatchTool = (config: McpProviderSessionConfig, session: string) =>
  mcp(
    config,
    session,
    "tools/call",
    { name: "tool_search", arguments: { query: CreateBotsToolName } },
    "deferred",
  ).pipe(
    Effect.map((response) => {
      expect(response.result?.isError, JSON.stringify(response)).not.toBe(true);
      expect(response.error).toBeUndefined();
      return response.result?.structuredContent;
    }),
  );

const awaitRun = Effect.fn("BotBatchTest.awaitRun")(function* (
  threadId: ThreadId,
  messageId: string,
  status: "queued" | "completed" | "interrupted",
) {
  const result = yield* (yield* EventSinkV2)
    .stream({ bounded: true, threadId, afterSequence: 0 })
    .pipe(
      Stream.filterMap(({ event }) =>
        (event.type === "run.created" || event.type === "run.updated") &&
        event.payload.userMessageId === messageId &&
        event.payload.status === status
          ? Result.succeed(event.payload)
          : Result.failVoid,
      ),
      Stream.runHead,
      Effect.timeoutOrElse({
        duration: "15 seconds",
        orElse: () => Effect.die(`Main message ${messageId} did not reach ${status}`),
      }),
    );
  return Option.getOrThrow(result);
});

const issueMcp = Effect.fn("BotBatchTest.issueMcp")(function* (
  instanceId: ExplicitPiModelSelection["instanceId"],
  binding: {
    readonly threadId: ThreadId;
    readonly bindingId: BindingId;
    readonly bindingGeneration: number;
  },
  runId: RunId,
) {
  const registry = yield* McpSessionRegistry;
  const issued = yield* registry.issue({
    threadId: binding.threadId,
    providerInstanceId: instanceId,
    execution: {
      runId,
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
    },
  });
  const scope = yield* registry.resolve(issued.config.authorizationHeader.slice("Bearer ".length));
  expect(scope).toBeDefined();
  return { config: issued.config, session: yield* initializeMcp(issued.config), scope: scope! };
});

const createProject = Effect.fn("BotBatchTest.createProject")(function* (
  projectId: ProjectId,
  workspaceRoot: string,
) {
  const projects = yield* ProjectService;
  yield* projects.create({
    commandId: CommandId.make(`create:${projectId}`),
    projectId,
    title: "Fixture workspace",
    workspaceRoot,
  });
});

it.live(
  "uses a genuine Main user source, retries only failed items, and restricts creation to the active Main Bot",
  () =>
    Effect.gen(function* () {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [{ text: "Finished." }],
            beforeReply: () => {
              entered.resolve();
              return release.promise;
            },
          },
        ],
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => release.resolve()));
      yield* pi.instance.snapshot.refresh;
      const model = modelSelection(pi);

      yield* Effect.gen(function* () {
        const bots = yield* BotService;
        const main = yield* MainService;
        const authorization = yield* SourceAuthorization;
        const orchestrator = yield* InternalCommandWrites;
        const projectionReads = yield* ProjectionStoreV2;
        const sql = yield* SqlClient.SqlClient;
        yield* runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        const primary = yield* bots.createBot({
          name: "Primary",
          identityColor: "sage",
          defaultModel: model,
        });
        const secondary = yield* bots.createBot({
          name: "Secondary",
          identityColor: "blue",
          defaultModel: model,
        });
        const text = "Please create two research Bots.";
        const { result: send } = yield* main.send({ botId: primary.bot.botId, text });
        yield* Effect.promise(() => entered.promise).pipe(
          Effect.timeoutOrElse({
            duration: "15 seconds",
            orElse: () => Effect.die("The Main run did not reach the local model endpoint"),
          }),
        );
        const projection = yield* projectionReads.getThreadProjection(send.threadId);
        const active = projection.runs.find((run) => run.userMessageId === send.messageId);
        expect(active?.status).toBe("running");
        const sourceRef = SourceId.make(`main-message:${send.messageId}`);
        expect(JSON.stringify(pi.endpoint.requests[0]?.body)).toContain(sourceRef);
        expect(yield* lookupFormalSource(sourceRef)).toMatchObject({
          owner: { kind: "bot_private", botId: primary.bot.botId },
          locator: { kind: "thread_message", threadId: send.threadId, messageId: send.messageId },
          author: { kind: "user" },
          publicationStatus: "committed",
        });

        const primaryMcp = yield* issueMcp(pi.instanceId, send, active!.id);
        const { config, session } = primaryMcp;
        expect((yield* listTools(config, session)).sort()).toEqual(
          [
            CreateBotsToolName,
            ListBotModelsToolName,
            ...BotHistoryToolNames,
            "exodus_continue_context",
            "exodus_request_project_access",
            "request_secret",
            "update_self_agreement",
            "update_self_habits",
          ].sort(),
        );
        expect(yield* searchForBatchTool(config, session)).toMatchObject({
          tools: expect.arrayContaining([expect.objectContaining({ name: CreateBotsToolName })]),
        });
        expect(JSON.stringify(pi.endpoint.requests[0]?.body)).toContain(ListBotModelsToolName);
        const queriesBeforeDiscovery = pi.endpoint.requests.length;
        const discovered = decodeModels(
          (yield* callModelList(config, session, { query: "LOCAL-CONTRACT baseline", limit: 1 }))
            .result?.structuredContent,
        );
        expect(discovered).toEqual({
          models: [
            {
              instanceId: pi.instanceId,
              model: "local-contract/baseline",
              allowedEfforts: expect.arrayContaining(["off"]),
            },
          ],
          nextOffset: null,
        });
        expect(yield* sql`SELECT batch_request_id FROM exodus_bot_batches`).toEqual([]);
        expect(pi.endpoint.requests).toHaveLength(queriesBeforeDiscovery);
        const discoveredItem = discovered.models[0]!;
        const discoveredModel = {
          instanceId: discoveredItem.instanceId,
          model: discoveredItem.model,
          effort: discoveredItem.allowedEfforts.find((effort) => effort === "off") ?? null,
        };
        expect(discoveredModel).toEqual(model);
        const noMatch = yield* callModelList(config, session, { query: "not-present/unknown" });
        expect(decodeModels(noMatch.result?.structuredContent)).toEqual({
          models: [],
          nextOffset: null,
        });
        const oversized = yield* callModelList(config, session, { limit: 17 });
        expect(oversized.error ?? oversized.result?.isError).toBeTruthy();
        expect(BotUserCommands).not.toContain("bot.batchCreate");
        const sourceDeceptiveAuthor = SourceId.make("source:non-user");
        yield* insertSource({
          sourceId: sourceDeceptiveAuthor,
          ownerKind: "bot_private",
          ownerId: primary.bot.botId,
          authorKind: "bot",
          authorBotId: primary.bot.botId,
          nativeKind: "thread_message",
          scopeId: send.threadId,
          nativeId: "bot-authored-message",
        });

        const firstItem = { itemKey: "one", name: "Unconfigured", identityColor: "sage" };
        const failedItem = {
          itemKey: "two",
          name: "Model not available",
          identityColor: "teal",
          defaultModel: { ...model, model: "local-contract/not-configured" },
        };
        const batchRequestId = RequestId.make("requested-batch");
        const args = { sourceRef, batchRequestId, items: [firstItem, failedItem] };
        const missing = yield* callTool(config, session, { batchRequestId, items: args.items });
        expect(missing.error !== undefined || missing.result?.isError === true).toBe(true);
        for (const invalid of [SourceId.make("source:forged"), sourceDeceptiveAuthor]) {
          const denied = yield* callTool(config, session, { ...args, sourceRef: invalid });
          expect(denied.result?.isError).toBe(true);
          expect(JSON.parse(denied.result?.content?.[0]?.text ?? "null")).toMatchObject({
            code: "capability_denied",
          });
        }
        const agreement = yield* mcp(config, session, "tools/call", {
          name: "update_self_agreement",
          arguments: { sourceRef, expectedRevision: null, change: "Confirm source identity." },
        });
        expect(agreement.result?.structuredContent).toMatchObject({ kind: "committed" });

        const partial = decodeCard(
          (yield* callTool(config, session, args)).result?.structuredContent,
        );
        expect(partial).toMatchObject({
          kind: "bot_batch_create_result",
          status: "partial_failure",
          canRetryFailed: true,
          succeededCount: 1,
          failedCount: 1,
          items: [
            { itemKey: "one", status: "succeeded" },
            { itemKey: "two", status: "failed", error: { code: "invalid_input" } },
          ],
        });
        const first = partial.items[0];
        if (first?.status !== "succeeded") throw new Error("Missing successful item receipt");
        expect(BUILT_IN_BOT_PORTRAIT_IDS).toContain(first.bot.avatar);
        expect(first.bot.defaultModel).toBeNull();
        expect(partial.items[1]).toMatchObject({
          status: "failed",
          error: { message: expect.stringContaining("exact model ID") },
        });
        expect(yield* bots.getModelReadiness(first.botId)).toMatchObject({
          status: "unready",
          reason: "unconfigured",
        });
        const retry = {
          sourceRef,
          batchRequestId,
          retryFailedOnly: true,
          items: [
            { ...failedItem, name: "Configured", avatar: " MIRA ", defaultModel: discoveredModel },
          ],
        };
        const unknownRetryKey = yield* callTool(config, session, {
          ...retry,
          items: [...retry.items, { ...firstItem, itemKey: "new", name: "Unexpected" }],
        });
        expect(unknownRetryKey.result?.isError).toBe(true);
        expect(JSON.parse(unknownRetryKey.result?.content?.[0]?.text ?? "null")).toMatchObject({
          code: "invalid_request",
        });
        const rejectedPortrait = decodeCard(
          (yield* callTool(config, session, {
            ...retry,
            items: [{ ...retry.items[0]!, avatar: "fabricated-portrait" }],
          })).result?.structuredContent,
        );
        expect(rejectedPortrait.items[1]).toMatchObject({
          status: "failed",
          error: {
            code: "invalid_input",
            message: expect.stringContaining("built-in Bot portrait"),
          },
        });
        const retried = decodeCard(
          (yield* callTool(config, session, retry)).result?.structuredContent,
        );
        expect(retried).toMatchObject({
          status: "succeeded",
          succeededCount: 2,
          failedCount: 0,
          items: [
            { botId: first.botId, reusedExisting: true },
            {
              status: "succeeded",
              reusedExisting: false,
              bot: { avatar: "mira", defaultModel: model },
            },
          ],
        });
        const newBot = retried.items[1];
        if (newBot?.status !== "succeeded") throw new Error("Missing configured Bot receipt");
        expect(yield* bots.getModelReadiness(newBot.botId)).toMatchObject({
          status: "ready",
          model,
        });
        const replayed = decodeCard(
          (yield* callTool(config, session, retry)).result?.structuredContent,
        );
        expect(replayed.items.map((item) => item.status === "succeeded" && item.botId)).toEqual(
          retried.items.map((item) => item.status === "succeeded" && item.botId),
        );
        expect(yield* sql`SELECT kind FROM exodus_conversations ORDER BY kind`).toEqual([
          { kind: "main" },
          { kind: "main" },
          { kind: "main" },
          { kind: "main" },
        ]);
        expect(yield* sql`SELECT thread_id FROM exodus_execution_bindings`).toEqual([
          { thread_id: send.threadId },
        ]);

        const outside = { ...config, authorizationHeader: `Bearer ${outsideToken}` };
        const outsideSession = yield* initializeMcp(outside);
        expect(yield* listTools(outside, outsideSession)).toEqual([]);
        const outsideCall = yield* callTool(outside, outsideSession, args);
        expect(outsideCall.error ?? outsideCall.result?.isError).toBeTruthy();
        const outsideModels = yield* callModelList(outside, outsideSession, {});
        expect(outsideModels.error ?? outsideModels.result?.isError).toBeTruthy();

        const projectId = ProjectId.make("batch-worker-project");
        yield* createProject(projectId, pi.cwd);
        yield* grantProject("grant-worker-project", { botId: primary.bot.botId, projectId });
        const worker = caller({
          botId: primary.bot.botId,
          bindingId: BindingId.make("batch-worker-binding"),
          conversationId: ConversationId.make("batch-worker-conversation"),
          kind: "ephemeral_worker",
          projectId,
          threadId: ThreadId.make("batch-worker-thread"),
        });
        yield* insertConversation(worker.conversationId, "fork", worker.botId, null);
        yield* insertBinding(worker);
        yield* orchestrator({
          type: "thread.create",
          commandId: CommandId.make("create-worker-thread"),
          threadId: worker.threadId,
          projectId,
          title: "Worker",
          modelSelection: { instanceId: pi.instanceId, model: model.model },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        const workerRun = RunId.make("batch-worker-run");
        yield* seedExecutionRun({
          runId: workerRun,
          ordinal: 1,
          modelSelection: model,
          cwd: pi.cwd,
          caller: worker,
          allowedToolIds: [CreateBotsToolName, ListBotModelsToolName, "mcp__exodus__tool_search"],
        });
        const workerMcp = yield* issueMcp(
          pi.instanceId,
          { ...worker, bindingGeneration: worker.generation },
          workerRun,
        );
        expect(yield* listTools(workerMcp.config, workerMcp.session)).not.toContain(
          CreateBotsToolName,
        );
        expect(yield* listTools(workerMcp.config, workerMcp.session)).not.toContain(
          ListBotModelsToolName,
        );
        const workerModels = yield* callModelList(workerMcp.config, workerMcp.session, {});
        expect(workerModels.error ?? workerModels.result?.isError).toBeTruthy();
        const workerCall = yield* callTool(workerMcp.config, workerMcp.session, args);
        expect(workerCall.error ?? workerCall.result?.isError).toBeTruthy();
        expect(yield* searchForBatchTool(workerMcp.config, workerMcp.session)).toEqual({
          tools: [],
        });

        const toolkit = yield* ExodusToolkit.pipe(
          Effect.provide(HandlersLayer.layer(layerExodusHandlers)),
        );
        const forceModelList = (scope: McpInvocationScope) =>
          toolkit
            .handle(ListBotModelsToolName, {})
            .pipe(
              Stream.unwrap,
              Stream.run(Sink.last()),
              Effect.flatMap(Effect.fromOption),
              Effect.provideService(McpInvocationContext, scope),
            );
        expect((yield* forceModelList(workerMcp.scope)).result).toMatchObject({
          code: "capability_denied",
        });
        const forceCall = (scope: McpInvocationScope, input: typeof args | typeof retry = args) =>
          toolkit
            .handle(CreateBotsToolName, input)
            .pipe(
              Stream.unwrap,
              Stream.run(Sink.last()),
              Effect.flatMap(Effect.fromOption),
              Effect.provideService(McpInvocationContext, scope),
            );
        expect((yield* forceCall(workerMcp.scope)).result).toMatchObject({
          code: "capability_denied",
        });
        const { queries, trace } = traceSqlRouting();
        expect((yield* trace(forceCall(primaryMcp.scope, retry))).result).toMatchObject({
          status: "succeeded",
        });
        expect(
          queries.findLast(({ query }) => query.includes("SELECT run.run_id"))?.connection,
        ).toBe("writer");

        yield* bots.setMainBot({ botId: secondary.bot.botId });
        const afterDemotion = yield* listTools(config, session);
        expect(afterDemotion).not.toContain(CreateBotsToolName);
        expect(afterDemotion).not.toContain(ListBotModelsToolName);
        expect((yield* forceModelList(primaryMcp.scope)).result).toMatchObject({
          code: "capability_denied",
        });
        expect((yield* forceCall(primaryMcp.scope)).result).toMatchObject({
          code: "capability_denied",
        });
        expect(
          yield* authorization.readAuthorizedToolIds({
            ...primaryMcp.scope.thread!,
            execution: primaryMcp.scope.thread!.execution!,
          }),
        ).not.toContain(CreateBotsToolName);
        expect(yield* sql`SELECT name FROM exodus_bots ORDER BY name`).toEqual([
          { name: "Configured" },
          { name: "Primary" },
          { name: "Secondary" },
          { name: "Unconfigured" },
        ]);
        yield* bots.setMainBot({ botId: primary.bot.botId });
        const staleBatch = {
          ...args,
          batchRequestId: RequestId.make("late-batch"),
        };
        const atAdmission = yield* Deferred.make<void>();
        const resumeAdmission = yield* Deferred.make<void>();
        const lateCall = yield* forceCall(primaryMcp.scope, staleBatch).pipe(
          Effect.provideService(BotService, {
            ...bots,
            batchCreateBots: (input) =>
              Deferred.succeed(atAdmission, undefined).pipe(
                Effect.andThen(Deferred.await(resumeAdmission)),
                Effect.andThen(bots.batchCreateBots(input)),
              ),
          }),
          Effect.forkScoped,
        );
        yield* Deferred.await(atAdmission).pipe(Effect.timeout("5 seconds"));
        release.resolve();
        yield* awaitRun(send.threadId, send.messageId, "completed");
        const thread = primaryMcp.scope.thread!;
        const credential = { ...thread, execution: thread.execution! };
        expect(
          yield* bots.batchCreateBots({ ...staleBatch, credential }).pipe(Effect.flip),
        ).toEqual({
          _tag: "permission_denied",
        });

        const mainCaller = yield* authorization.readLiveCallerByThread(send.threadId);
        expect(mainCaller?.bindingId).toBe(send.bindingId);
        const replacement = RunId.make("replacement-batch-run");
        yield* seedExecutionRun({
          caller: mainCaller!,
          runId: replacement,
          ordinal: active!.ordinal + 1,
          cwd: pi.cwd,
          modelSelection: model,
          allowedToolIds: [CreateBotsToolName, "mcp__exodus__tool_search"],
        });
        yield* Deferred.succeed(resumeAdmission, undefined);
        expect((yield* Fiber.join(lateCall)).result).toMatchObject({
          code: "capability_denied",
        });
        expect(
          yield* sql`SELECT batch_request_id FROM exodus_bot_batches
          WHERE batch_request_id = ${staleBatch.batchRequestId}`,
        ).toEqual([]);
        expect(
          yield* sql`SELECT batch_request_id FROM exodus_bot_batch_items
          WHERE batch_request_id = ${staleBatch.batchRequestId}`,
        ).toEqual([]);
        const replayedByReplacement = yield* bots.batchCreateBots({
          ...retry,
          credential: { ...credential, execution: { ...credential.execution, runId: replacement } },
        });
        expect(replayedByReplacement.items).toEqual(replayed.items);

        const replacementCredential = {
          ...credential,
          execution: { ...credential.execution, runId: replacement },
        };
        const probeBatchId = RequestId.make("scope-checked-retry");
        const probe = yield* bots.batchCreateBots({
          credential: replacementCredential,
          batchRequestId: probeBatchId,
          sourceRef,
          items: [failedItem],
        });
        expect(probe.status).toBe("failed");
        const probeRetry = {
          ...retry,
          credential: replacementCredential,
          batchRequestId: probeBatchId,
          items: [{ ...failedItem, name: "Must stay uncreated" }],
        };
        const movedBindingId = BindingId.make("moved-main-batch-binding");
        yield* insertBinding({
          ...mainCaller!,
          bindingId: movedBindingId,
          generation: mainCaller!.generation + 1,
          threadId: ThreadId.make("moved-main-batch-thread"),
        });
        yield* sql`UPDATE exodus_current_bindings SET binding_id = ${movedBindingId}, version = version + 1
          WHERE conversation_id = ${mainCaller!.conversationId}`;
        // The old native thread/Run are still live; only the current pointer has moved.
        expect((yield* authorization.readLiveCallerByThread(send.threadId))?.bindingId).toBe(
          send.bindingId,
        );
        expect(yield* bots.batchCreateBots(probeRetry).pipe(Effect.flip)).toEqual({
          _tag: "permission_denied",
        });
        yield* sql`UPDATE exodus_current_bindings SET binding_id = ${send.bindingId}, version = version + 1
          WHERE conversation_id = ${mainCaller!.conversationId}`;

        const editedText = "This message no longer authorizes creating another Bot.";
        yield* sql`UPDATE exodus_messages
          SET payload_json = json_set(payload_json, '$.text', ${editedText})
          WHERE message_id = ${send.messageId} AND thread_id = ${send.threadId}`;
        yield* sql`UPDATE exodus_source_refs
          SET revision = revision + 1, digest = ${mainMessageDigest(editedText)}, updated_at = (
            SELECT strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+1 second')
            FROM exodus_bot_batches WHERE batch_request_id = ${probeBatchId}
          ) WHERE source_id = ${sourceRef}`;
        expect((yield* lookupFormalSource(sourceRef))?.revision).toBe(2);
        expect(yield* bots.batchCreateBots(probeRetry).pipe(Effect.flip)).toEqual({
          _tag: "permission_denied",
        });
        expect(
          yield* sql`SELECT status FROM exodus_bot_batch_items
          WHERE batch_request_id = ${probeBatchId}`,
        ).toEqual([{ status: "failed" }]);
        expect(
          yield* sql`SELECT bot_id FROM exodus_bots WHERE name = 'Must stay uncreated'`,
        ).toEqual([]);
      }).pipe(
        Effect.provide(
          productionPiLayer(pi, {
            clientAuth: {
              authenticate: (request) =>
                Effect.succeed(
                  request.headers.authorization === `Bearer ${outsideToken}`
                    ? outsideScope
                    : undefined,
                ),
            },
          }),
        ),
      );
    }).pipe(Effect.provide(piTestServices)),
);

it.live("runs independent Main threads concurrently and stops only the requested attempt", () =>
  Effect.gen(function* () {
    const enteredA = Promise.withResolvers<void>();
    const enteredB = Promise.withResolvers<void>();
    const releaseA = Promise.withResolvers<void>();
    const releaseB = Promise.withResolvers<void>();
    const pi = yield* makePiTestHarness({
      replies: [
        {
          chunks: [{ text: "A response" }],
          beforeReply: () => {
            enteredA.resolve();
            return releaseA.promise;
          },
        },
        {
          chunks: [{ text: "B response" }],
          beforeReply: () => {
            enteredB.resolve();
            return releaseB.promise;
          },
        },
      ],
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        releaseA.resolve();
        releaseB.resolve();
      }),
    );
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const bots = yield* BotService;
      const main = yield* MainService;
      const projectionReads = yield* ProjectionStoreV2;
      yield* runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
      const botA = yield* bots.createBot({
        name: "Bot A",
        identityColor: "sage",
        defaultModel: modelSelection(pi),
      });
      const botB = yield* bots.createBot({
        name: "Bot B",
        identityColor: "teal",
        defaultModel: modelSelection(pi),
      });
      const { result: a } = yield* main.send({
        botId: botA.bot.botId,
        text: "Hold the first Main",
      });
      yield* Effect.promise(() => enteredA.promise).pipe(Effect.timeout("15 seconds"));
      const { result: b } = yield* main.send({
        botId: botB.bot.botId,
        text: "Hold the second Main",
      });
      yield* Effect.promise(() => enteredB.promise).pipe(Effect.timeout("15 seconds"));
      expect(JSON.stringify(pi.endpoint.requests[1]?.body)).toContain("Hold the second Main");
      const runA = (yield* projectionReads.getThreadProjection(a.threadId)).runs.at(-1)!;
      const runB = (yield* projectionReads.getThreadProjection(b.threadId)).runs.at(-1)!;
      expect(runA.status).toBe("running");
      expect(runB.status).toBe("running");
      expect((yield* readExecutionSnapshot({ runId: runB.id }))?.allowedToolIds).not.toContain(
        CreateBotsToolName,
      );
      yield* main.stopRun({
        botId: botA.bot.botId,
        runId: runA.id,
        expectedVersion: runA.activeAttemptId!,
      });
      yield* awaitRun(a.threadId, a.messageId, "interrupted");
      expect((yield* projectionReads.getThreadProjection(b.threadId)).runs.at(-1)?.status).toBe(
        "running",
      );
      releaseB.resolve();
      yield* awaitRun(b.threadId, b.messageId, "completed");
      releaseA.resolve();
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "retains edited Main source attribution through Pi Bot creation and freezes project Skills",
  () =>
    Effect.gen(function* () {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const editedEntered = Promise.withResolvers<void>();
      const releaseEdited = Promise.withResolvers<void>();
      const createArgs = {
        sourceRef: undefined as SourceId | undefined,
        batchRequestId: RequestId.make("project-edited-bot-batch"),
        items: [{ itemKey: "research", name: "Edited Research Bot", identityColor: "sage" }],
      };
      const pi = yield* makePiTestHarness({
        discoverSkills: true,
        replies: [
          {
            chunks: [{ text: "First run." }],
            beforeReply: () => {
              entered.resolve();
              return release.promise;
            },
          },
          {
            chunks: [
              {
                toolCalls: [
                  {
                    id: "create-from-revised-source",
                    name: `mcp__exodus__${CreateBotsToolName}`,
                    arguments: createArgs,
                  },
                ],
              },
            ],
            beforeReply: () => {
              editedEntered.resolve();
              return releaseEdited.promise;
            },
          },
          { chunks: [{ text: "Created the requested Bot." }] },
          { chunks: [{ text: "Updated skills." }] },
        ],
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          release.resolve();
          releaseEdited.resolve();
        }),
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const writeSkill = Effect.fn("BotBatchTest.writeSkill")(function* (
        root: string,
        name: string,
        marker: string,
      ) {
        const directory = path.join(root, "skills", name);
        yield* fs.makeDirectory(directory, { recursive: true });
        const file = path.join(directory, "SKILL.md");
        yield* fs.writeFileString(
          file,
          `---\nname: ${name}\ndescription: ${marker}\n---\n${marker}\n`,
        );
        return file;
      });
      const global = yield* writeSkill(pi.agentDir, "shared", "GLOBAL_SHADOW");
      const project = yield* writeSkill(path.join(pi.cwd, ".pi"), "shared", "PROJECT_WINNER");
      const allowed = yield* writeSkill(pi.agentDir, "allowed", "ALLOWED_SKILL");
      yield* pi.instance.snapshot.refresh;
      const projectId = ProjectId.make("main-skill-project");
      const discovered = yield* discoverExecutionSkills(pi.instance, projectId, pi.cwd);
      expect(discovered).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: project, scope: "project", projectId }),
          expect.objectContaining({ path: global, scope: "pi_global", projectId: null }),
          expect.objectContaining({ path: allowed, scope: "pi_global", projectId: null }),
        ]),
      );
      yield* Effect.gen(function* () {
        const bots = yield* BotService;
        const main = yield* MainService;
        const orchestrator = yield* InternalCommandWrites;
        const sql = yield* SqlClient.SqlClient;
        const model = modelSelection(pi);
        yield* runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        yield* createProject(projectId, pi.cwd);
        const { bot, mainConversation } = yield* bots.createBot({
          name: "Project Bot",
          identityColor: "sage",
          defaultModel: model,
        });
        yield* grantProject("grant-skills-project", { botId: bot.botId, projectId });
        const threadId = ThreadId.make("main-project-skills");
        const bindingId = BindingId.make("main-project-skills-binding");
        const timestamp = "2026-06-01T00:00:00.000Z";
        yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
          thread_id, status, version, created_at, updated_at
        ) VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main',
          1, ${projectId}, ${pi.cwd}, ${threadId}, 'valid', 1, ${timestamp}, ${timestamp})
      `;
        yield* sql`
        INSERT INTO exodus_current_bindings (
          binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at
        ) VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId},
          'bot_main', NULL, 1, ${timestamp})
      `;
        yield* orchestrator({
          type: "thread.create",
          commandId: CommandId.make("create-project-main"),
          threadId,
          projectId,
          title: "Project Main",
          modelSelection: { instanceId: pi.instanceId, model: model.model },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        const available = yield* bots.listAvailableSkills({
          botId: bot.botId,
          projectId,
          discovered,
        });
        const winner = available.entries.find((skill) => skill.path === project)!;
        const shadow = available.entries.find((skill) => skill.path === global)!;
        const other = available.entries.find((skill) => skill.path === allowed)!;
        expect(winner.effective).toBe(true);
        expect(shadow.shadowedBy?.skillId).toBe(winner.skillId);

        const first = yield* main.send({ botId: bot.botId, text: "First request with $shared" });
        yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("15 seconds"));
        const second = yield* main.send({ botId: bot.botId, text: "Queued request with $shared" });
        const queued = yield* awaitRun(threadId, second.result.messageId, "queued");
        const beforeEdit = yield* lookupFormalSource(
          SourceId.make(`main-message:${second.result.messageId}`),
        );
        expect(beforeEdit).toMatchObject({
          revision: 1,
          owner: { kind: "project", projectId },
        });
        const editedText = "Edited request with $shared: Please create one research Bot.";
        yield* main.editQueuedItem({
          botId: bot.botId,
          runId: queued.id,
          expectedRevision: queued.queueRevision ?? 0,
          text: editedText,
        });
        const afterEdit = yield* lookupFormalSource(beforeEdit!.sourceId);
        expect(afterEdit).toMatchObject({
          sourceId: beforeEdit!.sourceId,
          owner: beforeEdit!.owner,
          revision: 2,
          digest: mainMessageDigest(editedText),
        });
        expect(afterEdit?.digest).not.toBe(beforeEdit!.digest);
        yield* bots.setSkillEnabled({
          botId: bot.botId,
          skillId: winner.skillId,
          enabled: false,
        });
        const frozen = yield* readExecutionSnapshot({ runId: queued.id });
        expect(frozen?.allowedSkillIds).toEqual(
          expect.arrayContaining([winner.skillId, other.skillId]),
        );
        expect(frozen?.allowedSkillIds).toHaveLength(2);
        release.resolve();
        yield* awaitRun(threadId, first.result.messageId, "completed");
        yield* Effect.promise(() => editedEntered.promise).pipe(Effect.timeout("15 seconds"));
        type ModelMessage = {
          readonly role: string;
          readonly content:
            | string
            | ReadonlyArray<{ readonly type: string; readonly text?: string }>;
        };
        const modelBody = pi.endpoint.requests[1]?.body as
          | { readonly messages: ReadonlyArray<ModelMessage> }
          | undefined;
        const parts = modelBody?.messages.findLast(({ role }) => role === "user")?.content;
        const current = typeof parts === "string" ? parts : parts?.map(({ text }) => text).join("");
        expect(current).toContain(editedText);
        expect(current).not.toContain("Queued request with");
        const attribution = current?.match(
          /^## current_request\n([^\n]+)\n\nEdited request with/m,
        )?.[1];
        expect(
          attribution,
          "The current project message needs committed source attribution",
        ).toBeDefined();
        const currentAuthority = JSON.parse(attribution!) as {
          readonly author: { readonly kind: string };
          readonly source: { readonly sourceId: SourceId; readonly revision: number };
        };
        expect(currentAuthority).toEqual({
          author: { kind: "user" },
          source: { sourceId: beforeEdit!.sourceId, revision: 2 },
        });
        const { source } = currentAuthority;
        expect((yield* readContextEvidence(queued.id))[0]?.selectedSources).toContainEqual(
          expect.objectContaining({ ...source, category: "current_request" }),
        );

        // The scripted endpoint uses only what the real Pi received, not database-seeded tool args.
        createArgs.sourceRef = source.sourceId;
        releaseEdited.resolve();
        yield* awaitRun(threadId, second.result.messageId, "completed");
        const callback = pi.endpoint.requests[2]?.body as typeof modelBody;
        expect(callback?.messages).toContainEqual(
          expect.objectContaining({
            role: "tool",
            tool_call_id: "create-from-revised-source",
          }),
        );
        const toolResponse = callback?.messages.findLast(({ role }) => role === "tool");
        expect(JSON.stringify(toolResponse?.content)).toContain("bot_batch_create_result");
        expect(
          yield* sql`
            SELECT b.name, batch.source_ref AS sourceRef
            FROM exodus_bots AS b
            JOIN exodus_bot_batch_items AS item ON item.bot_id = b.bot_id
            JOIN exodus_bot_batches AS batch ON batch.batch_request_id = item.batch_request_id
            WHERE batch.batch_request_id = ${createArgs.batchRequestId}
          `,
        ).toEqual([{ name: "Edited Research Bot", sourceRef: source.sourceId }]);

        const third = yield* main.send({ botId: bot.botId, text: "Later request with $allowed" });
        const completed = yield* awaitRun(threadId, third.result.messageId, "completed");
        expect((yield* readExecutionSnapshot({ runId: completed.id }))?.allowedSkillIds).toEqual([
          other.skillId,
        ]);
        const skillFiles = pi.launches.flatMap(({ command }) =>
          ChildProcess.isStandardCommand(command)
            ? [
                command.args.flatMap((arg, index) =>
                  arg === "--skill" ? [command.args[index + 1]] : [],
                ),
              ]
            : [],
        );
        expect(skillFiles[0]?.toSorted()).toEqual([allowed, project].sort());
        expect(skillFiles.at(-1)).toEqual([allowed]);
        expect(skillFiles.flat()).not.toContain(global);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
