// @effect-diagnostics globalFetchInEffect:off nodeBuiltinImport:off - exercise real pinned Pi + MCP + BotHistoryService + SourceReader.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  BotHistoryContextResult,
  BotHistorySearchResult,
  BotHistoryToolNames,
} from "@exodus/contracts/conversation";
import type { OrchestrationV2AppThread } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  ConversationId,
  IsoDateTime,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RoomId,
  RunAttemptId,
  RunId,
  SourceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { extractHistoryLinks } from "@exodus/shared/historyLinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { SourceAccessLookupPort } from "../../../src/access/disclosure/sourceAccessPorts.ts";
import { McpObservationRuleAuthorizer } from "../../../src/access/session/McpAccess.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import * as PersonaLoader from "../../../src/bot/persona/service/personaLoader.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { openAgentRuntimeSession } from "../../../src/execution/engine/sessions/bridge/openAgentRuntimeSession.ts";
import {
  layerMcpObservationRuleAuthorizer,
  layerSourceAccessLookupPort,
} from "../../../src/composition/runtime/accessHostPorts.ts";
import { layerCommandHandlers } from "../../../src/composition/runtime/CommandDispatch.ts";
import { layerWorkerSnapshotAccess } from "../../../src/composition/runtime/runtimePorts.ts";
import * as BotHistoryService from "../../../src/conversation/history/BotHistoryService.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import { executionDispatchSelection } from "../../../src/execution/binding/executionStart.ts";
import * as ContextAssembler from "../../../src/execution/context/ContextAssembler.ts";
import {
  bindExodusTurnSession,
  getExodusTurnServices,
} from "../../../src/execution/context/turnSession.ts";
import * as ThreadManagement from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import {
  grantProject,
  insertBinding,
  insertConversation,
  mainCaller,
  otherBotId,
  projectA,
  seedMainBot,
  seedOtherBot,
  seedWorker,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { liveThreadShell } from "../../transport/mcp/access/McpToolAccess.testkit.ts";
import { makeExecutionHttp, seedExecutionRun } from "../access/executionHttpTestkit.ts";
import type { ModelReply } from "../model/localModelEndpoint.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const scratchProjectId = ProjectId.make("project:history-scratch");
const BASE = DateTime.makeUnsafe("2026-11-22T09:00:00.000Z");
const isoAt = (minutes: number) =>
  IsoDateTime.make(DateTime.formatIso(DateTime.add(BASE, { minutes })));

const call = (id: string, name: string, args: Readonly<Record<string, unknown>> = {}) => ({
  id,
  name,
  arguments: args,
});
const toolReply = (...toolCalls: ReadonlyArray<ReturnType<typeof call>>): ModelReply => ({
  chunks: [{ toolCalls }],
});
const done: ModelReply = { chunks: [{ text: "Verified history across segments and rooms." }] };
const decodeHistorySearch = Schema.decodeUnknownSync(BotHistorySearchResult);
const decodeHistoryContext = Schema.decodeUnknownSync(BotHistoryContextResult);

const declaredToolNames = (body: unknown): ReadonlyArray<string> => {
  const tools = (body as { tools?: ReadonlyArray<{ function?: { name?: string }; name?: string }> })
    ?.tools;
  return (tools ?? [])
    .map((entry) => entry.name ?? entry.function?.name ?? "")
    .filter((name) => name.length > 0);
};

const historyRuntimeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-bot-history-pi-" });
    const configLayer = ServerConfig.layerTest(stateDir, { prefix: "exodus-bot-history-" });
    const managedLayer = Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/fixture",
      isScratchProject: (id) => Effect.succeed(id === scratchProjectId),
    });
    const documents = PersonaDocuments.layer;
    const commands = layerCommandHandlers.pipe(
      Layer.provideMerge(documents),
      Layer.provideMerge(admissionLayer),
    );
    const accessPorts = Layer.mergeAll(
      layerSourceAccessLookupPort,
      layerMcpObservationRuleAuthorizer,
    ).pipe(Layer.provide(Layer.merge(commands, managedLayer)));
    const sourceAuthorization = Layer.merge(
      SourceAuthorization.layer.pipe(Layer.provide(accessPorts)),
      accessPorts,
    );
    const botHistory = BotHistoryService.layer.pipe(Layer.provide(sourceAuthorization));
    const contextLayer = ContextAssembler.layer.pipe(
      Layer.provide(PersonaLoader.layer),
      Layer.provide(NodeCrypto.layer),
      Layer.provideMerge(sourceAuthorization),
      Layer.provideMerge(documents),
    );
    return Layer.mergeAll(commands, contextLayer, botHistory, layerWorkerSnapshotAccess).pipe(
      Layer.provideMerge(piTestServices),
      Layer.provideMerge(Sqlite.layerFromPath(path.join(stateDir, "state.sqlite"))),
      Layer.provideMerge(configLayer),
    );
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

