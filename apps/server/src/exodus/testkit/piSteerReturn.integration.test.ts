// @effect-diagnostics nodeBuiltinImport:off - suite registration checks the pinned executable.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { ChatAttachmentId, CommandId, MessageId, ProjectId, ThreadId } from "@exodus/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/commands/Orchestrator.ts";
import * as EffectWorker from "../../orchestration-v2/effects/EffectWorker.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/sessions/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

it.live.each(["resume_then_send", "clear_and_send"] as const)(
  "returns an unread native Pi steer to the paused queue before %s",
  (heldQueueDisposition) =>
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
      const runtime = yield* ProviderReplayHarness.layerWithRegistry(
        { name: "native-steer-return", runtimePolicyOverride: { cwd: pi.cwd } },
        ProviderAdapterRegistry.layerFromAdapters([pi.adapter]),
        {
          runEffectWorker: false,
          providerInstances: {
            getInstance: (id) => Effect.succeed(id === pi.instanceId ? pi.instance : undefined),
          },
        },
      ).pipe(Layer.build);
      const orchestrator = Context.get(runtime, Orchestrator.OrchestratorV2);
      const worker = Context.get(runtime, EffectWorker.OrchestrationEffectWorkerV2);
      const drain = worker.drain().pipe(Effect.timeout("12 seconds"));
      const threadId = ThreadId.make("thread:native-steer-return");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:native-steer-return"),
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
      const activeMessageId = MessageId.make("active");
      yield* orchestrator.dispatch({
        ...input,
        commandId: CommandId.make("start"),
        messageId: activeMessageId,
        text: "Hold this active response",
      });
      yield* drain;
      yield* Effect.promise(() => firstRequest.promise).pipe(Effect.timeout("12 seconds"));
      const records = orchestrator.getThreadRecords(threadId, ["runs", "messages"]);
      const active = (yield* records).runs.find((run) => run.userMessageId === activeMessageId);
      if (active?.activeAttemptId == null) return yield* Effect.die("Missing active Pi attempt");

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
      yield* orchestrator.dispatch({
        ...input,
        commandId: CommandId.make("steer"),
        messageId: steerId,
        text: steerText,
        attachments: [image],
        dispatchMode: { type: "steer_active", targetRunId: active.id },
      });
      yield* drain;
      const stop = CommandId.make("stop");
      yield* orchestrator.dispatch({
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
      expect((yield* records).thread.queuePause?.hold?.steerClear).toEqual({
        status: "pending",
        messageIds: [steerId],
      });
      const pending = yield* orchestrator
        .dispatch({ ...next, commandId: CommandId.make("send-before-clear"), heldQueueDisposition })
        .pipe(Effect.flip);
      expect(pending).toMatchObject({
        cause: expect.stringContaining("awaiting steer reconciliation"),
      });
      yield* drain;

      const paused = yield* records;
      expect(paused.thread.queuePause?.hold).toMatchObject({
        interruptCommandId: stop,
        steerClear: { status: "reconciled", messageIds: [steerId] },
      });
      const returned = paused.runs.find((run) => run.userMessageId === steerId);
      expect(returned?.status).toBe("queued");
      expect(paused.messages.find((message) => message.id === steerId)).toMatchObject({
        runId: returned?.id,
        text: steerText,
        attachments: [image],
      });
      expect(pi.endpoint.requests).toHaveLength(1);
      const noDisposition = yield* orchestrator
        .dispatch({ ...next, commandId: CommandId.make("send-without-disposition") })
        .pipe(Effect.flip);
      expect(noDisposition).toMatchObject({
        cause: expect.stringContaining("Choose whether to resume or clear"),
      });
      yield* orchestrator.dispatch({ ...next, heldQueueDisposition });
      yield* EffectWorker.runDaemon.pipe(Effect.provide(runtime), Effect.forkScoped);
      yield* orchestrator.streamStoredEventsFrom({ threadId, afterSequence: 0 }).pipe(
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
      const resumed = heldQueueDisposition === "resume_then_send";
      expect(settled.thread.queuePause?.hold).toBeNull();
      expect(settled.runs.find((run) => run.id === returned?.id)?.status).toBe(
        resumed ? "completed" : "cancelled",
      );
      expect(pi.endpoint.requests).toHaveLength(resumed ? 3 : 2);
      if (resumed) expect(JSON.stringify(pi.endpoint.requests[1]?.body)).toContain(steerText);
      else expect(JSON.stringify(pi.endpoint.requests[1]?.body)).not.toContain(steerText);
      expect(JSON.stringify(pi.endpoint.requests.at(-1)?.body)).toContain(next.text);
    }).pipe(Effect.scoped, Effect.provide(piTestServices)),
);
