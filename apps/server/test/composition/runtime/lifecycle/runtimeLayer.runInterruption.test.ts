import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";
import { InternalCommandWrites } from "../../../../src/execution/kernel/writeAuthority.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  TurnItemId,
  ProjectId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";

import * as ProjectService from "../../../../src/workspace/project/store/ProjectService.ts";
import * as EffectWorker from "../../../../src/execution/effects/EffectWorker.ts";
import * as EventSink from "../../../../src/execution/commit/EventSink.ts";
import * as ThreadManagementService from "../../../../src/execution/threads/ThreadManagementService.ts";
import { layerSharedApplicationDataPlaneTest, modelSelection } from "../runtimeLayer.testkit.ts";

it.layer(layerSharedApplicationDataPlaneTest)("pending provider interruption", (it) => {
  it.effect("interrupts a pending provider start without launching provider work", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* InternalCommandWrites;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const effectWorker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const projectId = ProjectId.make("runtime-layer-pending-interrupt-project");
      const threadId = ThreadId.make("runtime-layer-pending-interrupt-thread");

      yield* projects.create({
        commandId: CommandId.make("runtime-layer-pending-interrupt-project-create"),
        projectId,
        title: "Pending interrupt project",
        workspaceRoot: "/tmp/runtime-layer-pending-interrupt-project",
      });
      yield* orchestrator({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-pending-interrupt-create"),
        threadId,
        projectId,
        title: "Pending interrupt",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-pending-interrupt-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-pending-interrupt-message"),
        text: "Do not reach the provider.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });

      const starting = yield* threadManagement.getThreadRecords(threadId, ["runs"]);
      const run = starting.runs[0];
      assert.isDefined(run);
      assert.equal(run.status, "starting");

      const interrupt = yield* threadManagement.interruptThread({
        projectId,
        commandId: CommandId.make("runtime-layer-pending-interrupt-command"),
        threadId,
        runId: run.id,
        reason: "Cancelled before provider start",
      });
      assert.equal(interrupt.type, "interrupt_requested");

      const interrupted = yield* threadManagement.getThreadRecords(threadId, [
        "runs",
        "attempts",
        "nodes",
        "turnItems",
        "providerTurns",
      ]);
      assert.equal(interrupted.runs[0]?.status, "interrupted");
      assert.equal(interrupted.attempts[0]?.status, "interrupted");
      assert.equal(
        interrupted.nodes.find((node) => node.kind === "root_turn")?.status,
        "interrupted",
      );
      assert.deepEqual(
        interrupted.turnItems.filter((item) => item.runId === run.id).map((item) => item.type),
        ["user_message", "run_interrupt_request", "run_interrupt_result"],
      );
      assert.deepEqual(interrupted.providerTurns, []);
      assert.isFalse(yield* effectWorker.runOnce());
    }),
  );

  it.effect("cancels a named queued run and leaves the active one running", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* InternalCommandWrites;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make("runtime-layer-queued-interrupt-project");
      const threadId = ThreadId.make("runtime-layer-queued-interrupt-thread");

      yield* projects.create({
        commandId: CommandId.make("runtime-layer-queued-interrupt-project-create"),
        projectId,
        title: "Queued interrupt project",
        workspaceRoot: "/tmp/runtime-layer-queued-interrupt-project",
      });
      yield* orchestrator({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-queued-interrupt-create"),
        threadId,
        projectId,
        title: "Queued interrupt",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      for (const [key, dispatchMode] of [
        ["active", { type: "start_immediately" }],
        ["queued", { type: "queue_after_active" }],
      ] as const) {
        yield* orchestrator({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-queued-interrupt-${key}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-queued-interrupt-${key}`),
          text: key,
          attachments: [],
          modelSelection,
          dispatchMode,
        });
      }
      const [active, queued] = (yield* threadManagement.getThreadRecords(threadId, ["runs"])).runs;
      assert.equal(queued?.status, "queued");

      const interrupt = yield* threadManagement.interruptThread({
        projectId,
        commandId: CommandId.make("runtime-layer-queued-interrupt-command"),
        threadId,
        runId: queued!.id,
      });
      assert.equal(interrupt.type, "interrupt_requested");

      const after = yield* threadManagement.getThreadRecords(threadId, ["runs"]);
      assert.deepEqual(
        after.runs.map((run) => run.status),
        [active!.status, "cancelled"],
      );
    }),
  );
});

it.layer(layerSharedApplicationDataPlaneTest)("run output after a stop", (it) => {
  it.effect("takes a result a completed turn still owes from the turn after it", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* InternalCommandWrites;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make("runtime-layer-owed-output-project");
      const threadId = ThreadId.make("runtime-layer-owed-output-thread");
      yield* projects.create({
        commandId: CommandId.make("runtime-layer-owed-output-project-create"),
        projectId,
        title: "Owed output project",
        workspaceRoot: "/tmp/runtime-layer-owed-output-project",
      });
      yield* orchestrator({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-owed-output-create"),
        threadId,
        projectId,
        title: "Owed output",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const send = (
        key: string,
        outputSchema?: { readonly type: "object" },
        freshContext?: boolean,
      ) =>
        orchestrator({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-owed-output-${key}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-owed-output-${key}`),
          text: key,
          attachments: [],
          modelSelection,
          ...(outputSchema === undefined ? {} : { outputSchema }),
          ...(freshContext === undefined ? {} : { freshContext }),
          dispatchMode: { type: "start_immediately" },
        });
      const runOf = Effect.fn(function* (key: string) {
        const runs = (yield* threadManagement.getThreadRecords(threadId, ["runs"])).runs;
        return runs.find(
          (run) => run.userMessageId === MessageId.make(`runtime-layer-owed-output-${key}`),
        )!;
      });
      // The agent ends its turn, to wait for something or because it is done.
      const complete = Effect.fn(function* (key: string) {
        const run = yield* runOf(key);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}-${key}-completed`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: run.requestedAt,
              payload: { ...run, status: "completed", completedAt: run.requestedAt },
            },
          ],
        });
      });
      const submit = (key: string, json = '{"head":"abc"}') =>
        threadManagement.submitRunOutput({
          threadId,
          commandId: CommandId.make(`runtime-layer-owed-output-submit-${key}`),
          json,
        });
      const refused = Effect.fn(function* (key: string) {
        const rejected = yield* submit(key).pipe(Effect.flip);
        assert.include(rejected.message, "not asked for a result");
      });
      yield* send("asked", { type: "object" });
      const asked = yield* runOf("asked");
      yield* complete("asked");
      yield* send("woken");

      const accepted = yield* submit("asked");
      assert.equal(accepted.runId, asked.id);
      const after = yield* threadManagement.getThreadRecords(threadId, ["runs"]);
      assert.deepEqual(after.runs.find((run) => run.id === asked.id)?.output?.value, {
        head: "abc",
      });

      // Its reply was lost, and the retry comes once the next step's turn asked for a result.
      yield* complete("woken");
      yield* send("next", { type: "object" });
      assert.equal((yield* submit("asked")).runId, asked.id);
      assert.isUndefined((yield* runOf("next")).output);

      // Reusing the same command id with a different payload must still be rejected.
      const conflictingReplay = yield* submit("asked", '{"head":"different"}').pipe(Effect.flip);
      assert.equal(conflictingReplay._tag, "OrchestratorDispatchError");
      assert.include(
        String("cause" in conflictingReplay ? conflictingReplay.cause : conflictingReplay),
        "already used with a different payload",
      );

      // A correction gave the result `next` owed, so a later plain turn owes nothing.
      yield* complete("next");
      yield* send("correction", { type: "object" });
      yield* submit("correction");
      yield* complete("correction");
      yield* send("plain");
      yield* refused("plain");

      // A turn in a fresh conversation cannot answer for one the agent no longer sees.
      yield* complete("plain");
      yield* send("before-fresh", { type: "object" });
      yield* complete("before-fresh");
      yield* send("fresh", undefined, true);
      yield* refused("fresh");
    }),
  );

  it.effect.each(["structured", "plain"] as const)(
    "enforces queued edit rules for a %s prompt",
    (kind) =>
      Effect.gen(function* () {
        const projects = yield* ProjectService.ProjectService;
        const orchestrator = yield* InternalCommandWrites;
        const projectionReads = yield* ProjectionStoreV2;
        const projectId = ProjectId.make(`runtime-layer-command-output-project-${kind}`);
        const threadId = ThreadId.make(`runtime-layer-command-output-thread-${kind}`);
        yield* projects.create({
          commandId: CommandId.make(`runtime-layer-command-output-project-create-${kind}`),
          projectId,
          title: "Command output project",
          workspaceRoot: `/tmp/runtime-layer-command-output-project-${kind}`,
        });
        yield* orchestrator({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-command-output-create-${kind}`),
          threadId,
          projectId,
          title: "Command output",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const rejected = yield* orchestrator({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-command-output-message-${kind}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-command-output-message-${kind}`),
          text: "/goal Review the changes",
          attachments: [],
          modelSelection,
          outputSchema: { type: "object" },
          dispatchMode: { type: "start_immediately" },
        }).pipe(Effect.flip);
        assert.include(String(rejected.cause), "cannot be asked for a result");
        assert.deepEqual((yield* projectionReads.getThreadProjection(threadId)).runs, []);

        // Nor can a queued request for a result be edited into one.
        for (const [key, text, dispatchMode] of [
          ["active", "Start", { type: "start_immediately" }],
          ["queued", "Return a verdict.", { type: "queue_after_active" }],
        ] as const) {
          yield* orchestrator({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`runtime-layer-command-output-${kind}-${key}`),
            threadId,
            messageId: MessageId.make(`runtime-layer-command-output-${kind}-${key}`),
            text,
            attachments: [],
            modelSelection,
            ...(key === "queued" && kind === "structured"
              ? { outputSchema: { type: "object" } }
              : {}),
            dispatchMode,
          });
        }
        const before = yield* projectionReads.getThreadProjection(threadId);
        const queued = before.runs.find((run) => run.status === "queued")!;
        const edit = (key: string, text: string) =>
          orchestrator({
            type: "queued-run.edit",
            expectedRevision: 0,
            commandId: CommandId.make(`runtime-layer-command-output-edit-${kind}-${key}`),
            threadId,
            runId: queued.id,
            text,
          });
        if (kind === "structured") {
          for (const [key, text] of [
            ["goal", "/goal Review the changes"],
            ["prompt", "Return a verdict, briefly."],
          ] as const) {
            const refused = yield* edit(key, text).pipe(Effect.flip);
            assert.include(String(refused.cause), "unstarted plain-text message");
          }
          assert.deepEqual(yield* projectionReads.getThreadProjection(threadId), before);
        } else {
          yield* edit("prompt", "Return a verdict, briefly.");
          const after = yield* projectionReads.getThreadProjection(threadId);
          assert.equal(after.runs.find((run) => run.id === queued.id)?.queueRevision, 1);
          assert.equal(
            after.messages.find((message) => message.id === queued.userMessageId)?.text,
            "Return a verdict, briefly.",
          );
        }
      }),
  );

  it.effect("turns down a result submitted after a stop was requested", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* InternalCommandWrites;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make("runtime-layer-stopped-output-project");
      const threadId = ThreadId.make("runtime-layer-stopped-output-thread");
      yield* projects.create({
        commandId: CommandId.make("runtime-layer-stopped-output-project-create"),
        projectId,
        title: "Stopped output project",
        workspaceRoot: "/tmp/runtime-layer-stopped-output-project",
      });
      yield* orchestrator({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-stopped-output-create"),
        threadId,
        projectId,
        title: "Stopped output",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-stopped-output-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-stopped-output-message"),
        text: "Return a verdict.",
        attachments: [],
        modelSelection,
        outputSchema: { type: "object" },
        dispatchMode: { type: "start_immediately" },
      });
      const run = (yield* threadManagement.getThreadRecords(threadId, ["runs"])).runs[0]!;
      // The stop is asked for while the provider has not settled it, so the run is still active.
      const at = run.requestedAt;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}-interrupt-request`),
            type: "turn-item.updated",
            threadId,
            runId: run.id,
            occurredAt: at,
            payload: {
              id: TurnItemId.make(`${threadId}-interrupt-request`),
              type: "run_interrupt_request",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 90,
              status: "completed",
              title: "Interrupt requested",
              startedAt: at,
              completedAt: at,
              updatedAt: at,
              message: "Stopped by user",
            },
          },
        ],
      });

      const rejected = yield* threadManagement
        .submitRunOutput({
          threadId,
          commandId: CommandId.make("runtime-layer-stopped-output-submit"),
          json: "{}",
        })
        .pipe(Effect.flip);
      assert.include(String((rejected as { cause?: unknown }).cause), "was stopped");
      const after = yield* threadManagement.getThreadRecords(threadId, ["runs"]);
      assert.isUndefined(after.runs[0]?.output);
    }),
  );
});
