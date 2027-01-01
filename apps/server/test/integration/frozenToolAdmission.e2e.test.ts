import { assert, expect, it } from "@effect/vitest";
import { makeBookMcpFixture } from "../testkit/access/externalMcp.testkit.ts";
import {
  RoomSendMessageCommand,
  RoomSendMessageResult,
  SegmentSwitchProjectCommand,
} from "@exodus/contracts/conversation";
import { ExecutionSnapshotId, type ExecutionSnapshot } from "@exodus/contracts/execution";
import {
  EntityVersion,
  EnvironmentId,
  RequestId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import { StartWorkerResult } from "@exodus/contracts/work";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { SourceAuthorization } from "../../src/access/disclosure/SourceAuthorization.ts";
import { ExternalMcpRegistry } from "../../src/access/external-mcp/registry.ts";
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
import { ThreadManagementService } from "../../src/execution/threads/ThreadManagementService.ts";
import { ServerConfig } from "../../src/platform/config/ServerConfig.ts";
import * as McpHttpServer from "../../src/transport/mcp/server/McpHttpServer.ts";
import * as WorkspaceFileSystem from "../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspaceEntries from "../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspacePaths from "../../src/workspace/files/fs/WorkspacePaths.ts";
import {
  KnownWorkspaces,
  UnknownWorkspaceError,
} from "../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as DraftProposalStore from "../../src/workspace/files/leases/draftProposalStore.ts";
import { ServerEnvironment } from "../../src/platform/identity/ServerEnvironmentTag.ts";
import { ProjectService } from "../../src/workspace/project/store/ProjectService.ts";
import { ManagedProjectFolders } from "../../src/workspace/project/store/ManagedProjectFolders.ts";
import { WorkService } from "../../src/work/item/workService.ts";
import { pinExternalMcpTask } from "../../src/access/external-mcp/dispatch.ts";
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
  grantBotProjectInTx,
  makeJourneyLayer,
  seedNativeThread,
  seedProject,
} from "./journeyTestkit.ts";

const decodeRoomSendMessageResult = Schema.decodeUnknownEffect(RoomSendMessageResult);
const decodeStartWorkerResult = Schema.decodeUnknownEffect(StartWorkerResult);

