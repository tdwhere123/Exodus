import { assert, expect, it } from "@effect/vitest";
import { RoomSendMessageCommand, RoomSendMessageResult } from "@exodus/contracts/conversation";
import { ExecutionSnapshotId, type ExecutionSnapshot } from "@exodus/contracts/execution";
import { RequestId, RunId } from "@exodus/contracts/protocol/identity";
import { StartWorkerResult } from "@exodus/contracts/work";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../src/bot/identity/BotService.ts";
import { HtmlPreviewBrowser } from "../../src/content/artifact/HtmlRender.ts";
import { HtmlProjectFiles } from "../../src/content/artifact/projectFiles.ts";
import { ForkService } from "../../src/conversation/fork/forkService.ts";
import { MainService } from "../../src/conversation/main/MainService.ts";
import { RoomCrudService } from "../../src/conversation/room/crud/roomCrudService.ts";
import {
  associateExecutionRun,
  readExecutionSnapshot,
} from "../../src/execution/binding/executionSnapshots.ts";
import { ThreadManagementService } from "../../src/execution/engine/threads/ThreadManagementService.ts";
import { ServerConfig } from "../../src/platform/config/ServerConfig.ts";
import * as McpHttpServer from "../../src/transport/mcp/server/McpHttpServer.ts";
import { WorkService } from "../../src/work/item/workService.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
} from "../testkit/access/executionHttpTestkit.ts";
import { liveThreadShell } from "../transport/mcp/access/McpToolAccess.testkit.ts";
import {
  DEFAULT_MODEL_A,
  DEFAULT_PI_INSTANCE,
  JOURNEY_TIME,
  JourneyHarness,
  PROJECT_ALPHA,
  SCRATCH_PROJECT_ID,
  dispatchAsHuman,
  makeJourneyLayer,
  seedNativeThread,
  seedProject,
} from "./journeyTestkit.ts";