const seedTurn = Effect.fn("BotHistoryPi.seedTurn")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: ThreadId;
    readonly runId: string;
    readonly turnItemId: string;
    readonly messageId: string;
    readonly ordinal: number;
    readonly text: string;
    readonly minuteOffset: number;
    readonly role: "user" | "assistant";
    readonly sourceOwnerBotId?: BotId;
    readonly sourceId?: SourceId;
  },
) {
  const ts = isoAt(input.minuteOffset);
  const itemType = input.role === "assistant" ? "assistant_message" : "user_message";
  const payload = JSON.stringify(
    itemType === "assistant_message"
      ? {
          id: input.turnItemId,
          threadId: input.threadId,
          runId: input.runId,
          nodeId: null,
          providerThreadId: "pi-thr",
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          type: "assistant_message",
          status: "completed",
          title: null,
          ordinal: input.ordinal,
          startedAt: ts,
          completedAt: ts,
          updatedAt: ts,
          messageId: input.messageId,
          text: input.text,
          streaming: false,
        }
      : {
          id: input.turnItemId,
          threadId: input.threadId,
          runId: input.runId,
          nodeId: null,
          providerThreadId: "pi-thr",
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          inputIntent: "turn_start",
          status: "completed",
          title: null,
          ordinal: input.ordinal,
          startedAt: ts,
          completedAt: ts,
          updatedAt: ts,
          messageId: input.messageId,
          text: input.text,
          attachments: [],
        },
  );
  yield* sql`
    INSERT OR IGNORE INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status,
      requested_at, completed_at, payload_json, provider_instance_id
    ) VALUES (
      ${input.runId}, ${input.threadId}, ${input.ordinal}, 'pi', 'pi-thr',
      'completed', ${ts}, ${ts}, '{}', 'local-pi'
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_items (
      turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
      parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
    ) VALUES (
      ${input.turnItemId}, ${input.threadId}, ${input.runId}, NULL, 'pi-thr', NULL,
      NULL, ${input.ordinal}, ${itemType}, 'completed', ${ts}, ${payload}, 0
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${input.messageId}, ${input.threadId}, ${input.runId}, ${input.role}, 0, ${ts}, ${ts},
      ${JSON.stringify({ id: input.messageId, role: input.role, text: input.text })}
    )
  `;
  if (input.sourceId !== undefined && input.sourceOwnerBotId !== undefined) {
    yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, author_bot_id, revision, digest, publication_status, created_at
      ) VALUES (
        ${input.sourceId}, 'bot_private', ${input.sourceOwnerBotId}, 'thread_message',
        ${input.threadId}, ${input.messageId}, ${input.role === "user" ? "user" : "bot"},
        ${input.role === "user" ? null : input.sourceOwnerBotId}, 1, ${mainMessageDigest(input.text)}, 'committed', ${ts}
      )
    `;
  }
});

const startPiScenario = Effect.fn("BotHistoryPi.start")(function* (
  replies: ReadonlyArray<ModelReply>,
) {
  const harness = yield* makePiTestHarness({ replies });
  const sql = yield* SqlClient.SqlClient;
  const documents = yield* PersonaDocuments.PersonaDocuments;
  const sourceAuth = yield* SourceAuthorization.SourceAuthorization;
  const sourceAccess = yield* SourceAccessLookupPort;
  const mcpObservationRuleAuthorizer = yield* McpObservationRuleAuthorizer;
  const providerSessions = yield* McpProviderSessions.McpProviderSessions;
  const botHistory = yield* BotHistoryService.BotHistoryService;

  const mockThreadShell = (id: ThreadId) =>
    Effect.succeed({
      ...liveThreadShell(id),
      projectId: projectA,
      providerInstanceId: harness.instanceId,
      modelSelection: {
        instanceId: harness.instanceId,
        model: harness.model,
      },
    });

  const registrations = Layer.mergeAll(
    McpHttpServer.layerExodusToolkit,
    McpHttpServer.layerToolSearch,
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(BotService)({}),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: mockThreadShell,
        }),
        Layer.succeed(SqlClient.SqlClient, sql),
        Layer.succeed(PersonaDocuments.PersonaDocuments, documents),
        Layer.succeed(SourceAuthorization.SourceAuthorization, sourceAuth),
        Layer.succeed(SourceAccessLookupPort, sourceAccess),
        Layer.succeed(McpObservationRuleAuthorizer, mcpObservationRuleAuthorizer),
        Layer.succeed(McpProviderSessions.McpProviderSessions, providerSessions),
        Layer.succeed(BotHistoryService.BotHistoryService, botHistory),
        NodeCrypto.layer,
      ),
    ),
  );
  const http = yield* makeExecutionHttp(registrations);

  const runTurn = Effect.fn("BotHistoryPi.runTurn")(function* (input: {
    readonly ordinal: number;
    readonly caller: ExecutionCallerContext;
    readonly allowedToolIds: ReadonlyArray<string>;
    readonly text: string;
  }) {
    const runId = RunId.make(`${input.caller.threadId}-run-${input.ordinal}`);
    const snapshot = yield* seedExecutionRun({
      runId,
      ordinal: input.ordinal,
      cwd: harness.cwd,
      caller: input.caller,
      allowedToolIds: input.allowedToolIds,
      modelSelection: { instanceId: harness.instanceId, model: harness.model, effort: "high" },
    });
    const issued = yield* http.issue(runId, harness.instanceId, input.caller);
    yield* providerSessions.set(issued.config);
    const modelSelection = executionDispatchSelection(snapshot.modelSelection);
    const runtimePolicy = {
      cwd: harness.cwd,
      runtimeMode: "full-access",
      interactionMode: "default",
    } as const;
    const runtime = yield* openAgentRuntimeSession({
      driver: harness.instance.driverKind,
      instanceId: harness.instanceId,
      runtimeDriver: harness.runtimeDriver,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      openInput: {
        threadId: input.caller.threadId,
        providerSessionId: ProviderSessionId.make(
          `local-pi-${input.caller.threadId}-${input.ordinal}`,
        ),
        modelSelection,
        runtimePolicy,
        execution: {
          identity: {
            runId,
            bindingId: snapshot.bindingId,
            bindingGeneration: snapshot.bindingGeneration,
          },
          projectId: input.caller.projectId,
          allowedToolIds: snapshot.allowedToolIds,
          skills: [],
        },
      },
    });
    const thread = yield* runtime.ensureThread({
      threadId: input.caller.threadId,
      modelSelection,
      runtimePolicy,
    });
    const now = yield* DateTime.now;
    const appThread: OrchestrationV2AppThread = {
      id: input.caller.threadId,
      projectId: input.caller.projectId ?? scratchProjectId,
      title: "Bot History Scenario",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: runtime.instanceId,
      modelSelection,
      runtimeMode: runtimePolicy.runtimeMode,
      interactionMode: runtimePolicy.interactionMode,
      branch: null,
      worktreePath: null,
      activeProviderThreadId: thread.id,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: input.caller.threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    const services = yield* getExodusTurnServices();
    const bound = bindExodusTurnSession(runtime, {
      services,
      snapshot,
      threadId: input.caller.threadId,
    });
    yield* bound.startTurn({
      appThread,
      threadId: input.caller.threadId,
      providerThread: thread,
      runId,
      runOrdinal: input.ordinal,
      providerTurnOrdinal: input.ordinal,
      attemptId: RunAttemptId.make(`${runId}-attempt`),
      rootNodeId: NodeId.make(`${runId}-root`),
      message: {
        messageId: MessageId.make(`${runId}-message`),
        text: input.text,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      },
      modelSelection,
      runtimePolicy,
    });
    const events = yield* runtime.events.pipe(
      Stream.takeUntil((event) => event.type === "turn.terminal"),
      Stream.runCollect,
    );
    expect(events.at(-1)).toMatchObject({ type: "turn.terminal", status: "completed" });
    return events.findLast((event) => event.type === "message.updated")?.message;
  });

  return { harness, runTurn };
});

it.live(
  "lets real Pi search across switched Segments, expand via SourceReader, paginate, inspect Rooms, deny cross-Bot reads, and leave zero side effects",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* grantProject("grant-bot-history-pi");

      // Switch Main Bot from Segment 1 (projectless, invalidated) to Segment 2 (project-bound, active).
      const seg1Binding = mainCaller.bindingId;
      const seg1Thread = mainCaller.threadId;
      yield* sql`
        UPDATE exodus_execution_bindings
        SET project_id = NULL, status = 'invalidated', invalidation_reason = 'project_switched'
        WHERE binding_id = ${seg1Binding}
      `;
      const seg2Binding = BindingId.make("binding:main-seg-2");
      const seg2Thread = ThreadId.make("thread:main-seg-2");
      yield* insertBinding({
        bindingId: seg2Binding,
        conversationId: mainCaller.conversationId,
        botId: mainCaller.botId,
        kind: "bot_main",
        generation: 2,
        projectId: projectA,
        threadId: seg2Thread,
      });
      const seg2Caller: ExecutionCallerContext = {
        ...mainCaller,
        bindingId: seg2Binding,
        generation: 2,
        threadId: seg2Thread,
        projectId: projectA,
      };

      const seg1Source = SourceId.make("main-message:msg-pi-seg1-0");
      yield* seedTurn(sql, {
        threadId: seg1Thread,
        runId: "run-pi-s1-0",
        turnItemId: "item-pi-s1-0",
        messageId: "msg-pi-seg1-0",
        ordinal: 1,
        text: "Early decision: adopt the vermilion compass naming convention.",
        minuteOffset: 1,
        role: "user",
        sourceOwnerBotId: mainCaller.botId,
        sourceId: seg1Source,
      });
      yield* seedTurn(sql, {
        threadId: seg1Thread,
        runId: "run-pi-s1-1",
        turnItemId: "item-pi-s1-1",
        messageId: "msg-pi-seg1-1",
        ordinal: 2,
        text: "Understood, vermilion compass recorded in Segment 1.",
        minuteOffset: 2,
        role: "assistant",
      });
      yield* seedTurn(sql, {
        threadId: seg2Thread,
        runId: "run-pi-s2-0",
        turnItemId: "item-pi-s2-0",
        messageId: "msg-pi-s2-0",
        ordinal: 1,
        text: "Segment 2 kickoff inside Project A.",
        minuteOffset: 10,
        role: "user",
      });

      // Active Room shared with Bot A
      const roomId = RoomId.make("room-pi-shared");
      const roomConvId = ConversationId.make("conv-pi-room-shared");
      yield* insertConversation(roomConvId, "room", null, roomId);
      yield* sql`
        INSERT INTO exodus_rooms (room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at)
        VALUES (${roomId}, ${roomConvId}, 'Release Council', ${mainCaller.botId}, NULL, 5, 1, ${isoAt(3)}, ${isoAt(3)})
      `;
      yield* sql`
        INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, removed_at, updated_at) VALUES
          (${roomId}, ${mainCaller.botId}, 'active', 1, ${isoAt(3)}, NULL, ${isoAt(3)}),
          (${roomId}, ${otherBotId}, 'active', 1, ${isoAt(3)}, NULL, ${isoAt(3)})
      `;
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES
          ('room-msg:pi-r1', 'room', ${roomId}, 'room_message', ${roomId}, 'rmsg-pi-1', 'user', NULL, 1, 'd1', 'committed', ${isoAt(4)}),
          ('room-msg:pi-r2', 'room', ${roomId}, 'room_message', ${roomId}, 'rmsg-pi-2', 'bot', ${otherBotId}, 1, 'd2', 'committed', ${isoAt(5)})
      `;
      yield* sql`
        INSERT INTO exodus_room_messages (
          message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
          publication_status, reply_to_message_id, mentions_json, body_text, created_at, updated_at
        ) VALUES
          ('rmsg-pi-1', ${roomId}, 1, 'user', NULL, 'room-msg:pi-r1', 1, 'committed', NULL, '[]', 'Room note: vermilion compass applies to release notes.', ${isoAt(4)}, ${isoAt(4)}),
          ('rmsg-pi-2', ${roomId}, 2, 'bot', ${otherBotId}, 'room-msg:pi-r2', 1, 'committed', NULL, '[]', 'Confirmed by other member.', ${isoAt(5)}, ${isoAt(5)})
      `;

      // Bot B private Main message (must never leak)
      const otherBotSource = SourceId.make("main-message:msg-pi-other-0");
      yield* seedTurn(sql, {
        threadId: ThreadId.make("thread:other"),
        runId: "run-pi-other-0",
        turnItemId: "item-pi-other-0",
        messageId: "msg-pi-other-0",
        ordinal: 1,
        text: "Bot B secret vermilion compass diary.",
        minuteOffset: 6,
        role: "user",
        sourceOwnerBotId: otherBotId,
        sourceId: otherBotSource,
      });

      const beforeCursors =
        yield* sql`SELECT COUNT(*) AS count FROM exodus_conversation_read_cursors`;
      const beforeWork = yield* sql`SELECT COUNT(*) AS count FROM exodus_work_items`;
      const beforeOutbox = yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox`;
      const beforeDeps = yield* sql`
        SELECT binding_id, project_id, recorded_at
        FROM exodus_binding_source_dependencies
        ORDER BY project_id, binding_id
      `;

      const scenario = yield* startPiScenario([
        toolReply(
          call("hist-search", "mcp__exodus__exodus_history_search", {
            query: "vermilion compass",
            order: "chronological",
          }),
          call("hist-ctx-source", "mcp__exodus__exodus_history_context", {
            sourceId: seg1Source,
            beforeCount: 1,
            afterCount: 2,
          }),
          call("hist-read-main", "mcp__exodus__exodus_history_read", {
            conversationId: mainCaller.conversationId,
            direction: "older",
            limit: 2,
          }),
        ),
        toolReply(
          call("hist-read-room", "mcp__exodus__exodus_history_read", {
            conversationId: roomConvId,
            direction: "newer",
            limit: 1,
          }),
          call("hist-deny-other-conv", "mcp__exodus__exodus_history_read", {
            conversationId: "conversation:other",
          }),
          call("hist-deny-other-source", "mcp__exodus__exodus_history_context", {
            sourceId: otherBotSource,
          }),
        ),
        done,
      ]);

      yield* scenario.runTurn({
        ordinal: 2,
        caller: seg2Caller,
        allowedToolIds: [
          "read",
          "tool_search",
          "mcp__exodus__tool_search",
          ...BotHistoryToolNames.map((name) => `mcp__exodus__${name}`),
        ],
        text: "Check our earlier vermilion compass decision across Segments and Rooms.",
      });

      // Turn 1 declared tools include all 3 history tools directly and system prompt frames the 4 layers.
      const req0 = scenario.harness.endpoint.requests[0]?.body;
      const req0Tools = declaredToolNames(req0);
      for (const name of BotHistoryToolNames) {
        expect(req0Tools).toContain(`mcp__exodus__${name}`);
      }
      expect(JSON.stringify(req0)).toContain("read-only History");

      // Step 1 tool outputs: cross-Segment hit + Room hit + SourceReader context + paginated read, zero Bot B leak
      const req1Text = JSON.stringify(scenario.harness.endpoint.requests[1]?.body);
      expect(req1Text).toContain("msg-pi-seg1-0");
      expect(req1Text).toContain("rmsg-pi-1");
      expect(req1Text).toContain("exodus://history?");
      expect(req1Text).toContain("Segment 2 kickoff inside Project A.");
      expect(req1Text).toContain("olderCursor");
      expect(req1Text).not.toContain("Bot B secret vermilion compass diary.");

      // Step 2 tool outputs: Room read succeeded, cross-Bot read & sourceId context denied
      const req2Text = JSON.stringify(scenario.harness.endpoint.requests[2]?.body);
      expect(req2Text).toContain("rmsg-pi-1");
      expect(req2Text).toContain("newerCursor");
      expect(req2Text).toContain("capability_denied");
      expect(req2Text).not.toContain("Bot B secret vermilion compass diary.");

      // Zero side effects in SQLite across the entire history-inspection turn, including zero dependency rows written.
      expect(yield* sql`SELECT COUNT(*) AS count FROM exodus_conversation_read_cursors`).toEqual(
        beforeCursors,
      );
      expect(yield* sql`SELECT COUNT(*) AS count FROM exodus_work_items`).toEqual(beforeWork);
      expect(yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox`).toEqual(
        beforeOutbox,
      );
      expect(
        yield* sql`
          SELECT binding_id, project_id, recorded_at
          FROM exodus_binding_source_dependencies
          ORDER BY project_id, binding_id
        `,
      ).toEqual(beforeDeps);
    }).pipe(Effect.provide(Layer.fresh(historyRuntimeLayer))),
);

