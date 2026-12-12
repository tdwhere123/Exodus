// @effect-diagnostics nodeBuiltinImport:off - suite registration needs the pinned Pi artifact.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  ContextHandoffId,
  EventId,
  MessageId,
  RequestId,
  Revision,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId, type OrchestrationV2Run } from "@exodus/contracts/execution";
import { SetBotSkillsConfigCommand, type PersonaDocumentWriteResult } from "@exodus/contracts/bot";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import * as EventSink from "../../../src/execution/engine/commit/EventSink.ts";
import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import { ProjectionStoreV2 } from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { readContextEvidence } from "../../../src/execution/context/contextEvidence.ts";
import {
  PERSONA_DIRECTORY,
  blobRelativePath,
} from "../../../src/bot/persona/storage/PersonaFiles.ts";
import { executionDispatchSelection } from "../../../src/execution/binding/executionStart.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  botId,
  grantProject,
  mainCaller,
  projectA,
  roomCaller,
  seedMainBot,
  seedRoomMember,
  threadId,
} from "../../access/session/Authorization.testkit.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { fixture, launch } from "../pi/piGuardedSession.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const layer = Layer.merge(piTestServices, personaRuntimeLayer);
const firstAbout = "ABOUT_REV_ONE";
const secondAbout = "ABOUT_REV_TWO";
const habits = "SELF_HABITS_MARKER_c3e2";
const agentsMarker = "AGENTS_ONCE_MARKER_9d7e";
const historyMarker = "UNVERIFIED_HISTORICAL_BODY";

const committed = (result: PersonaDocumentWriteResult) => {
  expect(result.kind).toBe("committed");
  if (result.kind !== "committed") throw new Error("expected commit");
  return result.document;
};

const payloadText = (body: unknown) => JSON.stringify(body ?? {});

const createBoundThread = Effect.fn("PersonaFreeze.createBoundThread")(function* (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
) {
  yield* seedMainBot();
  yield* grantProject("grant-production-persona");
  const projects = yield* ProjectService.ProjectService;
  yield* projects.create({
    commandId: CommandId.make("create-persona-project"),
    projectId: projectA,
    workspaceRoot: pi.cwd,
    title: "Persona project",
  });
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const selection = { instanceId: pi.instanceId, model: pi.model, effort: "high" } as const;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-persona-thread"),
    threadId,
    projectId: projectA,
    title: "Persona",
    modelSelection: executionDispatchSelection(selection),
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return { orchestrator, selection, cwd: pi.cwd, projections: yield* ProjectionStoreV2 };
});

const awaitCreatedRun = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  messageId: MessageId,
  queued: boolean,
) =>
  Stream.unwrap(
    Effect.map(EventSink.EventSinkV2, (committedEvents) =>
      committedEvents.stream({
        bounded: true,
        threadId,
        afterSequence: 0,
        eventType: "run.created",
      }),
    ),
  ).pipe(
    Stream.filterMap(({ event }) =>
      event.type === "run.created" && event.payload.userMessageId === messageId
        ? Result.succeed(event.payload)
        : Result.failVoid,
    ),
    Stream.runHead,
    Effect.timeout("15 seconds"),
    Effect.map((run) => {
      const admitted = Option.getOrThrow(run);
      expect(admitted.status).toBe(queued ? "queued" : "starting");
      return admitted.id;
    }),
  );

const snapshotFor = (
  { cwd, selection }: Effect.Success<ReturnType<typeof createBoundThread>>,
  text: string,
  createdAt: string,
) => ({
  snapshotId: ExecutionSnapshotId.make(text),
  bindingId: mainCaller.bindingId,
  bindingGeneration: mainCaller.generation,
  conversationId: mainCaller.conversationId,
  t3ThreadId: threadId,
  projectId: projectA,
  workspaceIdentity: { cwd, cwdSource: "projectRoot" as const, trackedRoots: [], extraRoots: [] },
  modelSelection: selection,
  allowedToolIds: [],
  allowedSkillIds: [],
  toolPolicyRevision: Revision.make(1),
  createdAt,
});

