import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
// @effect-diagnostics nodeBuiltinImport:off - suite registration checks the pinned executable.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { expect, it } from "@effect/vitest";
import { ChatAttachmentId } from "@exodus/contracts/content";
import { CommandId, EventId, MessageId, Revision } from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId, type ExecutionServerCommand } from "@exodus/contracts/execution";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as TestProviderAdapterRegistry from "../provider/ProviderAdapterRegistry.testkit.ts";
import * as ProviderReplayHarness from "../provider/ProviderReplayHarness.ts";
import {
  grantProject,
  mainCaller,
  projectA,
  seedMainBot,
  threadId,
} from "../../access/session/Authorization.testkit.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import {
  DispatchExecutionSnapshot,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { makeExecutionHttp } from "../access/executionHttpTestkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";
import { layer as personaRuntimeLayer } from "../persona/personaRuntime.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const layer = Layer.mergeAll(
  piTestServices,
  personaRuntimeLayer,
  ServerConfig.layerTest(process.cwd(), { prefix: "native-steer-return-" }).pipe(
    Layer.provide(piTestServices),
  ),
);

it.live.each(["resume_then_send", "clear_and_send"] as const)(
  "returns an unread native Pi steer to the bound Main queue before %s",
  (action) =>
    Effect.gen(function* () {
      const firstRequest = Promise.withResolvers<void>();
      const releaseFirst = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        modelOptions: { input: ["text", "image"] },
        replies: [
          {
            beforeReply: () => {
              firstRequest.resolve();
              return releaseFirst.promise;
            },
            chunks: [{ text: "This turn should be interrupted" }],
          },
          { chunks: [{ text: "Queue processed" }] },
          { chunks: [{ text: "New message processed" }] },
        ],
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => releaseFirst.resolve()));
      const http = yield* makeExecutionHttp(Layer.empty);
      const database = Layer.succeed(SqlClient.SqlClient, yield* SqlClient.SqlClient);
      const projectStore = yield* ProjectStore.ProjectStoreV2.pipe(
        Effect.provide(ProjectStore.layer.pipe(Layer.provide(database))),
      );
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* seedMainBot();
      yield* grantProject("grant-steer-return");
      yield* projectStore.apply({
        sequence: 0,
        eventId: EventId.make("seed-project"),
        aggregateKind: "project",
        aggregateId: projectA,
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId: projectA,
          workspaceRoot: pi.cwd,
          title: "Native steer return",
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        },
      });
      const runtime = yield* ProviderReplayHarness.layerWithRegistry(
        { name: "native-steer-return" },
        TestProviderAdapterRegistry.layerFromAdapters([
          TestProviderAdapterRegistry.makeRuntimeEntryFromDriver(pi.runtimeDriver),
        ]),
        {
          databaseLayer: database,
          runEffectWorker: false,
          providerInstances: {
            getInstance: (id) => Effect.succeed(id === pi.instanceId ? pi.instance : undefined),
          },
          executionMcp: {
            registry: http.registry,
            sessions: yield* McpProviderSessions.McpProviderSessions,
            documents: yield* PersonaDocuments,
          },
        },
      ).pipe(Layer.build);
      const orchestrator = Context.get(runtime, InternalCommandWrites);
      const events = Context.get(runtime, EventSinkV2);
      const worker = Context.get(runtime, EffectWorker.OrchestrationEffectWorkerV2);
      const drain = worker.drain().pipe(Effect.timeout("12 seconds"));
      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: projectA,
        title: "Native steer return",
        modelSelection: { instanceId: pi.instanceId, model: pi.model },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const input = {
        type: "message.dispatch",
        threadId,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      } as const;
      const freeze = Effect.fn("SteerReturnFixture.freeze")(function* (id: string) {
        const snapshotId = ExecutionSnapshotId.make(id);
        expect(
          yield* freezeExecutionSnapshot({
            snapshotId,
            bindingId: mainCaller.bindingId,
            bindingGeneration: mainCaller.generation,
            conversationId: mainCaller.conversationId,
            projectId: projectA,
            t3ThreadId: threadId,
            workspaceIdentity: {
              cwd: pi.cwd,
              cwdSource: "projectRoot",
              trackedRoots: [],
              extraRoots: [],
            },
            modelSelection: { instanceId: pi.instanceId, model: pi.model, effort: "high" },
            allowedToolIds: [],
            allowedSkillIds: [],
            toolPolicyRevision: Revision.make(1),
            createdAt: now,
          }),
        ).toBe(true);
        return snapshotId;
      });
      const dispatchFrozen = (
        command: Extract<ExecutionServerCommand, { type: "message.dispatch" }>,
        snapshotId: ExecutionSnapshotId,
      ) => orchestrator(command).pipe(Effect.provideService(DispatchExecutionSnapshot, snapshotId));
      const activeMessageId = MessageId.make("active");
      const first = {
        ...input,
        commandId: CommandId.make("start"),
        messageId: activeMessageId,
        text: "Hold this active response",
      };
      const unbound = yield* orchestrator({
        ...first,
        commandId: CommandId.make("start-without-frozen-snapshot"),
      }).pipe(Effect.flip);
      expect(unbound).toMatchObject({ cause: expect.stringContaining("Protected execution") });
      yield* dispatchFrozen(first, yield* freeze("active-snapshot"));
      yield* drain;
      yield* Effect.promise(() => firstRequest.promise).pipe(Effect.timeout("12 seconds"));
      const projections = Context.get(runtime, ProjectionStoreV2);
      const records = projections.getThreadRecords(threadId, ["runs", "messages"]);
      const active = (yield* records).runs.find((run) => run.userMessageId === activeMessageId);
      if (active?.activeAttemptId == null) return yield* Effect.die("Missing active Pi attempt");
      const activeSnapshot = yield* readExecutionSnapshot({ runId: active.id });
      if (activeSnapshot === undefined) return yield* Effect.die("Missing frozen Main snapshot");

      const steerId = MessageId.make("unread");
      const steerText = "Return this exact unread instruction";
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK94AAAAASUVORK5CYII=",
        "base64",
      );
      const image = {
        type: "image",
        id: ChatAttachmentId.make("steer-image"),
        name: "steer.png",
        mimeType: "image/png",
        sizeBytes: png.byteLength,
      } as const;
      const imagePath = pi.resolveAttachmentPath(image);
      if (imagePath === null) return yield* Effect.die("Missing attachment path in test host");
      yield* (yield* FileSystem.FileSystem).writeFile(imagePath, png);
      yield* orchestrator({
        ...input,
        commandId: CommandId.make("steer"),
        messageId: steerId,
        text: steerText,
        attachments: [image],
        dispatchMode: { type: "steer_active", targetRunId: active.id },
      });
      yield* drain;
      const stop = CommandId.make("stop");
      yield* orchestrator({
        type: "run.interrupt",
        commandId: stop,
        threadId,
        runId: active.id,
        expectedVersion: active.activeAttemptId,
      });
      const next = {
        ...input,
        commandId: CommandId.make("send-with-disposition"),
        messageId: MessageId.make("next"),
        text: "Process the new message",
      };
      const { queuePause } = (yield* records).thread;
      if (queuePause === undefined) return yield* Effect.die("Missing user-stop pause");
      const heldQueueDisposition = { action, expectedPauseVersion: queuePause.version };
      const nextSnapshotId = yield* freeze("next-snapshot");
      expect(queuePause.hold?.steerClear).toEqual({
        status: "pending",
        messageIds: [steerId],
      });
      const pending = yield* dispatchFrozen(
        { ...next, commandId: CommandId.make("send-before-clear"), heldQueueDisposition },
        nextSnapshotId,
      ).pipe(Effect.flip);
      expect(pending).toMatchObject({
        cause: expect.stringContaining("awaiting steer reconciliation"),
      });
      yield* EffectWorker.runDaemon.pipe(Effect.provide(runtime), Effect.forkScoped);
      yield* events.stream({ bounded: true, threadId, afterSequence: 0 }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "thread.queue-pause-updated" &&
            event.payload.hold?.interruptCommandId === stop &&
            event.payload.hold.steerClear.status === "reconciled",
        ),
        Stream.runHead,
        Effect.timeout("12 seconds"),
      );

      const paused = yield* records;
      expect(paused.thread.queuePause?.hold).toMatchObject({
        interruptCommandId: stop,
        steerClear: { status: "reconciled", messageIds: [steerId] },
      });
      const returned = paused.runs.find((run) => run.userMessageId === steerId);
      if (returned === undefined) return yield* Effect.die("Missing returned steer Run");
      expect(returned.status).toBe("queued");
      const returnedSnapshot = yield* readExecutionSnapshot({ runId: returned.id });
      expect(returnedSnapshot?.snapshotId).not.toBe(activeSnapshot.snapshotId);
      expect(returnedSnapshot).toEqual({
        ...activeSnapshot,
        snapshotId: returnedSnapshot?.snapshotId,
      });
      expect(paused.messages.find((message) => message.id === steerId)).toMatchObject({
        runId: returned.id,
        text: steerText,
        attachments: [image],
      });
      expect(pi.endpoint.requests).toHaveLength(1);
      const noDisposition = yield* dispatchFrozen(
        { ...next, commandId: CommandId.make("send-without-disposition") },
        nextSnapshotId,
      ).pipe(Effect.flip);
      expect(noDisposition).toMatchObject({
        cause: expect.stringContaining("Choose whether to resume or clear"),
      });
      yield* dispatchFrozen({ ...next, heldQueueDisposition }, nextSnapshotId);
      yield* events.stream({ bounded: true, threadId, afterSequence: 0 }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "run.updated" &&
            event.payload.userMessageId === next.messageId &&
            event.payload.status === "completed",
        ),
        Stream.runHead,
        Effect.timeout("12 seconds"),
      );
      const settled = yield* records;
      const resumed = action === "resume_then_send";
      expect(settled.thread.queuePause?.hold).toBeNull();
      expect(settled.runs.filter((run) => run.userMessageId === steerId)).toMatchObject([
        { id: returned.id, status: resumed ? "completed" : "cancelled" },
      ]);
      expect(settled.runs.filter((run) => run.userMessageId === next.messageId)).toMatchObject([
        { status: "completed" },
      ]);
      expect(pi.endpoint.requests).toHaveLength(resumed ? 3 : 2);
      if (resumed) expect(JSON.stringify(pi.endpoint.requests[1]?.body)).toContain(steerText);
      else expect(JSON.stringify(pi.endpoint.requests[1]?.body)).not.toContain(steerText);
      expect(JSON.stringify(pi.endpoint.requests.at(-1)?.body)).toContain(next.text);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