function toolResult(body: unknown, callId: string): unknown {
  const request = body as {
    messages?: ReadonlyArray<{
      role?: string;
      tool_call_id?: string;
      content?: string | ReadonlyArray<{ type: string; text?: string }>;
    }>;
  };
  const content = request?.messages?.find(
    (message) => message.role === "tool" && message.tool_call_id === callId,
  )?.content;
  const text =
    typeof content === "string" ? content : content?.find((part) => part.type === "text")?.text;
  if (text === undefined) throw new Error(`Missing tool result for ${callId}`);
  return JSON.parse(text);
}

it.live("delivers the current dated decision and its exact historical source through real Pi", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* grantProject("grant-history-conflicting-decisions");
    yield* sql`
      UPDATE exodus_execution_bindings
      SET status = 'invalidated', invalidation_reason = 'project_switched'
      WHERE binding_id = ${mainCaller.bindingId}
    `;
    const currentCaller: ExecutionCallerContext = {
      ...mainCaller,
      bindingId: BindingId.make("binding:release-choice-current"),
      threadId: ThreadId.make("thread:release-choice-current"),
      generation: 2,
    };
    yield* insertBinding({
      bindingId: currentCaller.bindingId,
      threadId: currentCaller.threadId,
      conversationId: currentCaller.conversationId,
      botId: currentCaller.botId,
      projectId: projectA,
      generation: currentCaller.generation,
      kind: "bot_main",
    });

    const earlier = {
      threadId: mainCaller.threadId,
      runId: "run-old-release-choice",
      turnItemId: "turn-old-release-choice",
      messageId: "message-old-release-choice",
      sourceId: SourceId.make("main-message:message-old-release-choice"),
      text: "Release note title: Amber Compass. This is the current approved title.",
      minuteOffset: 0,
    };
    const later = {
      threadId: currentCaller.threadId,
      runId: "run-new-release-choice",
      turnItemId: "turn-new-release-choice",
      messageId: "message-new-release-choice",
      sourceId: SourceId.make("main-message:message-new-release-choice"),
      text: "Release note title: Silver Lantern. This replaces Amber Compass for the upcoming release.",
      minuteOffset: 60 * 24 * 7,
    };
    for (const decision of [earlier, later]) {
      yield* seedTurn(sql, {
        ...decision,
        ordinal: 1,
        role: "user",
        sourceOwnerBotId: mainCaller.botId,
      });
    }

    const searchCall = "search-release-choice";
    const readCall = "read-exact-release-source";
    const scenario = yield* startPiScenario([]);
    const endpoint = scenario.harness.endpoint;
    const search = () => decodeHistorySearch(toolResult(endpoint.requests[1]?.body, searchCall));
    const source = () =>
      decodeHistoryContext(toolResult(endpoint.requests[2]?.body, readCall)).target;
    const e2eText = () => {
      const evidence = source();
      const answer = /^Release note title: ([^.]+)\./.exec(evidence.text)?.[1];
      if (!answer) throw new Error("Tool source did not contain an approved title");
      return `Use **${answer}**. [Original decision](${evidence.link})`;
    };

    // Deterministic model protocol only: follow the returned locator and quote the reread source.
    // Neither the chosen title nor its link is hardcoded into the model replies.
    endpoint.enqueue(
      toolReply(
        call(searchCall, "mcp__exodus__exodus_history_search", {
          query: "Release note title",
          scope: "main",
          order: "newest_first",
        }),
      ),
      toolReply({
        id: readCall,
        name: "mcp__exodus__exodus_history_context",
        get arguments() {
          const sourceId = search().hits[0]?.sourceRef?.sourceId;
          if (!sourceId) throw new Error("Latest search hit has no exact source");
          return { sourceId, beforeCount: 0, afterCount: 0 };
        },
      }),
      {
        chunks: [
          {
            get text() {
              return e2eText();
            },
          },
        ],
      },
    );

    const answer = yield* scenario.runTurn({
      ordinal: 2,
      caller: currentCaller,
      allowedToolIds: BotHistoryToolNames.map((name) => `mcp__exodus__${name}`),
      text: "Which title applies to the upcoming release note? Answer first, then cite the original decision.",
    });

    expect(endpoint.requests).toHaveLength(3);
    expect(endpoint.requests[0]?.rawBody).not.toContain("Silver Lantern");
    expect(endpoint.requests[0]?.rawBody).not.toContain("Amber Compass");
    expect(search().hits.map((hit) => [hit.messageId, hit.createdAt])).toEqual([
      [later.messageId, isoAt(later.minuteOffset)],
      [earlier.messageId, isoAt(earlier.minuteOffset)],
    ]);
    expect(source()).toMatchObject({
      conversationId: currentCaller.conversationId,
      bindingId: currentCaller.bindingId,
      turnItemId: later.turnItemId,
      messageId: later.messageId,
      text: later.text,
      sourceRef: { sourceId: later.sourceId, revision: 1 },
    });
    expect(source().link).toBe(search().hits[0]?.link);
    expect(answer).toMatchObject({ text: e2eText(), streaming: false });
    expect(answer?.text).toMatch(/^Use \*\*Silver Lantern\*\*\. /);
    expect(answer?.text).not.toContain("Amber Compass");
    expect(extractHistoryLinks(answer?.text ?? "")).toEqual([
      {
        conversationId: currentCaller.conversationId,
        bindingId: currentCaller.bindingId,
        turnItemId: later.turnItemId,
        messageId: later.messageId,
        sourceId: later.sourceId,
        revision: 1,
      },
    ]);
  }).pipe(Effect.provide(Layer.fresh(historyRuntimeLayer))),
);