const enqueue = Effect.fn("PersonaFreeze.admitTurn")(function* (
  fx: Effect.Success<ReturnType<typeof createBoundThread>>,
  text: string,
  queued = false,
) {
  const admission = yield* CommandAdmission;
  const createdAt = DateTime.formatIso(yield* DateTime.now);
  const messageId = MessageId.make(text);
  const receipt = yield* admission.admit(
    {
      requestId: RequestId.make(text),
      command: SetBotSkillsConfigCommand,
      expectedVersion: null,
      payload: { botId, skills: [] },
    },
    Effect.succeed({
      value: [],
      changes: [],
      effects: [
        {
          threadId,
          snapshot: snapshotFor(fx, text, createdAt),
          request: {
            type: "exodus.native.dispatch",
            create: null,
            message: {
              type: "message.dispatch",
              messageId,
              text,
              attachments: [],
              createdBy: "user",
              creationSource: "web",
              dispatchMode: { type: queued ? "queue_after_active" : "start_immediately" },
            },
          },
        },
      ],
    }),
  );
  expect(receipt.outcome).toMatchObject({ kind: "success" });
  return awaitCreatedRun(fx.orchestrator, messageId, queued);
});

const storeUnverifiedHandoff = Effect.fn("PersonaFreeze.storeUnverifiedHandoff")(function* (
  projections: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
  runId: RunId,
  summaryText = historyMarker,
) {
  const projection = yield* projections.getThreadRecords(threadId, ["runs"], { runIds: [runId] });
  const run = projection.runs[0];
  if (run?.providerThreadId == null) return yield* Effect.die("Missing queued provider thread.");
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  yield* sink.write({
    events: [
      {
        id: EventId.make(`handoff:${runId}`),
        type: "context-handoff.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: ContextHandoffId.make("unverified-history"),
          threadId,
          targetRunId: runId,
          fromProviderThreadIds: [],
          toProviderThreadId: run.providerThreadId,
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          status: "ready",
          summaryMessageId: null,
          summaryText,
          createdByProviderInstanceId: null,
          createdAt: now,
          updatedAt: now,
        },
      },
    ],
  });
});

const awaitRun = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  runId: RunId,
  status: OrchestrationV2Run["status"],
) =>
  Stream.unwrap(
    Effect.map(EventSink.EventSinkV2, (committedEvents) =>
      committedEvents.stream({
        bounded: true,
        threadId,
        afterSequence: 0,
        eventType: "run.updated",
      }),
    ),
  ).pipe(
    Stream.filter(
      ({ event }) =>
        event.type === "run.updated" &&
        event.payload.id === runId &&
        event.payload.status === status,
    ),
    Stream.runHead,
    Effect.timeout("15 seconds"),
  );

