// @effect-diagnostics nodeBuiltinImport:off - suite registration needs the pinned Pi artifact.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { CommandId, MessageId, type OrchestrationV2Run, type RunId } from "@t3tools/contracts";
import {
  ExecutionSnapshotId,
  Revision,
  type PersonaDocumentWriteResult,
} from "@t3tools/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as EffectWorker from "../../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { readContextEvidence } from "../context/contextEvidence.ts";
import { PERSONA_DIRECTORY, blobRelativePath } from "../persona/PersonaFiles.ts";
import { executionDispatchSelection } from "../runtime/executionStart.ts";
import {
  DispatchExecutionSnapshot,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../runtime/executionSnapshots.ts";
import { productionPiLayer } from "./executionRuntime.testkit.ts";
import {
  botId,
  grantProject,
  mainCaller,
  projectA,
  roomCaller,
  seedMainBot,
  seedRoomMember,
  threadId,
} from "../authorization/Authorization.testkit.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { fixture, launch } from "./piGuardedSession.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const layer = Layer.merge(piTestServices, personaRuntimeLayer);
const firstAbout = "ABOUT_REV_ONE";
const secondAbout = "ABOUT_REV_TWO";
const habits = "SELF_HABITS_MARKER_c3e2";
const agentsMarker = "AGENTS_ONCE_MARKER_9d7e";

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
  return { orchestrator, selection, cwd: pi.cwd };
});

const enqueue = Effect.fn("PersonaFreeze.admitTurn")(function* (
  fx: Effect.Success<ReturnType<typeof createBoundThread>>,
  text: string,
  queued = false,
) {
  const snapshotId = ExecutionSnapshotId.make(text);
  expect(
    yield* freezeExecutionSnapshot({
      snapshotId,
      bindingId: mainCaller.bindingId,
      bindingGeneration: mainCaller.generation,
      conversationId: mainCaller.conversationId,
      t3ThreadId: threadId,
      projectId: projectA,
      workspaceIdentity: {
        cwd: fx.cwd,
        cwdSource: "projectRoot",
        trackedRoots: [],
        extraRoots: [],
      },
      modelSelection: fx.selection,
      allowedToolIds: [],
      allowedSkillIds: [],
      toolPolicyRevision: Revision.make(1),
      createdAt: DateTime.formatIso(yield* DateTime.now),
    }),
  ).toBe(true);
  const dispatched = yield* fx.orchestrator
    .dispatch({
      type: "message.dispatch",
      threadId,
      commandId: CommandId.make(text),
      messageId: MessageId.make(text),
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: queued ? "queue_after_active" : "start_immediately" },
    })
    .pipe(Effect.provideService(DispatchExecutionSnapshot, snapshotId));
  const run = dispatched.storedEvents.find(({ event }) => event.type === "run.created")?.event;
  if (run?.type !== "run.created") return yield* Effect.die("Expected an admitted Run.");
  expect(run.payload.status).toBe(queued ? "queued" : "starting");
  return run.payload.id;
});

const awaitRun = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  runId: RunId,
  status: OrchestrationV2Run["status"],
) =>
  orchestrator
    .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
    .pipe(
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
      yield* enqueue(fx, "Keep the first Run active");
      yield* Effect.promise(() => started.promise).pipe(Effect.timeout("15 seconds"));
      const documents = yield* PersonaDocuments;
      committed(yield* documents.editAboutMe({ expectedRevision: null, content: firstAbout }));
      const first = yield* enqueue(fx, "First queued message", true);
      committed(
        yield* documents.editAboutMe({ expectedRevision: Revision.make(1), content: secondAbout }),
      );
      const second = yield* enqueue(fx, "Second queued message", true);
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
      expect(firstText).not.toContain(secondAbout);
      expect(secondText).toContain(secondAbout);
      expect(secondText).not.toContain(firstAbout);
      expect(yield* readContextEvidence(first)).toMatchObject([
        { status: "submitted", personaVersionRefs: { aboutMeVersion: 1 } },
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
      const runId = yield* enqueue(fx, "Never forward this request");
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
      yield* awaitRun(fx.orchestrator, runId, "failed");
      expect(pi.endpoint.requests).toHaveLength(0);
      const evidence = yield* readContextEvidence(runId);
      expect(evidence).toMatchObject([
        {
          status: "unknown",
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