it.live(
  "hides and refuses all history inspection tools for ephemeral Workers even when listed in wide ceilings",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* grantProject("grant-worker-history-deny");
      yield* seedWorker();
      const nowIso = isoAt(0);
      yield* sql`
        INSERT INTO exodus_work_items (
          work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
          origin_message_id, origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
          origin_audience_json, responsible_bot_id, project_id, status, waiting_reason,
          current_attempt_id, version, created_at, updated_at
        ) VALUES (
          'work:history-deny', 'Run isolated worker', 'Finish safely',
          ${workerCaller.conversationId}, ${mainCaller.bindingId}, NULL, 'bot', ${workerCaller.botId}, NULL,
          ${JSON.stringify({ kind: "bot_private", botId: workerCaller.botId })},
          ${workerCaller.botId}, ${projectA}, 'running', NULL, NULL, 1, ${nowIso}, ${nowIso}
        )
      `;
      yield* sql`
        INSERT INTO exodus_work_attempts (
          attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
          launch_mode, phase, execution_snapshot_id, version, created_at, updated_at
        ) VALUES (
          'attempt:history-deny', 'work:history-deny', 1,
          ${workerCaller.bindingId}, ${workerCaller.threadId},
          'idle_standalone', 'accepted', NULL, 1, ${nowIso}, ${nowIso}
        )
      `;
      yield* sql`
        UPDATE exodus_work_items SET current_attempt_id = 'attempt:history-deny'
        WHERE work_item_id = 'work:history-deny'
      `;

      const scenario = yield* startPiScenario([
        toolReply(
          call("search-history", "tool_search", { query: "exodus_history_search" }),
          call("call-history", "mcp__exodus__exodus_history_search", { query: "vermilion" }),
        ),
        done,
      ]);

      yield* scenario.runTurn({
        ordinal: 1,
        caller: workerCaller,
        allowedToolIds: [
          "read",
          "tool_search",
          "mcp__exodus__tool_search",
          ...BotHistoryToolNames.map((name) => `mcp__exodus__${name}`),
        ],
        text: "Attempt to inspect Bot history from Worker.",
      });

      const workerTools = declaredToolNames(scenario.harness.endpoint.requests[0]?.body);
      for (const name of BotHistoryToolNames) {
        expect(workerTools).not.toContain(`mcp__exodus__${name}`);
      }
      const turn2Text = JSON.stringify(scenario.harness.endpoint.requests[1]?.body);
      expect(turn2Text).toContain("No matching tools found");
      expect(turn2Text).toContain("not found");
    }).pipe(Effect.provide(Layer.fresh(historyRuntimeLayer))),
);
