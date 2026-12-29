// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the immutable Pi artifact.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, GrantBotProjectCommand } from "@exodus/contracts/access";
import { RoomSendMessageCommand } from "@exodus/contracts/conversation";
import {
  BotId,
  CommandId,
  ProjectId,
  RequestId,
  RunAttemptId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeStopWriterRun } from "../../../src/composition/drivers/writerTakeoverStop.ts";
import { RoomCrudService } from "../../../src/conversation/room/crud/roomCrudService.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { ThreadManagementService } from "../../../src/execution/threads/ThreadManagementService.ts";
import { CommandDispatcher } from "../../../src/protocol/command/CommandDispatcher.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

it.live("stops an exact supervised Room writer before reporting handoff success", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({
      replies: [
        {
          chunks: [
            {
              toolCalls: [
                {
                  name: "write",
                  id: "s51-room-exact-writer",
                  arguments: { path: "writer.txt", content: "This write still needs approval.\n" },
                },
              ],
            },
          ],
        },
      ],
    });
    yield* pi.instance.snapshot.refresh;

    yield* Effect.gen(function* () {
      yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
      const { dispatch } = yield* CommandDispatcher;
      const projects = yield* ProjectService;
      const bots = yield* BotService;
      const rooms = yield* RoomCrudService;
      const threads = yield* ThreadManagementService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stopWriter = yield* makeStopWriterRun;
      const principal = operatorPrincipal;
      if (!principal) return yield* Effect.die("Missing isolated test operator.");

      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "s51-room-writer-" });
      const original = "Original writer target\n";
      const other = "Unrelated file\n";
      const filePath = path.join(cwd, "writer.txt");
      const otherPath = path.join(cwd, "other.txt");
      yield* fs.writeFileString(filePath, original);
      yield* fs.writeFileString(otherPath, other);
      const projectId = ProjectId.make("s51-room-project");
      yield* projects.create({
        projectId,
        workspaceRoot: cwd,
        title: "S51 Room Project",
        commandId: CommandId.make("s51-create-project"),
      });
      const { bot } = yield* bots.createBot({
        name: "Room Writer",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      const grant = yield* dispatch(
        {
          command: GrantBotProjectCommand,
          requestId: RequestId.make("s51-grant-room"),
          expectedVersion: null,
          // The supervised writer must reach native approval before the handoff is exercised.
          payload: { botId: bot.botId, projectId, access: "work", reason: "Isolated writer test" },
        },
        { principal },
      );
      expect(grant.outcome.kind).toBe("success");

      const { room } = yield* rooms.createRoom({
        name: "Room Writer Test",
        coordinatorBotId: bot.botId,
        memberBotIds: [bot.botId],
        projectId,
      });
      const send = yield* dispatch<typeof RoomSendMessageCommand>(
        {
          command: RoomSendMessageCommand,
          requestId: RequestId.make("s51-room-send"),
          payload: { roomId: room.roomId, text: "Change writer.txt only.", mentions: [] },
        },
        { principal },
      );
      if (send.outcome.kind !== "success") return yield* Effect.die(send.outcome.error);
      const delivery = send.outcome.value.deliveries[0];
      if (!delivery) return yield* Effect.die("No Room delivery was queued.");
      const sql = yield* SqlClient.SqlClient;
      const [binding] = yield* sql<{ threadId: ThreadId }>`
        SELECT thread_id AS threadId FROM exodus_execution_bindings
        WHERE binding_id = ${delivery.bindingId}
      `;
      if (!binding) return yield* Effect.die("Room delivery binding not found.");
      const { threadId } = binding;

      yield* (yield* EventSinkV2)
        .stream({ bounded: true, threadId, afterSequence: 0, eventType: "runtime-request.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "runtime-request.updated" && event.payload.status === "pending",
          ),
          Stream.take(1),
          Stream.runCollect,
          Effect.timeout("15 seconds"),
        );
      const before = yield* threads.getThreadRecords(threadId, ["runs"]);
      const run = before.runs.at(-1);
      if (!run?.activeAttemptId) return yield* Effect.die("No live writer attempt.");
      const target = {
        botId: bot.botId,
        projectId,
        workspaceCwd: cwd,
        threadId,
        runId: run.id,
        expectedVersion: run.activeAttemptId,
      };
      const rejectedBot = yield* stopWriter(
        { ...target, botId: BotId.make("other-bot") },
        principal,
      ).pipe(Effect.flip);
      expect(rejectedBot._tag).toBe("WriterTakeoverStopError");
      const rejectedPrincipal = yield* stopWriter(target, {
        ...principal,
        scopes: [AuthOrchestrationReadScope],
      }).pipe(Effect.flip);
      expect(rejectedPrincipal._tag).toBe("WriterTakeoverStopError");
      const stale = yield* stopWriter(
        { ...target, expectedVersion: RunAttemptId.make("stale-attempt") },
        principal,
      ).pipe(Effect.flip);
      expect(stale._tag).toBe("WriterTakeoverStopError");
      expect((yield* threads.getThreadRecords(threadId, [])).thread.queuePause?.hold).toBeFalsy();
      expect(yield* fs.readFileString(filePath)).toBe(original);

      yield* stopWriter(target, principal);
      const after = yield* threads.getThreadRecords(threadId, [
        "runs",
        "attempts",
        "providerTurns",
      ]);
      expect(after.thread.queuePause?.hold).toMatchObject({ reason: "user_stop", runId: run.id });
      expect(after.runs.find(({ id }) => id === run.id)?.status).toBe("interrupted");
      expect(after.attempts.find(({ id }) => id === target.expectedVersion)?.status).toBe(
        "interrupted",
      );
      expect(
        after.providerTurns.filter(({ runAttemptId }) => runAttemptId === target.expectedVersion),
      ).toMatchObject([{ status: "interrupted" }]);
      expect(yield* fs.readFileString(filePath)).toBe(original);
      expect(yield* fs.readFileString(otherPath)).toBe(other);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);