const activateSnapshot = Effect.fn("FrozenToolAdmissionTest.activateSnapshot")(function* (
  snapshot: ExecutionSnapshot,
) {
  const sql = yield* SqlClient.SqlClient;
  const runId = RunId.make(`run:${snapshot.snapshotId}`);
  yield* seedNativeThread({
    threadId: snapshot.t3ThreadId,
    projectId: snapshot.projectId,
    cwd: snapshot.workspaceIdentity.cwd,
  });
  yield* sql`
    INSERT INTO exodus_runs (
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
      const delivered = yield* decodeRoomSendMessageResult(roomReceipt.outcome.value);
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
      const worker = yield* decodeStartWorkerResult(workerReceipt.outcome.value);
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
              Layer.mock(HtmlPreviewBrowser)({
                installed: Effect.succeedNone,
                noSandbox: false,
              }),
              Layer.succeed(HtmlProjectFiles, {
                scratchRoot: harness.paths.scratchDir,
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
        const uiResponse = yield* call("exodus_ui", {
          title: "Admitted view",
          nodes: [
            [
              "table",
              {
                id: "summary",
                columns: [{ key: "label", label: "Label" }],
                rows: [{ rowId: "row", cells: { label: "An admitted row" } }],
              },
            ],
          ],
        });
        expect(uiResponse).toContain("viewId");
        expect(uiResponse).toContain('"summary":"1 component ready"');
        expect(uiResponse).not.toContain("An admitted row");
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

it.live("uses an authorized Bot MCP session to propose but not apply a real text file update", () =>
  Effect.gen(function* () {
    const bots = yield* BotService;
    const main = yield* MainService;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const harness = yield* JourneyHarness;
    const created = yield* bots.createBot({
      name: "Proposal author",
      identityColor: "sage",
      defaultModel: DEFAULT_MODEL_A,
    });
    const projectRoot = harness.paths.projectRootA;
    yield* seedProject({ projectId: SCRATCH_PROJECT_ID, workspaceRoot: harness.paths.scratchDir });
    yield* seedProject({ projectId: PROJECT_ALPHA, workspaceRoot: projectRoot });
    yield* main.send({ botId: created.bot.botId, text: "Initialize the first segment" });
    yield* grantBotProjectInTx({
      botId: created.bot.botId,
      projectId: PROJECT_ALPHA,
      access: "work",
    });
    const switched = yield* dispatchAsHuman({
      requestId: RequestId.make("proposal:scope"),
      expectedVersion: EntityVersion.make(1),
      command: SegmentSwitchProjectCommand,
      payload: { botId: created.bot.botId, projectId: PROJECT_ALPHA },
    });
    expect(switched.outcome).toMatchObject({ kind: "success" });
    const sent = yield* main.send({ botId: created.bot.botId, text: "Propose a text change" });
    const snapshot = yield* readExecutionSnapshot({ snapshotId: sent.result.snapshotId });
    assert(snapshot !== undefined);
    expect(snapshot.allowedToolIds).toContain("mcp__exodus__exodus_file_draft");
    const { runId, caller } = yield* activateSnapshot(snapshot);
    const file = path.join(projectRoot, "fixture.txt");
    const originalText = "原稿 📝\n";
    yield* fs.writeFileString(file, originalText);
    const expectedDigest = "fc94bcd1f9ace71887c88b31765e6ad41a90b860fbc726de23d2fcaba0cfce8e";

    const files = WorkspaceFileSystem.layer.pipe(
      Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(
        Layer.mock(KnownWorkspaces)({
          assertContains: (cwd) =>
            cwd === projectRoot
              ? Effect.void
              : Effect.fail(new UnknownWorkspaceError({ cwd, cause: "Not the test project" })),
        }),
      ),
    );
    const draftLayer = DraftProposalStore.layer.pipe(
      Layer.provide(files),
      Layer.provide(
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("draft-fixture")),
        }),
      ),
    );
    const drafts = yield* Effect.service(DraftProposalStore.DraftProposalStore).pipe(
      Effect.provide(draftLayer),
    );
    let launchPath = path.join(projectRoot, "isolated-checkout");
    const http = yield* makeExecutionHttp(
      Layer.mergeAll(McpHttpServer.layerFileDraftToolkit, McpHttpServer.layerToolSearch).pipe(
        Layer.provide(
          Layer.mergeAll(
            files,
            Layer.succeed(DraftProposalStore.DraftProposalStore, drafts),
            Layer.mock(ProjectService)({
              getById: (id) =>
                Effect.succeed(
                  id === PROJECT_ALPHA
                    ? Option.some({
                        id,
                        title: "Fixture",
                        workspaceRoot: projectRoot,
                        scripts: [],
                        defaultModelSelection: null,
                        createdAt: JOURNEY_TIME,
                        updatedAt: JOURNEY_TIME,
                        deletedAt: null,
                      })
                    : Option.none(),
                ),
            }),
            Layer.mock(ManagedProjectFolders)({
              namedProjectsRoot: harness.paths.scratchDir,
            }),
            McpProviderSessions.layer,
          ),
        ),
      ),
    ).pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.sync(() => ({
              ...liveThreadShell(id),
              projectId: PROJECT_ALPHA,
              providerInstanceId: DEFAULT_PI_INSTANCE,
              worktreePath: launchPath,
            })),
        }),
      ),
    );
    const { config } = yield* http.issue(runId, DEFAULT_PI_INSTANCE, caller);
    const session = yield* initializeMcp(config);
    const call = Effect.fn("FileDraftTest.call")(function* (name: string, args: object) {
      const response = yield* mcpRequest(
        config,
        "tools/call",
        { name, arguments: args },
        session,
        "deferred",
      );
      expect(response.status).toBe(200);
      return yield* Effect.promise(() => response.text());
    });
    expect(yield* call("tool_search", { query: "exodus_file_draft" })).toContain(
      "exodus_file_draft",
    );
    const readBase = () =>
      call("exodus_file_draft", { operation: "read_base", relativePath: "fixture.txt" });
    expect(yield* readBase()).toContain("capability_denied");
    launchPath = projectRoot;
    expect(yield* readBase()).toContain(expectedDigest);

    const submit = (content: string) =>
      call("exodus_file_draft", {
        operation: "submit",
        relativePath: "fixture.txt",
        expectedDigest,
        content,
      });
    expect(yield* submit("proposal to reject\n")).toContain("pending");
    expect(yield* fs.readFileString(file)).toBe(originalText);
    const initial = Option.getOrThrow(yield* Stream.runHead(drafts.subscribe()));
    const proposed = initial.proposals[0]!;
    expect(proposed).toMatchObject({
      authorBotId: created.bot.botId,
      authorLabel: "Proposal author",
      status: "pending",
    });
    yield* drafts.review({ proposalId: proposed.proposalId, decision: "reject" });
    expect(yield* fs.readFileString(file)).toBe(originalText);

    expect(yield* submit("superseded by another write\n")).toContain("pending");
    const beforeWrite = Option.getOrThrow(yield* Stream.runHead(drafts.subscribe()));
    const toDismiss = beforeWrite.proposals.find((item) => item.status === "pending")!;
    yield* fs.writeFileString(file, "human change\n");
    const stale = yield* drafts
      .review({ proposalId: toDismiss.proposalId, decision: "apply" })
      .pipe(Effect.flip);
    expect(stale.reason).toBe("stale");
    const persistedStale = Option.getOrThrow(yield* Stream.runHead(drafts.subscribe()));
    expect(
      persistedStale.proposals.find((item) => item.proposalId === toDismiss.proposalId),
    ).toMatchObject({ status: "stale" });
    expect(
      (yield* drafts.review({ proposalId: toDismiss.proposalId, decision: "reject" })).status,
    ).toBe("rejected");
    expect(yield* fs.readFileString(file)).toBe("human change\n");

    yield* fs.writeFileString(file, originalText);
    expect(yield* submit("accepted human review\n")).toContain("pending");
    const second = Option.getOrThrow(yield* Stream.runHead(drafts.subscribe()));
    const toApply = second.proposals.find((item) => item.status === "pending")!;
    expect(yield* fs.readFileString(file)).toBe(originalText);
    expect(
      (yield* drafts.review({ proposalId: toApply.proposalId, decision: "apply" })).status,
    ).toBe("applied");
    expect(yield* fs.readFileString(file)).toBe("accepted human review\n");
    expect(yield* submit("stale digest should not create another draft\n")).toContain(
      "current baseline",
    );
    // A normal run cannot claim its own task-level prepare-only review permission.
    expect(
      yield* call("exodus_file_draft", {
        operation: "submit_task",
        changes: [
          {
            relativePath: "fixture.txt",
            expectedDigest,
            content: "ordinary run must not create group",
          },
        ],
      }),
    ).toContain("capability_denied");
    expect(yield* fs.readFileString(file)).toBe("accepted human review\n");
    expect(
      Option.getOrThrow(yield* Stream.runHead(drafts.subscribe())).taskReviews ?? [],
    ).toHaveLength(0);
  }).pipe(Effect.provide(makeJourneyLayer())),
);

it.live(
  "binds a delegated external call to one Worker task, limits arguments and honors live revocation on both Runs",
  () =>
    Effect.gen(function* () {
      const harness = yield* JourneyHarness;
      yield* seedProject({
        projectId: SCRATCH_PROJECT_ID,
        workspaceRoot: harness.paths.scratchDir,
      });
      const { bot } = yield* (yield* BotService).createBot({
        name: "Reader",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });
      const fixture = makeBookMcpFixture();
      const registry = yield* fixture.configure(bot.botId);
      const serverId = "books";
      const sent = yield* (yield* MainService).send({ botId: bot.botId, text: "Look up a book" });
      const snapshot = yield* readExecutionSnapshot({ snapshotId: sent.result.snapshotId });
      assert(snapshot);
      const { runId, caller } = yield* activateSnapshot(snapshot);
      const http = yield* makeExecutionHttp(
        Layer.mergeAll(McpHttpServer.layerExternalMcpToolkit, McpHttpServer.layerToolSearch).pipe(
          Layer.provide(
            Layer.mergeAll(Layer.succeed(ExternalMcpRegistry, registry), McpProviderSessions.layer),
          ),
        ),
      ).pipe(
        Effect.provide(
          Layer.mock(ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed({
                ...liveThreadShell(id),
                projectId: SCRATCH_PROJECT_ID,
                providerInstanceId: DEFAULT_PI_INSTANCE,
              }),
          }),
        ),
      );
      const { config } = yield* http.issue(runId, DEFAULT_PI_INSTANCE, caller);
      const session = yield* initializeMcp(config);
      const call = Effect.fn("ExternalMcpTest.call")(function* (name: string, args: object) {
        const response = yield* mcpRequest(
          config,
          "tools/call",
          { name, arguments: args },
          session,
          "deferred",
        );
        expect(response.status).toBe(200);
        return yield* Effect.promise(() => response.text());
      });
      for (const query of ["exodus_mcp_tools", "exodus_mcp_call"])
        expect(yield* call("tool_search", { query })).toContain(query);
      const list = yield* call("exodus_mcp_tools", {});
      expect(list).toContain("Books");
      expect(list).not.toContain("https://books.example");
      const target = { serverId, version: 3, tool: "find" };
      expect(yield* call("exodus_mcp_tools", { target })).toContain("query");
      expect(fixture.calls).toBe(0);
      const input = {
        ...target,
        requestId: "first",
        argumentsJson: JSON.stringify({ query: "Penguin" }),
      };
      const result = yield* call("exodus_mcp_call", input);
      expect(result).toContain("untrustedData");
      expect(result).toContain("catalog-result");
      expect(yield* call("exodus_mcp_call", input)).toContain("already has a dispatch claim");
      const task = yield* pinExternalMcpTask({ ...target, argumentsJson: input.argumentsJson });
      const receipt = yield* (yield* WorkService).startWorker(
        {
          requestId: RequestId.make("books:delegate"),
          payload: {
            origin: {
              conversationId: caller.conversationId,
              bindingId: caller.bindingId,
              messageId: null,
              initiator: { kind: "bot", botId: bot.botId },
              audience: { kind: "bot_private", botId: bot.botId },
            },
            responsibleBotId: bot.botId,
            projectId: null,
            parentRunId: runId,
            goal: "Look up a book",
            completionCondition: "Report the match",
            prompt: "Find Penguin",
            externalMcp: task,
          },
        },
        { kind: "bot", caller, runId },
      );
      assert(receipt.outcome.kind === "success");
      const worker = yield* decodeStartWorkerResult(receipt.outcome.value);
      assert(worker.attempt.executionSnapshotId !== null);
      const workerSnapshot = yield* readExecutionSnapshot({
        snapshotId: worker.attempt.executionSnapshotId,
      });
      assert(workerSnapshot);
      expect(workerSnapshot.externalMcp).toEqual(task);
      const workerRun = yield* activateSnapshot(workerSnapshot);
      const { config: workerConfig } = yield* http.issue(
        workerRun.runId,
        DEFAULT_PI_INSTANCE,
        workerRun.caller,
      );
      const workerSession = yield* initializeMcp(workerConfig);
      const workerCall = Effect.fn("ExternalMcpTest.workerCall")(function* (
        name: string,
        args: object,
      ) {
        const response = yield* mcpRequest(
          workerConfig,
          "tools/call",
          { name, arguments: args },
          workerSession,
          "deferred",
        );
        expect(response.status).toBe(200);
        return yield* Effect.promise(() => response.text());
      });
      for (const query of ["exodus_mcp_tools", "exodus_mcp_call"])
        expect(yield* workerCall("tool_search", { query })).toContain(query);
      expect(yield* workerCall("exodus_mcp_tools", {})).toContain("Books");
      expect(
        yield* workerCall("exodus_mcp_call", { ...input, argumentsJson: '{"query":"other"}' }),
      ).toContain("capability_denied");
      expect(fixture.calls).toBe(1);
      expect(yield* workerCall("exodus_mcp_call", input)).toContain("catalog-result");
      expect(yield* workerCall("exodus_mcp_call", { ...input, requestId: "again" })).toContain(
        "already has a dispatch claim",
      );
      yield* registry.change({
        serverId,
        requestId: RequestId.make("revoke"),
        expectedVersion: 3,
        change: { kind: "grant", botId: bot.botId, tools: [] },
      });
      expect(yield* call("exodus_mcp_call", { ...input, requestId: "second" })).toContain(
        "capability_denied",
      );
      expect(yield* workerCall("exodus_mcp_call", input)).toContain("capability_denied");
      expect(fixture.calls).toBe(2);
    }).pipe(Effect.provide(makeJourneyLayer())),
);