const activateSnapshot = Effect.fn("FrozenToolAdmissionTest.activateSnapshot")(function* (
  snapshot: ExecutionSnapshot,
) {
  const sql = yield* SqlClient.SqlClient;
  const runId = RunId.make(`run:${snapshot.snapshotId}`);
  yield* seedNativeThread({
    threadId: snapshot.t3ThreadId,
    projectId: snapshot.projectId ?? SCRATCH_PROJECT_ID,
    cwd: snapshot.workspaceIdentity.cwd,
  });
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json
    ) VALUES (${runId}, ${snapshot.t3ThreadId}, 1, 'pi', ${DEFAULT_PI_INSTANCE}, 'running', ${JOURNEY_TIME},
      '{"rootNodeId":"node:admitted-tool-turn"}')
  `;
  assert(
    yield* associateExecutionRun({
      snapshotId: snapshot.snapshotId,
      threadId: snapshot.t3ThreadId,
      runId,
    }),
  );
  const auth = yield* SourceAuthorization;
  const caller = yield* auth.readLiveCallerByThread(snapshot.t3ThreadId);
  assert(caller !== undefined);
  return { runId, caller };
});

it.live(
  "discovers and invokes rich tools from admitted Main, Room, Fork, and attached Worker snapshots",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService;
      const main = yield* MainService;
      const rooms = yield* RoomCrudService;
      const forks = yield* ForkService;
      const work = yield* WorkService;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const harness = yield* JourneyHarness;
      const config = yield* ServerConfig;
      yield* seedProject({
        projectId: SCRATCH_PROJECT_ID,
        workspaceRoot: harness.paths.scratchDir,
      });
      yield* seedProject({ projectId: PROJECT_ALPHA, workspaceRoot: harness.paths.projectRootA });
      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
      const diskPage = path.join(harness.paths.projectRootA, "fixture.html");
      yield* fs.writeFileString(diskPage, "<!DOCTYPE html><p>Disk-only fixture</p>");

      const { bot, mainConversation } = yield* bots.createBot({
        name: "Presenter",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });
      const sent = yield* main.send({ botId: bot.botId, text: "Show a table" });
      const mainSnapshot = yield* readExecutionSnapshot({ snapshotId: sent.result.snapshotId });
      assert(mainSnapshot !== undefined);
      const mainRun = yield* activateSnapshot(mainSnapshot);

      const room = yield* rooms.createRoom({
        name: "Presentations",
        coordinatorBotId: bot.botId,
        memberBotIds: [],
        projectId: null,
      });
      const roomReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("admission:room"),
        command: RoomSendMessageCommand,
        payload: { roomId: room.room.roomId, text: "Show a Room table" },
      });
      assert(roomReceipt.outcome.kind === "success");
      const delivered = yield* Schema.decodeUnknownEffect(RoomSendMessageResult)(
        roomReceipt.outcome.value,
      );
      const [roomSnapshotRow] = yield* sql<{ readonly snapshotId: string }>`
      SELECT snapshot_id AS snapshotId FROM exodus_execution_snapshots
      WHERE binding_id = ${delivered.deliveries[0]!.bindingId}
    `;
      assert(roomSnapshotRow !== undefined);
      const roomSnapshot = yield* readExecutionSnapshot({
        snapshotId: ExecutionSnapshotId.make(roomSnapshotRow.snapshotId),
      });
      assert(roomSnapshot !== undefined);

      const fork = yield* forks.createSummaryContinuation({
        originConversationId: mainConversation.conversationId,
        originBindingId: mainSnapshot.bindingId,
        targetProjectId: null,
      });
      assert(fork.result.kind === "created");
      const forkSent = yield* forks.sendMessage({
        forkConversationId: fork.result.fork.forkConversationId,
        text: "Show a Fork table",
      });
      assert(forkSent.result.kind === "accepted");
      const forkSnapshot = yield* readExecutionSnapshot({ snapshotId: forkSent.result.snapshotId });
      assert(forkSnapshot !== undefined);

      const workerReceipt = yield* work.startWorker(
        {
          requestId: RequestId.make("admission:worker"),
          payload: {
            origin: {
              conversationId: mainConversation.conversationId,
              bindingId: mainSnapshot.bindingId,
              messageId: null,
              initiator: { kind: "bot", botId: bot.botId },
              audience: { kind: "bot_private", botId: bot.botId },
            },
            responsibleBotId: bot.botId,
            projectId: null,
            goal: "Show a Worker table",
            completionCondition: "Publish a table",
            prompt: "Create a structured table",
          },
        },
        { kind: "bot", caller: mainRun.caller, runId: mainRun.runId },
      );
      assert(workerReceipt.outcome.kind === "success");
      const worker = yield* Schema.decodeUnknownEffect(StartWorkerResult)(
        workerReceipt.outcome.value,
      );
      assert(worker.attempt.executionSnapshotId !== null);
      const workerSnapshot = yield* readExecutionSnapshot({
        snapshotId: worker.attempt.executionSnapshotId,
      });
      assert(workerSnapshot !== undefined);

      const http = yield* makeExecutionHttp(
        Layer.mergeAll(
          McpHttpServer.layerExodusToolkit,
          McpHttpServer.layerHtmlToolkit,
          McpHttpServer.layerToolSearch,
        ).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(HtmlPreviewBrowser, {
                installed: Effect.succeedNone,
                noSandbox: false,
              }),
              Layer.succeed(HtmlProjectFiles, {
                scratchRoot: harness.paths.scratchDir,
                isScratchProject: (projectId) => Effect.succeed(projectId === SCRATCH_PROJECT_ID),
                getProject: (projectId) =>
                  Effect.succeed(
                    projectId === PROJECT_ALPHA
                      ? Option.some({ workspaceRoot: harness.paths.projectRootA })
                      : Option.none(),
                  ),
              }),
              McpProviderSessions.layer,
            ),
          ),
        ),
      ).pipe(
        Effect.provide(
          Layer.mock(ThreadManagementService)({
            getThreadShell: (threadId) =>
              Effect.succeed({
                ...liveThreadShell(threadId),
                projectId: SCRATCH_PROJECT_ID,
                providerInstanceId: DEFAULT_PI_INSTANCE,
              }),
          }),
        ),
      );
      const runs = [
        mainRun,
        yield* activateSnapshot(roomSnapshot),
        yield* activateSnapshot(forkSnapshot),
        yield* activateSnapshot(workerSnapshot),
      ];
      expect(runs.map(({ caller }) => caller.kind)).toEqual([
        "bot_main",
        "room_member",
        "bot_fork",
        "ephemeral_worker",
      ]);

      for (const { runId, caller } of runs) {
        const { config: mcp } = yield* http.issue(runId, DEFAULT_PI_INSTANCE, caller);
        const session = yield* initializeMcp(mcp);
        const call = Effect.fn("FrozenToolAdmissionTest.call")(function* (
          name: string,
          args: object,
        ) {
          const response = yield* mcpRequest(
            mcp,
            "tools/call",
            { name, arguments: args },
            session,
            "deferred",
          );
          expect(response.status).toBe(200);
          return yield* Effect.promise(() => response.text());
        });
        expect(yield* call("tool_search", { query: "exodus_ui" })).toContain("exodus_ui");
        expect(yield* call("tool_search", { query: "html_render" })).toContain("html_render");
        expect(
          yield* call("exodus_ui", {
            title: "Admitted view",
            components: [
              {
                kind: "table",
                componentId: "summary",
                columns: [{ key: "label", label: "Label" }],
                rows: [{ rowId: "row", cells: { label: "An admitted row" } }],
              },
            ],
          }),
        ).toContain("An admitted row");
        expect(
          yield* call("html_render", {
            html: "<!DOCTYPE html><p>Inline fixture</p>",
            title: "Inline fixture",
            height: 200,
          }),
        ).toContain("attachmentId");
        expect(
          yield* call("html_render", { path: diskPage, title: "Denied file", height: 200 }),
        ).toContain("capability_denied");
        if (caller.kind === "ephemeral_worker") {
          expect(workerSnapshot.allowedToolIds).not.toContain("read");
          for (const name of [
            "update_self_habits",
            "exodus_history_search",
            "exodus_create_bots",
            "exodus_start_worker",
          ]) {
            expect(yield* call(name, {})).toContain("not found");
          }
        }
      }
    }).pipe(Effect.provide(makeJourneyLayer())),
);
