// @effect-diagnostics nodeBuiltinImport:off - suite registration verifies the artifact path synchronously.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ThreadId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import {
  ExecutionSnapshot,
  ExecutionSnapshotId,
  type OrchestrationV2Run,
} from "@exodus/contracts/execution";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, McpServer } from "effect/ai";

import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as EffectOutbox from "../../../src/execution/engine/journal/EffectOutbox.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../provider/ProviderReplayHarness.ts";
import { ProjectionStoreV2 } from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagement from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as CommandReceiptStore from "../../../src/execution/engine/journal/CommandReceiptStore.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import * as McpInvocationContext from "../../../src/protocol/command/McpInvocationContext.ts";
import * as ThreadSearch from "../../../src/execution/engine/streams/ThreadSearch.ts";
import {
  grantProject,
  mainCaller,
  projectA,
  seedMainBot,
  threadId,
} from "../../access/session/Authorization.testkit.ts";
import { readContextEvidence } from "../../../src/execution/context/contextEvidence.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { listExecutionAdoptions } from "../../../src/execution/binding/executionAdoption.ts";
import {
  DispatchExecutionSnapshot,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { makeExecutionHttp } from "../access/executionHttpTestkit.ts";
import type { ModelReply } from "../model/localModelEndpoint.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { layer as personaRuntimeLayer } from "../persona/personaRuntime.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const layer = Layer.merge(piTestServices, personaRuntimeLayer);
const decodeSnapshot = Schema.decodeSync(
  ExecutionSnapshot.mapFields(({ personaVersionRefs: _refs, ...fields }) => fields),
);

const setup = Effect.fn("ExecutionDispatchFixture.setup")(function* (
  replies: readonly ModelReply[],
) {
  const pi = yield* makePiTestHarness({ replies });
  const http = yield* makeExecutionHttp(Layer.empty);
  const sessions = yield* McpProviderSessions.McpProviderSessions;
  const database = Layer.succeed(SqlClient.SqlClient, yield* SqlClient.SqlClient);
  const projectStore = yield* ProjectStore.ProjectStoreV2.pipe(
    Effect.provide(ProjectStore.layer.pipe(Layer.provide(database))),
  );
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* seedMainBot();
  yield* grantProject("grant-frozen-dispatch");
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
      title: "Loopback provider",
      defaultModelSelection: null,
      scripts: [],
      createdAt: now,
      updatedAt: now,
    },
  });
  const runtime = yield* ProviderReplayHarness.layerWithRegistry(
    { name: "protected-execution-dispatch" },
    ProviderAdapterRegistry.layerFromRuntimeDrivers([pi.runtimeDriver]),
    {
      databaseLayer: database,
      providerInstances: {
        getInstance: (id) => Effect.succeed(id === pi.instanceId ? pi.instance : undefined),
      },
      executionMcp: { registry: http.registry, sessions, documents: yield* PersonaDocuments },
    },
  ).pipe(Layer.build);
  const orchestrator = Context.get(runtime, Orchestrator.OrchestratorV2);
  const threads = yield* ThreadManagement.ThreadManagementService.pipe(
    Effect.provide(
      ThreadManagement.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeedContext(runtime),
            CommandReceiptStore.layer.pipe(Layer.provide(database)),
            ServerSettings.layerTest(),
          ),
        ),
      ),
    ),
  );
  const otherSelection = {
    instanceId: pi.instanceId,
    model: "local-contract/baseline",
    options: [{ id: "thinking", value: "off" }],
  };
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-frozen-thread"),
    threadId,
    projectId: projectA,
    title: "Frozen dispatch",
    modelSelection: otherSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const outbox = Context.get(runtime, EffectOutbox.EffectOutboxV2);
  const events = Context.get(runtime, EventSinkV2);
  return {
    pi,
    orchestrator,
    threads,
    outbox,
    now,
    otherSelection,
    events,
  };
});

type Fixture = Effect.Success<ReturnType<typeof setup>>;

const admitFrozen = Effect.fn("ExecutionDispatchFixture.admitFrozen")(function* (
  { pi, orchestrator, now }: Fixture,
  name: string,
  options: {
    readonly cwd?: string;
    readonly queue?: boolean;
    readonly outputSchema?: { readonly type: "object" };
  } = {},
) {
  const snapshot = decodeSnapshot({
    snapshotId: ExecutionSnapshotId.make(name),
    bindingId: mainCaller.bindingId,
    bindingGeneration: mainCaller.generation,
    conversationId: mainCaller.conversationId,
    projectId: projectA,
    t3ThreadId: threadId,
    workspaceIdentity: {
      cwd: options.cwd ?? pi.cwd,
      cwdSource: "projectRoot",
      trackedRoots: [],
      extraRoots: [],
    },
    modelSelection: { instanceId: pi.instanceId, model: pi.model, effort: "high" },
    allowedToolIds: [],
    allowedSkillIds: [],
    toolPolicyRevision: 1,
    createdAt: now,
  });
  expect(yield* freezeExecutionSnapshot(snapshot)).toBe(true);
  const sent = yield* orchestrator
    .dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(name),
      threadId,
      messageId: MessageId.make(name),
      text: name,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: options.queue ? "queue_after_active" : "start_immediately" },
      ...(options.outputSchema === undefined ? {} : { outputSchema: options.outputSchema }),
    })
    .pipe(Effect.provideService(DispatchExecutionSnapshot, snapshot.snapshotId));
  const created = sent.storedEvents.find(({ event }) => event.type === "run.created")?.event;
  if (created?.type !== "run.created") return yield* Effect.die("Expected a persisted Run");
  const run = created.payload;
  expect(run.status).toBe(options.queue ? "queued" : "starting");
  expect(yield* readExecutionSnapshot({ runId: run.id })).toMatchObject(snapshot);
  return run.id;
});