it.live("uses the persona revisions accepted by the production queue for each Pi turn", () =>
  Effect.gen(function* () {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pi = yield* makePiTestHarness({
      replies: [
        {
          beforeReply: () => {
            started.resolve();
            return release.promise;
          },
          chunks: [{ text: "Blocker" }],
        },
        { chunks: [{ text: "Used first revision" }] },
        { chunks: [{ text: "Used second revision" }] },
      ],
    });
    yield* Effect.gen(function* () {
      yield* Effect.addFinalizer(() => Effect.sync(() => release.resolve()));
      const fx = yield* createBoundThread(pi);
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      yield* yield* enqueue(fx, "Keep the first Run active");
      yield* Effect.promise(() => started.promise).pipe(Effect.timeout("15 seconds"));
      const documents = yield* PersonaDocuments;
      committed(yield* documents.editAboutMe({ expectedRevision: null, content: firstAbout }));
      const firstDispatch = yield* enqueue(fx, "First queued message", true);
      committed(
        yield* documents.editAboutMe({ expectedRevision: Revision.make(1), content: secondAbout }),
      );
      const secondDispatch = yield* enqueue(fx, "Second queued message", true);
      const first = yield* firstDispatch;
      const second = yield* secondDispatch;
      yield* storeUnverifiedHandoff(fx.projections, first);
      for (const [runId, revision] of [
        [first, 1],
        [second, 2],
      ] as const) {
        expect(yield* readExecutionSnapshot({ runId })).toMatchObject({
          personaVersionRefs: { aboutMeVersion: revision },
        });
      }
      expect(pi.endpoint.requests).toHaveLength(1);
      release.resolve();
      yield* awaitRun(fx.orchestrator, first, "completed");
      yield* awaitRun(fx.orchestrator, second, "completed");
      expect(pi.endpoint.requests).toHaveLength(3);
      const firstText = payloadText(pi.endpoint.requests[1]?.body);
      const secondText = payloadText(pi.endpoint.requests[2]?.body);
      expect(firstText).toContain(firstAbout);
      expect(firstText).not.toContain(historyMarker);
      expect(firstText).not.toContain(secondAbout);
      expect(secondText).toContain(secondAbout);
      expect(secondText).not.toContain(firstAbout);
      expect(yield* readContextEvidence(first)).toMatchObject([
        {
          status: "submitted",
          personaVersionRefs: { aboutMeVersion: 1 },
          excludedMaterials: [{ reason: "unverified_handoff_source" }],
        },
      ]);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);

it.live("retains the native session when protected recovery excludes an oversized handoff", () =>
  Effect.gen(function* () {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pi = yield* makePiTestHarness({
      replies: [
        {
          promptTokens: 64_000,
          chunks: [{ text: "Prior native answer" }],
          beforeReply: () => {
            started.resolve();
            return release.promise;
          },
        },
        { chunks: [{ text: "Resumed native answer" }] },
      ],
    });
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.writeFileString(
      path.join(pi.agentDir, "settings.json"),
      '{"compaction":{"enabled":false}}',
    );
    yield* Effect.gen(function* () {
      yield* Effect.addFinalizer(() => Effect.sync(release.resolve));
      const fx = yield* createBoundThread(pi);
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const first = yield* yield* enqueue(fx, "Prior native message");
      yield* Effect.promise(() => started.promise).pipe(Effect.timeout("15 seconds"));
      const second = yield* yield* enqueue(fx, "Continue the native conversation", true);
      yield* storeUnverifiedHandoff(fx.projections, second, historyMarker.repeat(2_000));
      release.resolve();
      yield* awaitRun(fx.orchestrator, second, "completed");
      const { attempts } = yield* fx.projections.getThreadRecords(threadId, ["attempts"], {
        runIds: [first, second],
      });
      const firstNative = attempts.find(({ runId }) => runId === first)?.nativeThreadId;
      expect(firstNative).toBeTruthy();
      expect(attempts.find(({ runId }) => runId === second)?.nativeThreadId).toBe(firstNative);
      const body = payloadText(pi.endpoint.requests[1]?.body);
      expect(body).toContain("Prior native message");
      expect(body).not.toContain(historyMarker);
      expect(yield* readContextEvidence(second)).toMatchObject([
        { status: "submitted", excludedMaterials: [{ reason: "unverified_handoff_source" }] },
      ]);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);

it.live("records a tampered frozen persona rejection from the production turn starter", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness();
    yield* Effect.gen(function* () {
      const fx = yield* createBoundThread(pi);
      const documents = yield* PersonaDocuments;
      const written = committed(
        yield* documents.editAboutMe({ expectedRevision: null, content: firstAbout }),
      );
      const dispatched = yield* enqueue(fx, "Never forward this request");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(
        path.join(
          stateDir,
          PERSONA_DIRECTORY,
          blobRelativePath({ kind: "user" }, "about_me", written.digest!),
        ),
        "tampered",
      );
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const runId = yield* dispatched;
      yield* awaitRun(fx.orchestrator, runId, "failed");
      expect(pi.endpoint.requests).toHaveLength(0);
      const evidence = yield* readContextEvidence(runId);
      expect(evidence).toMatchObject([
        {
          status: "rejected",
          rejection: "persona_load_fault",
          personaVersionRefs: { aboutMeVersion: 1 },
        },
      ]);
      expect(JSON.stringify(evidence)).not.toContain("Never forward this request");
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);

it.live("carries habits across segments and loads project agents once", () =>
  Effect.gen(function* () {
    const pi = yield* fixture(
      [{ chunks: [{ text: "Main segment" }] }, { chunks: [{ text: "Room segment" }] }],
      { contextFiles: true },
    );
    const documents = yield* PersonaDocuments;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.writeFileString(
      path.join(pi.harness.cwd, "AGENTS.md"),
      `# Project agents\n${agentsMarker}\n`,
    );
    committed(yield* documents.updateSelfHabits({ botId, expectedRevision: null, change: habits }));
    yield* seedRoomMember();
    const main = yield* launch(pi, { ordinal: 1 });
    yield* main.start("Remember the stored habit.");
    expect(yield* main.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    const room = yield* launch(pi, { caller: roomCaller, ordinal: 1 });
    yield* room.start("Continue with the same Bot identity.");
    expect(yield* room.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(pi.harness.endpoint.requests).toHaveLength(2);
    for (const request of pi.harness.endpoint.requests) {
      const text = payloadText(request.body);
      expect(text).toContain(habits);
      expect(text.split(agentsMarker)).toHaveLength(2);
    }
  }).pipe(Effect.provide(layer)),
);