const waitForRun = (
  { threads, events }: Fixture,
  runId: RunId,
  status: OrchestrationV2Run["status"],
) =>
  events.stream({ bounded: true, threadId, afterSequence: 0, eventType: "run.updated" }).pipe(
    Stream.filter(
      ({ event }) =>
        event.type === "run.updated" &&
        event.payload.id === runId &&
        event.payload.status === status,
    ),
    Stream.runHead,
    Effect.andThen(threads.getThreadRecords(threadId, ["runs"])),
    Effect.map(({ runs }) => runs.find((run) => run.id === runId)),
    Effect.timeout("12 seconds"),
  );

it.live("starts a queued frozen model after a selection change and keeps it through a steer", () =>
  Effect.gen(function* () {
    const received = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const releasePredecessor = Promise.withResolvers<void>();
    const fx = yield* setup([
      { beforeReply: () => releasePredecessor.promise, chunks: [{ text: "Predecessor answer" }] },
      {
        beforeReply: () => {
          received.resolve();
          return release.promise;
        },
        chunks: [{ text: "Initial answer" }],
      },
      { chunks: [{ text: "Steered answer" }] },
    ]);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        releasePredecessor.resolve();
        release.resolve();
      }),
    );
    const predecessor = yield* admitFrozen(fx, "queue-blocker");
    yield* waitForRun(fx, predecessor, "running");
    const runId = yield* admitFrozen(fx, "queued-frozen-turn", { queue: true });
    yield* fx.orchestrator.dispatch({
      type: "thread.model-selection.set",
      commandId: CommandId.make("changed-thread-selection"),
      threadId,
      modelSelection: { ...fx.otherSelection, options: [{ id: "thinking", value: "minimal" }] },
    });
    releasePredecessor.resolve();
    yield* Effect.promise(() => received.promise).pipe(Effect.timeout("12 seconds"));
    yield* waitForRun(fx, runId, "running");
    const steer = {
      type: "message.dispatch",
      threadId,
      text: "$deployment Steer the active turn",
      attachments: [],
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread:steering-agent"),
      modelSelection: fx.otherSelection,
      dispatchMode: { type: "steer_active", targetRunId: runId },
    } as const;
    const refused = yield* fx.orchestrator
      .dispatch({
        ...steer,
        commandId: CommandId.make("steer-with-fresh-context"),
        messageId: MessageId.make("refused-steer"),
        freshContext: true,
      })
      .pipe(Effect.flip);
    expect(refused).toMatchObject({ cause: expect.stringContaining("cannot create a Run") });
    const messageId = MessageId.make("accepted-steer");
    const commandId = CommandId.make("steer-frozen-turn");
    const steered = yield* fx.orchestrator.dispatch({
      ...steer,
      commandId,
      messageId,
    });
    expect(steered.storedEvents.some(({ event }) => event.type === "run.created")).toBe(false);
    const effect = (yield* fx.outbox.listByCommandId(commandId)).find(
      ({ request }) => request.type === "provider-turn.steer",
    );
    if (effect === undefined) return yield* Effect.die("Expected a persisted steer effect");
    yield* fx.outbox.awaitSettled(effect.id).pipe(Effect.timeout("12 seconds"));
    expect(Option.getOrUndefined(yield* fx.outbox.get(effect.id))?.status).toBe("succeeded");
    release.resolve();
    const settled = yield* waitForRun(fx, runId, "completed");
    expect(settled?.modelSelection).toMatchObject({
      model: fx.pi.model,
      options: [{ id: "thinking", value: "high" }],
    });
    const projection = yield* fx.threads.getThreadRecords(threadId, ["runs", "messages"]);
    expect(projection.runs).toHaveLength(2);
    expect(projection.messages.find((message) => message.id === messageId)?.runId).toBe(runId);
    expect(
      fx.pi.endpoint.requests.some(({ body }) => JSON.stringify(body).includes(steer.text)),
    ).toBe(true);
    expect(JSON.stringify(fx.pi.endpoint.requests.at(-1)?.body)).toContain(steer.senderThreadId);
    expect((yield* readContextEvidence(runId)).map(({ status }) => status)).toEqual([
      "submitted",
      "submitted",
    ]);
    for (const request of fx.pi.endpoint.requests) {
      expect(request.body).toMatchObject({ model: "deliberate", reasoning_effort: "high" });
    }
    expect(yield* listExecutionAdoptions(runId)).toMatchObject([
      {
        toolPolicyRevision: 1,
        discrepancies: [],
        provenance: expect.objectContaining({ toolPolicyRevision: "host_enforced" }),
      },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("settles mismatched workspaces before Pi starts or sees a payload", () =>
  Effect.gen(function* () {
    const fx = yield* setup([]);
    const runId = yield* admitFrozen(fx, "retargeted-workspace", {
      cwd: "/not-the-frozen-workspace",
    });
    const run = yield* waitForRun(fx, runId, "failed");
    expect(run?.completedAt).not.toBeNull();
    const projection = yield* fx.threads.getThreadRecords(threadId, ["attempts", "turnItems"]);
    expect(
      projection.attempts.some((attempt) => attempt.runId === runId && attempt.status === "failed"),
    ).toBe(true);
    expect(projection.turnItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "error",
          failure: expect.objectContaining({
            message: expect.stringContaining("workspace_mismatch"),
          }),
        }),
      ]),
    );
    expect(fx.pi.launches).toHaveLength(0);
    expect(fx.pi.endpoint.requestCount).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("rejects an admitted output call after a newer Run becomes active", () =>
  Effect.gen(function* () {
    const firstReply = Promise.withResolvers<void>();
    const secondReply = Promise.withResolvers<void>();
    const fx = yield* setup([
      { beforeReply: () => firstReply.promise, chunks: [{ text: "First result" }] },
      { beforeReply: () => secondReply.promise, chunks: [{ text: "Second result" }] },
    ]);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        firstReply.resolve();
        secondReply.resolve();
      }),
    );
    const outputSchema = { type: "object" } as const;
    const first = yield* admitFrozen(fx, "first-output-turn", { outputSchema });
    yield* waitForRun(fx, first, "running");
    yield* fx.threads.submitRunOutput({
      threadId,
      commandId: CommandId.make("first-turn-result"),
      expectedRunId: first,
      json: "{}",
    });
    firstReply.resolve();
    yield* waitForRun(fx, first, "completed");
    const second = yield* admitFrozen(fx, "second-output-turn", { outputSchema });
    yield* waitForRun(fx, second, "running");
    const context = yield* Layer.build(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(
          Layer.mergeAll(
            NodeCrypto.layer,
            Layer.mock(ProjectionStoreV2)({}),
            Layer.succeed(ThreadManagement.ThreadManagementService, fx.threads),
            Layer.mock(ThreadSearch.ThreadSearch)({}),
          ),
        ),
      ),
    );
    const result = yield* Context.get(context, McpServer.McpServer)
      .callTool({ name: "exodus_submit_output", arguments: { json: '{"late":true}' } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("output-test"),
          capabilities: new Set(["orchestration"] as const),
          issuedAt: 1,
          requestNamespace: "first-turn",
          client: undefined,
          thread: {
            threadId,
            providerInstanceId: fx.pi.instanceId,
            providerSessionId: "authenticated-first",
            execution: {
              runId: first,
              bindingId: mainCaller.bindingId,
              bindingGeneration: mainCaller.generation,
            },
          },
        }),
        Effect.provideService(
          McpSchema.McpServerClient,
          McpSchema.McpServerClient.of({
            clientId: 1,
            protocolVersion: "2025-06-18",
            clientCapabilities: {},
            clientInfo: { name: "output-test", version: "1" },
            initializePayload: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "output-test", version: "1" },
            },
            getClient: Effect.die("The output tool does not call back into MCP"),
          }),
        ),
      );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("authenticated turn is no longer active");
    const rejectedCommit = yield* fx.orchestrator
      .dispatch({
        type: "run.output.submit",
        commandId: CommandId.make("late-first-commit"),
        threadId,
        runId: first,
        value: { late: true },
        requireActiveRun: true,
      })
      .pipe(Effect.flip);
    expect(rejectedCommit).toMatchObject({
      cause: expect.stringContaining("authenticated turn is no longer active"),
    });
    const pending = yield* fx.threads.getThreadRecords(threadId, ["runs"]);
    expect(pending.runs.find((run) => run.id === second)?.output).toBeUndefined();
    expect(pending.runs.find((run) => run.id === first)?.output?.value).toEqual({});
    yield* fx.threads.submitRunOutput({
      threadId,
      commandId: CommandId.make("second-turn-result"),
      expectedRunId: second,
      json: '{"current":true}',
    });
    secondReply.resolve();
    const final = yield* waitForRun(fx, second, "completed");
    expect(final?.output?.value).toEqual({ current: true });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
