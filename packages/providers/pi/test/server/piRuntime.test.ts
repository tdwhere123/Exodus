import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ChatAttachmentId, ChatFileAttachment } from "@exodus/contracts/content";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import {
  BindingId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  AgentRuntimeSessionError,
  ExecutionPermitPort,
  McpEndpointPort,
  ResourceTrackerPort,
  type AgentRuntimeEvent,
  type AgentRuntimeSession,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import * as HostProcess from "@exodus/shared/HostProcess";
import { makePiRuntimeDriver } from "../../src/server/piRuntime.ts";
import { PiTransportGuardUnavailable } from "../../src/server/protocol/transportGuard.ts";
import { runtimePortsLayer } from "./runtimePorts.testkit.ts";
import { buildInitialPiProviderSnapshot } from "../../src/server/session/status.ts";
import * as TestProviderHost from "@exodus/provider-testing/TestProviderHost";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  setFileToolPhaseListener,
  notePiFileToolPhase,
  type FileToolPhaseNote,
} from "../../src/server/execution/fileToolPhase.ts";
import { PiSettings } from "../../src/settings.ts";

it.effect("does not publish project writer phases for personal scratch tools", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const notes: FileToolPhaseNote[] = [];
      setFileToolPhaseListener((note) =>
        Effect.sync(() => {
          notes.push(note);
        }),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => setFileToolPhaseListener(undefined)));
      const base = {
        toolCallId: "native-write",
        toolName: "write",
        args: { path: "review-note.txt" },
        cwd: "/scratch/owned",
        threadId: "scratch-thread",
        runId: "scratch-run",
        attemptId: "scratch-attempt",
      };
      yield* notePiFileToolPhase({ ...base, phase: "start", projectId: null });
      yield* notePiFileToolPhase({ ...base, phase: "end", projectId: null, succeeded: true });
      assert.deepStrictEqual(notes, []);
      yield* notePiFileToolPhase({ ...base, phase: "start", projectId: "real-project" });
      yield* notePiFileToolPhase({
        ...base,
        phase: "end",
        projectId: "real-project",
        succeeded: true,
      });
      assert.deepStrictEqual(
        notes.map((note) => [note.projectId, note.phase]),
        [
          ["real-project", "start"],
          ["real-project", "end"],
        ],
      );
    }),
  ),
);

const decodeRpcLine = Schema.decodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodePiSettings = Schema.decodeSync(PiSettings);
const isSessionError = Schema.is(AgentRuntimeSessionError);
const isPiTransportGuardUnavailable = Schema.is(PiTransportGuardUnavailable);
const encoder = new TextEncoder();

interface FakePiHarness {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly received: Array<Record<string, unknown>>;
  readonly pushEvent: (record: Record<string, unknown>) => Effect.Effect<void>;
  readonly awaitRequest: (
    predicate: (req: Record<string, unknown>) => boolean,
  ) => Effect.Effect<Record<string, unknown>>;
}

const makeFakePiHarness = (defer?: "compact" | "compactAndPrompts"): Effect.Effect<FakePiHarness> =>
  Effect.sync(() => {
    const received: Array<Record<string, unknown>> = [];
    const waiters: Array<{
      readonly predicate: (req: Record<string, unknown>) => boolean;
      readonly done: Deferred.Deferred<Record<string, unknown>>;
    }> = [];
    let activeStdout: Queue.Queue<Uint8Array> | undefined;
    const entries = [
      { id: "e1", parentId: null, type: "message", timestamp: "2026-01-01T00:00:00.000Z" },
    ];

    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        assert.isTrue(ChildProcess.isStandardCommand(command));
        if (!ChildProcess.isStandardCommand(command))
          return yield* Effect.die("unexpected pipeline");
        const isVersion = command.args.includes("--version");
        const stdout = yield* Queue.unbounded<Uint8Array>();
        if (!isVersion) activeStdout = stdout;
        const emitLine = (obj: Record<string, unknown>) =>
          Queue.offer(stdout, encoder.encode(`${JSON.stringify(obj)}\n`)).pipe(Effect.asVoid);

        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(999_999_998),
          exitCode: isVersion ? Effect.succeed(ChildProcessSpawner.ExitCode(0)) : Effect.never,
          isRunning: Effect.succeed(!isVersion),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.forEach((chunk: Uint8Array) =>
            Effect.gen(function* () {
              for (const raw of new TextDecoder().decode(chunk).split("\n")) {
                const line = raw.trim();
                if (!line) continue;
                const req = decodeRpcLine(line);
                received.push(req);
                for (let i = waiters.length - 1; i >= 0; i--) {
                  const waiter = waiters[i]!;
                  if (waiter.predicate(req)) {
                    waiters.splice(i, 1);
                    yield* Deferred.succeed(waiter.done, req);
                  }
                }
                const type = String(req.type ?? "");
                if (defer && type === "compact") continue;
                if (defer === "compactAndPrompts" && type === "prompt") continue;
                const data =
                  type === "get_state"
                    ? {
                        sessionId: "native-pi-sess-1",
                        exodusExecutionLocation: { host: "pi-test", cwd: "/actual/pi-session" },
                        sessionFile: "/tmp/pi-sess-1.jsonl",
                        model: { provider: "anthropic", id: "claude-sonnet-4-5" },
                        thinkingLevel: "medium",
                        isStreaming: false,
                        isCompacting: false,
                      }
                    : type === "get_available_models"
                      ? {
                          models: [
                            {
                              provider: "anthropic",
                              id: "claude-sonnet-4-5",
                              contextWindow: 200_000,
                            },
                          ],
                        }
                      : type === "get_commands"
                        ? { commands: [] }
                        : type === "get_entries"
                          ? { leafId: "e1", entries }
                          : type === "compact"
                            ? {
                                summary: "compacted summary",
                                tokensBefore: 1200,
                                firstKeptEntryId: "e1",
                              }
                            : type === "fork" || type === "clone"
                              ? { cancelled: false }
                              : req.streamingBehavior
                                ? { disposition: "queued" }
                                : {};
                yield* emitLine({
                  type: "response",
                  ...(req.id !== undefined ? { id: req.id } : {}),
                  command: type,
                  success: true,
                  data,
                });
              }
            }),
          ),
          stdout: isVersion
            ? Stream.succeed(encoder.encode("pi 1.12.0\n"))
            : Stream.fromQueue(stdout),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );

    return {
      spawner,
      received,
      pushEvent: (record: Record<string, unknown>) =>
        activeStdout
          ? Queue.offer(activeStdout, encoder.encode(`${JSON.stringify(record)}\n`)).pipe(
              Effect.asVoid,
            )
          : Effect.void,
      awaitRequest: (predicate) =>
        Effect.gen(function* () {
          const existing = received.find(predicate);
          if (existing) return existing;
          const done = yield* Deferred.make<Record<string, unknown>>();
          waiters.push({ predicate, done });
          return yield* Deferred.await(done);
        }),
    } satisfies FakePiHarness;
  });

const driverKind = ProviderDriverKind.make("pi");
const instanceId = ProviderInstanceId.make("pi");
const threadId = ThreadId.make("thread-pi-runtime-test");

const buildDriver = Effect.fn("PiRuntimeTest.buildDriver")(function* (
  completeResult = "generated",
  settings: Partial<PiSettings> = {},
) {
  const host = yield* ProviderHost.ProviderHost;
  const piSettings = decodePiSettings({ enabled: true, ...settings });
  const draft = yield* buildInitialPiProviderSnapshot(piSettings);
  return makePiRuntimeDriver({
    instanceId,
    settings: piSettings,
    processEnv: {
      PI_CODING_AGENT_DIR: "/tmp/pi-agent-test",
      PI_CODING_AGENT_SESSION_DIR: "/tmp/pi-sess-test",
    },
    host,
    ports: {
      permit: yield* ExecutionPermitPort,
      tracker: yield* ResourceTrackerPort,
      mcp: yield* McpEndpointPort,
    },
    listCatalogSnapshot: Effect.succeed({
      ...draft,
      instanceId,
      driver: driverKind,
      status: "ready",
    }),
    completeText: (req) => Effect.succeed({ text: `${completeResult}:${req.prompt}` }),
  });
});

const baseOpenInput = {
  sessionId: "prov-sess-1",
  threadId,
  instanceId,
  environmentId: EnvironmentId.make("local"),
  cwd: process.cwd(),
  modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
};

const baseLayer = TestProviderHost.layer({
  cwd: process.cwd(),
  settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
  runBackgroundWork: false,
}).pipe(Layer.provideMerge(runtimePortsLayer), Layer.provideMerge(NodeServices.layer));

describe("AgentRuntimeProtocol PiRuntimeDriver", () => {
  it.layer(baseLayer)("protocol ops, normalized events, and Host Ports", (it) => {
    it.effect(
      "preserves the guard's host or bundled-runtime diagnosis when opening a session",
      () =>
        Effect.gen(function* () {
          const identity = {
            runId: RunId.make("run-guard-diagnostic"),
            bindingId: BindingId.make("bind-guard-diagnostic"),
            bindingGeneration: 1,
          };
          const spawner = ChildProcessSpawner.make(() => Effect.die("Unexpected Pi launch"));
          for (const [platform, architecture, binaryPath, reason] of [
            ["win32", "x64", "/private/custom/pi", "bundled_runtime_required"],
            ["darwin", "x64", "/private/custom/pi", "bundled_runtime_required"],
            ["darwin", "arm64", "/private/custom/pi", "bundled_runtime_required"],
            ["win32", "arm64", "pi", "unsupported_host"],
            ["darwin", "arm", "pi", "unsupported_host"],
          ] as const) {
            const driver = yield* buildDriver("generated", { binaryPath });
            const error = yield* driver
              .openSession({
                ...baseOpenInput,
                executionIdentity: identity,
                mcpConfig: {
                  environmentId: baseOpenInput.environmentId,
                  threadId,
                  providerSessionId: baseOpenInput.sessionId,
                  providerInstanceId: instanceId,
                  endpoint: "http://127.0.0.1:41000/mcp",
                  authorizationHeader: "Bearer fixture-token",
                  browserToolsAvailable: false,
                  execution: {
                    ...identity,
                    barrierEndpoint: "http://127.0.0.1:41000/barrier",
                    barrierToken: "fixture-token",
                  },
                },
              })
              .pipe(
                Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                Effect.provideService(HostProcess.Platform, platform),
                Effect.provideService(HostProcess.Architecture, architecture),
                Effect.flip,
              );
            if (
              error._tag !== "AgentRuntimeUnavailableError" ||
              !isPiTransportGuardUnavailable(error.cause)
            ) {
              return assert.fail("Expected the runtime to preserve the guard diagnosis");
            }
            assert.equal(error.cause.reason, reason);
            assert.equal(error.detail, error.cause.message);
            assert.notInclude(error.detail, "/private/custom/pi");
            assert.notInclude(error.detail, "WSL2");
          }
        }).pipe(Effect.scoped),
    );

    it.effect(
      "wires ExecutionPermitPort + ResourceTrackerPort + McpEndpointPort, executes all 10 ops, and emits normalized events",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* makeFakePiHarness();
            let trackedAgentCount = 0;
            let releasedAgentCount = 0;
            let trackedRoots = 0;
            let releasedRoots = 0;
            let mcpReads = 0;
            let armedContexts = 0;
            let registeredSteers = 0;
            let finishedContexts = 0;
            let finishedSteers = 0;
            const fileToolNotes: Array<FileToolPhaseNote> = [];
            setFileToolPhaseListener((note) =>
              Effect.sync(() => {
                fileToolNotes.push(note);
              }),
            );
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => setFileToolPhaseListener(undefined)),
            );

            const portsLayer = Layer.mergeAll(
              Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, harness.spawner),
              Layer.succeed(ExecutionPermitPort, {
                fromSessionConfig: () => ({
                  runIdentity: {
                    runId: RunId.make("run-1"),
                    bindingId: BindingId.make("bind-1"),
                    bindingGeneration: 1,
                  },
                  barrierEndpoint: "http://127.0.0.1:41000/barrier",
                  barrierToken: "test-barrier-token",
                  armContext: () =>
                    Effect.sync(() => {
                      armedContexts += 1;
                      return "deliv-main-1";
                    }),
                  registerSteerContext: () =>
                    Effect.sync(() => {
                      registeredSteers += 1;
                      return true;
                    }),
                  finishSteerContext: () =>
                    Effect.sync(() => {
                      finishedSteers += 1;
                    }),
                  finishContext: () =>
                    Effect.sync(() => {
                      finishedContexts += 1;
                    }),
                }),
              }),
              Layer.succeed(ResourceTrackerPort, {
                trackAgent: () => {
                  trackedAgentCount += 1;
                  return () => {
                    releasedAgentCount += 1;
                  };
                },
                trackLocalPiRoot: () =>
                  Effect.sync(() => {
                    trackedRoots += 1;
                  }).pipe(
                    Effect.as(
                      Effect.sync(() => {
                        releasedRoots += 1;
                      }),
                    ),
                  ),
              }),
              Layer.succeed(McpEndpointPort, {
                readActive: (activeThreadId) =>
                  Effect.sync(() => {
                    mcpReads += 1;
                    return {
                      environmentId: baseOpenInput.environmentId,
                      threadId: activeThreadId,
                      providerSessionId: "prov-sess-1",
                      providerInstanceId: instanceId,
                      endpoint: "http://127.0.0.1:41000/mcp",
                      authorizationHeader: "Bearer test-token",
                      browserToolsAvailable: false,
                      execution: {
                        runId: RunId.make("run-1"),
                        bindingId: BindingId.make("bind-1"),
                        bindingGeneration: 1,
                        barrierEndpoint: "http://127.0.0.1:41000/barrier",
                        barrierToken: "test-barrier-token",
                      },
                    };
                  }),
              }),
            );

            const driver = yield* buildDriver("summary").pipe(Effect.provide(portsLayer));
            assert.strictEqual(driver.driverKind, "pi");
            const cat = yield* driver.listCatalog({});
            assert.strictEqual(cat.provider.instanceId, instanceId);
            const textGen = yield* driver.completeText({
              cwd: process.cwd(),
              prompt: "hello",
              modelSelection: baseOpenInput.modelSelection,
            });
            assert.strictEqual(textGen.text, "summary:hello");

            const collected: Array<AgentRuntimeEvent> = [];
            const settled = yield* Deferred.make<void>();
            let session!: AgentRuntimeSession;

            yield* Effect.scoped(
              Effect.gen(function* () {
                const denied = yield* Effect.flip(
                  driver.openSession({
                    ...baseOpenInput,
                    executionIdentity: {
                      runId: RunId.make("run-1"),
                      bindingId: BindingId.make("bind-1"),
                      bindingGeneration: 2,
                    },
                  }),
                );
                assert.strictEqual(denied._tag, "AgentRuntimeSessionError");
                assert.strictEqual(trackedAgentCount, 0);
                session = yield* driver
                  .openSession({
                    ...baseOpenInput,
                    projectId: ProjectId.make("proj-1"),
                    executionIdentity: {
                      runId: RunId.make("run-1"),
                      bindingId: BindingId.make("bind-1"),
                      bindingGeneration: 1,
                    },
                  })
                  .pipe(Effect.provide(portsLayer));

                yield* Stream.runForEach(session.events, (ev) =>
                  Effect.sync(() => {
                    collected.push(ev);
                    if (ev.type === "turn.settled") Deferred.doneUnsafe(settled, Exit.void);
                  }),
                ).pipe(Effect.forkScoped);

                assert.isAbove(trackedAgentCount, 0);
                assert.isAbove(trackedRoots, 0);
                assert.strictEqual(mcpReads, 2);

                const missingCtxErr = yield* Effect.flip(
                  session.startTurn({ turnId: "t-missing-ctx", prompt: "Inspect files" }),
                );
                assert.isTrue(isSessionError(missingCtxErr));

                const startRes = yield* session.startTurn({
                  turnId: "t1",
                  prompt: "Inspect files",
                  contextAssembly: {
                    assemblyId: "asm-start-1",
                    stablePrefix: "System",
                    dynamicContext: "Dynamic",
                    currentRequest: "Inspect files",
                  },
                });
                assert.strictEqual(startRes.disposition, "started");

                yield* session.steer({
                  turnId: "t1",
                  messageId: MessageId.make("msg-steer-1"),
                  prompt: "Focus tests",
                  mode: "steer",
                  contextAssembly: {
                    assemblyId: "asm-steer-1",
                    stablePrefix: "System",
                    currentRequest: "Focus tests",
                  },
                });
                yield* harness.pushEvent({
                  type: "queue_update",
                  steering: ["Focus tests"],
                  followUp: [],
                });
                yield* harness.pushEvent({ type: "agent_start" });
                yield* harness.pushEvent({
                  type: "message_start",
                  message: { role: "user", content: "Focus tests" },
                });
                yield* harness.pushEvent({
                  type: "message_update",
                  assistantMessageEvent: {
                    type: "thinking_delta",
                    contentIndex: 0,
                    delta: "ponder ",
                  },
                });
                yield* harness.pushEvent({
                  type: "message_update",
                  assistantMessageEvent: {
                    type: "thinking_end",
                    contentIndex: 0,
                    content: "ponder ",
                  },
                });
                yield* harness.pushEvent({
                  type: "message_update",
                  assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Done." },
                });
                yield* harness.pushEvent({
                  type: "message_update",
                  assistantMessageEvent: { type: "text_end", contentIndex: 1, content: "Done." },
                });
                yield* harness.pushEvent({
                  type: "message_end",
                  message: {
                    role: "assistant",
                    stopReason: "toolUse",
                    usage: { input: 13, output: 6, cacheRead: 2, cacheWrite: 1, reasoning: 3 },
                  },
                });
                // Model argument streaming is presentation, never an executable tool event.
                for (const type of ["toolcall_start", "toolcall_delta", "toolcall_end"]) {
                  yield* harness.pushEvent({
                    type: "message_update",
                    assistantMessageEvent: {
                      type,
                      contentIndex: 2,
                      delta: '{"command":"echo hi"}',
                      toolCall: { id: "tc-1", name: "bash", arguments: { command: "echo hi" } },
                    },
                  });
                }
                yield* harness.pushEvent({
                  type: "tool_execution_start",
                  toolCallId: "tc-1",
                  toolName: "bash",
                  args: { command: "echo hi" },
                });
                yield* harness.pushEvent({
                  type: "tool_execution_update",
                  toolCallId: "tc-1",
                  toolName: "bash",
                  partialResult: { content: [{ type: "text", text: "hi\n" }] },
                });
                yield* harness.pushEvent({
                  type: "tool_execution_end",
                  toolCallId: "tc-1",
                  toolName: "bash",
                  isError: false,
                  result: { content: [{ type: "text", text: "hi\n" }] },
                });
                yield* harness.pushEvent({
                  type: "message_end",
                  message: { role: "toolResult", toolCallId: "tc-1" },
                });
                yield* harness.pushEvent({
                  type: "message_start",
                  message: { role: "assistant" },
                });
                yield* harness.pushEvent({
                  type: "message_update",
                  assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Result" },
                });
                yield* harness.pushEvent({
                  type: "message_update",
                  assistantMessageEvent: { type: "text_end", contentIndex: 0 },
                });
                yield* harness.pushEvent({
                  type: "message_end",
                  message: {
                    role: "assistant",
                    stopReason: "stop",
                    content: [{ type: "text", text: "Done." }],
                    usage: {
                      input: 100,
                      output: 25,
                      cacheRead: 10,
                      cacheWrite: 5,
                      reasoning: 8,
                      totalTokens: 140,
                    },
                  },
                });
                yield* harness.pushEvent({ type: "agent_end" });
                yield* harness.pushEvent({ type: "agent_settled", aborted: false });
                yield* Deferred.await(settled);
                assert.strictEqual(armedContexts, 1);
                assert.strictEqual(registeredSteers, 1);
                assert.strictEqual(finishedContexts, 1);
                assert.strictEqual(finishedSteers, 1);

                const setRes = yield* session.setModel({
                  modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
                });
                assert.strictEqual(setRes.modelSlug, "anthropic/claude-sonnet-4-5");
                const transcriptStart = harness.received.length;
                const tr = yield* session.readTranscript();
                assert.isUndefined(tr.executionLocation);
                assert.deepEqual(
                  harness.received.slice(transcriptStart).map(({ id: _id, ...request }) => request),
                  [{ type: "get_state" }, { type: "get_entries" }],
                );
                const incrementalStart = harness.received.length;
                const incremental = yield* session.readTranscript({ sinceEntryId: "e1" });
                assert.deepEqual(
                  harness.received
                    .slice(incrementalStart)
                    .map(({ id: _id, ...request }) => request),
                  [{ type: "get_state" }, { type: "get_entries", since: "e1" }],
                );
                assert.strictEqual(incremental.leafId, "e1");
                const observationStart = harness.received.length;
                const observed = yield* session.readTranscript({
                  includeSkills: true,
                  includeEntries: false,
                });
                assert.deepEqual(
                  harness.received.slice(observationStart).map(({ type }) => type),
                  ["get_state", "get_state", "get_commands"],
                );
                assert.deepEqual(observed.executionLocation, {
                  host: "pi-test",
                  cwd: "/actual/pi-session",
                });
                assert.strictEqual(observed.activeModel, "anthropic/claude-sonnet-4-5");
                assert.strictEqual(observed.thinkingLevel, "medium");
                assert.deepEqual(observed.skills, []);
                assert.isUndefined(observed.entries);
                assert.isUndefined(observed.leafId);
                assert.strictEqual(tr.activeModel, "anthropic/claude-sonnet-4-5");
                assert.strictEqual(tr.entries?.length, 1);
                const cmp = yield* session.compact({ instructions: "brief" });
                assert.strictEqual(cmp.summary, "compacted summary");
                assert.strictEqual(cmp.tokensBefore, 1200);
                const forked = yield* session.forkSession({ entryId: "e1" });
                assert.isFalse(forked.cancelled);
              }),
            );

            assert.strictEqual(releasedAgentCount, trackedAgentCount);
            assert.strictEqual(releasedRoots, trackedRoots);
            assert.deepEqual(
              collected.flatMap((event) =>
                event.type === "content.updated" && event.phase === "completed"
                  ? [[event.contentIndex, event.kind, event.text]]
                  : [],
              ),
              [
                [0, "reasoning", "ponder "],
                [1, "text", "Done."],
                [2, "text", "Result"],
              ],
            );
            assert.lengthOf(
              collected.filter((event) => event.type === "tool.started"),
              1,
            );
            assert.deepInclude(
              collected.find((event) => event.type === "tool.started"),
              {
                toolCallId: "tc-1",
                args: { command: "echo hi" },
              },
            );
            assert.deepEqual(
              new Set(collected.flatMap((e) => (e.type === "content.updated" ? [e.phase] : []))),
              new Set(["delta", "completed"]),
            );
            const types = new Set(collected.map((e) => e.type));
            for (const expected of [
              "content.updated",
              "tool.started",
              "tool.delta",
              "tool.completed",
              "steer.updated",
              "turn.settled",
            ] as const) {
              assert.isTrue(types.has(expected), `expected event ${expected}`);
            }
            const settledEv = collected.find(
              (e): e is Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }> =>
                e.type === "turn.settled",
            )!;
            assert.strictEqual(settledEv.outcome, "completed");
            assert.deepEqual(settledEv.tokenUsage, {
              usageScope: "main_agent",
              hasSubagents: false,
              usageStatus: "complete",
              inputTokens: 131,
              outputTokens: 31,
              cachedInputTokens: 12,
              cacheCreationTokens: 6,
              reasoningTokens: 11,
            });
            assert.isUndefined(settledEv.contextUsage);
            assert.strictEqual(fileToolNotes.length, 2);
          }),
        ),
    );

    it.effect(
      "never coerces unknown/error usage to 0 and maps barrier/permit errors to AgentRuntimeSessionError",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* makeFakePiHarness();
            let failPermit = false;
            const portsLayer = Layer.mergeAll(
              Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, harness.spawner),
              Layer.succeed(ExecutionPermitPort, {
                fromSessionConfig: () => ({
                  runIdentity: {
                    runId: RunId.make("run-permit"),
                    bindingId: BindingId.make("bind-permit"),
                    bindingGeneration: 1,
                  },
                  barrierEndpoint: "http://127.0.0.1:41000/barrier",
                  barrierToken: "tok",
                  armContext: () =>
                    failPermit ? Effect.die("403 barrier denied") : Effect.succeed("deliv-1"),
                  finishContext: () => Effect.void,
                }),
              }),
            );
            const driver = yield* buildDriver().pipe(Effect.provide(portsLayer));
            const collected: Array<AgentRuntimeEvent> = [];
            const settled = yield* Deferred.make<void>();
            const session = yield* driver
              .openSession({
                ...baseOpenInput,
                mcpConfig: {
                  environmentId: baseOpenInput.environmentId,
                  threadId,
                  providerSessionId: "prov-sess-2",
                  providerInstanceId: instanceId,
                  endpoint: "http://127.0.0.1:41000/mcp",
                  authorizationHeader: "Bearer tok",
                  browserToolsAvailable: false,
                  execution: {
                    runId: RunId.make("run-permit"),
                    bindingId: BindingId.make("bind-permit"),
                    bindingGeneration: 1,
                    barrierEndpoint: "http://127.0.0.1:41000/barrier",
                    barrierToken: "tok",
                  },
                },
              })
              .pipe(Effect.provide(portsLayer));

            yield* Stream.runForEach(session.events, (ev) =>
              Effect.sync(() => {
                collected.push(ev);
                if (ev.type === "turn.settled") Deferred.doneUnsafe(settled, Exit.void);
              }),
            ).pipe(Effect.forkScoped);

            // Turn 1: zero-filled or absent usage -> tokenUsage MUST remain undefined (never 0).
            yield* session.startTurn({ turnId: "t-unknown-usage", prompt: "hello" });
            yield* harness.pushEvent({ type: "agent_start" });
            yield* harness.pushEvent({
              type: "message_end",
              message: {
                role: "assistant",
                stopReason: "stop",
                usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
              },
            });
            yield* harness.pushEvent({ type: "agent_end" });
            yield* harness.pushEvent({ type: "agent_settled", aborted: false });
            yield* Deferred.await(settled);

            const settledUnknown = collected.find(
              (e): e is Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }> =>
                e.type === "turn.settled",
            )!;
            assert.isUndefined(settledUnknown.tokenUsage);

            // Turn 2: permit denial fails with AgentRuntimeSessionError.
            failPermit = true;
            const err = yield* Effect.flip(
              session.startTurn({
                turnId: "t-blocked",
                prompt: "blocked",
                contextAssembly: { assemblyId: "asm-1", stablePrefix: "prefix" },
              }),
            );
            assert.isTrue(isSessionError(err));
          }),
        ),
    );

    it.effect.each(["completed", "failed", "interrupted"] as const)(
      "settles a retrying Pi turn as %s without the previous attempt's error",
      (outcome) =>
        Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* makeFakePiHarness();
            const spawner = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, harness.spawner);
            const driver = yield* buildDriver().pipe(Effect.provide(spawner));
            const session = yield* driver.openSession(baseOpenInput).pipe(Effect.provide(spawner));
            const settled =
              yield* Deferred.make<Extract<AgentRuntimeEvent, { type: "turn.settled" }>>();
            const retryWindow = yield* Deferred.make<void>();
            yield* Stream.runForEach(session.events, (event) => {
              if (event.type === "interaction.requested" && event.message === "retry window")
                return Deferred.succeed(retryWindow, undefined);
              if (event.type === "turn.settled") return Deferred.succeed(settled, event);
              return Effect.void;
            }).pipe(Effect.forkScoped);

            yield* session.startTurn({ turnId: "t-retry", prompt: "try again" });
            yield* harness.pushEvent({ type: "agent_start" });
            if (outcome !== "completed") {
              yield* harness.pushEvent({
                type: "message_end",
                message: {
                  role: "assistant",
                  stopReason: "toolUse",
                  usage: { input: 21, output: 3 },
                },
              });
            }
            yield* harness.pushEvent({
              type: "message_end",
              message: { role: "assistant", stopReason: "error", errorMessage: "rate limit" },
            });
            yield* harness.pushEvent({ type: "agent_end", willRetry: true });
            yield* harness.pushEvent({ type: "auto_retry_start", attempt: 1, maxAttempts: 1 });
            // A consumed native notice fences the retry records without exposing
            // Pi's internal retry bookkeeping as a second host lifecycle.
            yield* harness.pushEvent({
              type: "extension_ui_request",
              method: "notify",
              notifyType: "info",
              message: "retry window",
            });
            yield* Deferred.await(retryWindow);
            assert.isFalse(yield* Deferred.isDone(settled));

            if (outcome === "interrupted") {
              yield* session.abort();
            } else {
              yield* harness.pushEvent({ type: "agent_start" });
              yield* harness.pushEvent({
                type: "message_end",
                message: {
                  role: "assistant",
                  ...(outcome === "completed"
                    ? {
                        stopReason: "stop",
                        content: [{ type: "text", text: "recovered" }],
                        usage: { input: 8, output: 4 },
                      }
                    : { stopReason: "error", errorMessage: "final failure" }),
                },
              });
              if (outcome === "failed")
                yield* harness.pushEvent({ type: "agent_end", willRetry: false });
            }
            yield* harness.pushEvent({
              type: "auto_retry_end",
              attempt: 1,
              success: outcome === "completed",
              ...(outcome === "interrupted" ? { finalError: "Retry cancelled" } : {}),
              ...(outcome === "failed" ? { finalError: "final failure" } : {}),
            });
            if (outcome === "completed")
              yield* harness.pushEvent({ type: "agent_end", willRetry: false });
            yield* harness.pushEvent({
              type: "agent_settled",
              aborted: outcome === "interrupted",
            });

            const event = yield* Deferred.await(settled);
            assert.strictEqual(event.outcome, outcome);
            assert.strictEqual(
              event.errorMessage,
              outcome === "failed" ? "final failure" : undefined,
            );
            assert.strictEqual(event.tokenUsage?.usageStatus, "partial");
            assert.strictEqual(event.tokenUsage?.inputTokens, outcome === "completed" ? 8 : 21);
            assert.strictEqual(event.tokenUsage?.outputTokens, outcome === "completed" ? 4 : 3);
            if (outcome === "completed") assert.strictEqual(event.assistantText, "recovered");
            if (outcome === "interrupted") assert.strictEqual(event.stopReason, "aborted");
          }),
        ),
    );

    it.effect("handles interactions, compaction queuing, retry progression, and abort", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeFakePiHarness();
          const spawnerLayer = Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            harness.spawner,
          );
          const driver = yield* buildDriver().pipe(Effect.provide(spawnerLayer));
          const session = yield* driver
            .openSession(baseOpenInput)
            .pipe(Effect.provide(spawnerLayer));
          const events: Array<AgentRuntimeEvent> = [];
          const settled = yield* Deferred.make<void>();
          const sawCompactStart = yield* Deferred.make<void>();
          const sawConfirm = yield* Deferred.make<void>();

          yield* Stream.runForEach(session.events, (ev) =>
            Effect.sync(() => {
              events.push(ev);
              if (ev.type === "compaction.updated" && ev.phase === "started")
                Deferred.doneUnsafe(sawCompactStart, Exit.void);
              if (ev.type === "interaction.requested" && ev.requestId === "ui-1")
                Deferred.doneUnsafe(sawConfirm, Exit.void);
              if (ev.type === "turn.settled") Deferred.doneUnsafe(settled, Exit.void);
            }),
          ).pipe(Effect.forkScoped);

          // Pre-turn notify & status notices get distinct monotonic IDs even in same millisecond.
          yield* harness.pushEvent({
            type: "extension_ui_request",
            method: "notify",
            notifyType: "info",
            message: "one",
          });
          yield* harness.pushEvent({
            type: "extension_ui_request",
            method: "notify",
            notifyType: "info",
            message: "two",
          });
          yield* harness.pushEvent({
            type: "extension_ui_request",
            method: "setStatus",
            statusKey: "mcp",
            statusText: "ready",
          });

          // Compaction holds new prompts until compaction_end fires.
          yield* harness.pushEvent({ type: "compaction_start", reason: "manual" });
          yield* Deferred.await(sawCompactStart);
          const heldTurn = yield* session.startTurn({ turnId: "t-held", prompt: "after compact" });
          assert.strictEqual(heldTurn.disposition, "queued");
          assert.isUndefined(
            harness.received.find((r) => r.type === "prompt" && r.message === "after compact"),
          );

          yield* harness.pushEvent({
            type: "compaction_end",
            reason: "manual",
            aborted: false,
            willRetry: false,
            result: { summary: "ok", tokensBefore: 500, firstKeptEntryId: "e1" },
          });
          yield* harness.awaitRequest((r) => r.type === "prompt" && r.message === "after compact");

          // Extension confirm + retry progression + abort -> interrupted.
          yield* harness.pushEvent({
            type: "extension_ui_request",
            id: "ui-1",
            method: "confirm",
            title: "Run?",
            message: "Proceed?",
          });
          yield* harness.pushEvent({
            type: "auto_retry_start",
            attempt: 1,
            maxAttempts: 3,
            delayMs: 100,
            errorMessage: "rate limit",
          });
          yield* harness.pushEvent({
            type: "auto_retry_end",
            attempt: 1,
            success: false,
            finalError: "aborted",
          });
          yield* Deferred.await(sawConfirm);

          yield* session.respondToInteraction({
            requestId: "ui-1",
            method: "confirm",
            decision: "accept",
            confirmed: true,
          });
          yield* harness.awaitRequest((r) => r.type === "extension_ui_response" && r.id === "ui-1");

          yield* session.abort();
          yield* harness.pushEvent({ type: "agent_end" });
          yield* harness.pushEvent({ type: "agent_settled", aborted: true });
          yield* Deferred.await(settled);

          const notifyIds = events
            .filter(
              (e): e is Extract<AgentRuntimeEvent, { readonly type: "interaction.requested" }> =>
                e.type === "interaction.requested" && e.requestId.startsWith("notify:"),
            )
            .map((e) => e.requestId);
          assert.strictEqual(new Set(notifyIds).size, 2);
          assert.isTrue(
            events.some(
              (e) =>
                e.type === "interaction.resolved" &&
                e.requestId === "ui-1" &&
                e.origin === "response" &&
                e.status === "responded",
            ),
          );
          assert.isTrue(
            events.some((e) => e.type === "compaction.updated" && e.phase === "started"),
          );
          assert.isTrue(
            events.some((e) => e.type === "compaction.updated" && e.phase === "completed"),
          );
          const finalTurn = events.find(
            (e): e is Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }> =>
              e.type === "turn.settled",
          )!;
          assert.strictEqual(finalTurn.outcome, "interrupted");
        }),
      ),
    );

    it.effect(
      "settles manual Pi compaction once after native success, refusal or cancellation",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* makeFakePiHarness("compact");
            const layer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, harness.spawner);
            const driver = yield* buildDriver().pipe(Effect.provide(layer));
            const session = yield* driver.openSession(baseOpenInput).pipe(Effect.provide(layer));
            const events = yield* Queue.unbounded<AgentRuntimeEvent>();
            yield* Stream.runForEach(session.events, (event) => Queue.offer(events, event)).pipe(
              Effect.forkScoped,
            );
            for (const outcome of ["interrupted", "failed", "completed"] as const) {
              const turnId = "manual-" + outcome;
              const prompt = "/compact " + outcome;
              yield* session.startTurn({ turnId, prompt });
              yield* harness.awaitRequest(
                (r) => r.type === "compact" && r.customInstructions === outcome,
              );
              // A late response to idle maintenance carries its own request id.
              yield* harness.pushEvent({
                type: "response",
                command: "compact",
                id: "late-idle",
                success: false,
                error: "Late",
              });
              yield* harness.pushEvent({ type: "compaction_start", reason: "manual" });
              assert.include(yield* Queue.take(events), {
                type: "compaction.updated",
                phase: "started",
                turnId,
              });
              const rejected = outcome === "failed";
              const cancelled = outcome === "interrupted";
              const result =
                outcome === "completed"
                  ? { summary: "Kept decisions", tokensBefore: 250, estimatedTokensAfter: 90 }
                  : undefined;
              yield* harness.pushEvent({
                type: "compaction_end",
                reason: "manual",
                aborted: cancelled,
                ...(rejected ? { errorMessage: "Nothing to compact" } : {}),
                result,
              });
              const end = yield* Queue.take(events);
              assert.include(end, {
                type: "compaction.updated",
                phase: "completed",
                turnId,
                aborted: cancelled,
              });
              if (result) assert.include(end, { tokensBefore: 250, tokensAfter: 90 });
              else {
                assert.notProperty(end, "tokensBefore");
                assert.notProperty(end, "tokensAfter");
              }
              yield* harness.pushEvent({
                type: "response",
                command: "compact",
                success: !!result,
                data: result,
                error: cancelled ? "Aborted" : "Nothing to compact",
              });
              assert.include(yield* Queue.take(events), { type: "turn.settled", turnId, outcome });
            }
            yield* session.startTurn({ turnId: "blank", prompt: "/compact blank" });
            yield* harness.awaitRequest(
              (r) => r.type === "compact" && r.customInstructions === "blank",
            );
            yield* harness.pushEvent({
              type: "response",
              command: "compact",
              success: true,
              data: { summary: "  " },
            });
            assert.include(yield* Queue.take(events), {
              type: "compaction.updated",
              phase: "completed",
              turnId: "blank",
              errorMessage: "Pi did not confirm a compaction result.",
            });
            assert.include(yield* Queue.take(events), {
              type: "turn.settled",
              turnId: "blank",
              outcome: "failed",
            });
            assert.lengthOf(
              harness.received.filter((r) => r.type === "compact"),
              4,
            );
            assert.isFalse(harness.received.some((r) => r.type === "prompt"));
          }),
        ),
    );

    it.effect.each(["handled", "rejected", "compaction refused", "compaction aborted"] as const)(
      "settles a held steer without a native agent turn: %s",
      (disposition) =>
        Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* makeFakePiHarness("compactAndPrompts");
            const layer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, harness.spawner);
            const driver = yield* buildDriver().pipe(Effect.provide(layer));
            const session = yield* driver.openSession(baseOpenInput).pipe(Effect.provide(layer));
            const events = yield* Queue.unbounded<AgentRuntimeEvent>();
            yield* Stream.runForEach(session.events, (event) => Queue.offer(events, event)).pipe(
              Effect.forkScoped,
            );
            const turnId = "manual-held";
            yield* session.startTurn({ turnId, prompt: "/compact" });
            yield* harness.awaitRequest((r) => r.type === "compact");
            yield* harness.pushEvent({ type: "compaction_start", reason: "manual" });
            assert.include(yield* Queue.take(events), {
              type: "compaction.updated",
              phase: "started",
              turnId,
            });
            const steer = yield* session.steer({
              turnId,
              messageId: MessageId.make("held-shortcut"),
              mode: "steer",
              prompt: "/choose",
            });
            assert.deepStrictEqual(steer, { status: "queued" });
            if (disposition === "compaction refused" || disposition === "compaction aborted") {
              const aborted = disposition === "compaction aborted";
              const error = aborted ? "Aborted" : "Nothing to compact";
              yield* harness.pushEvent({
                type: "compaction_end",
                reason: "manual",
                aborted,
                ...(!aborted ? { errorMessage: error } : {}),
              });
              assert.include(yield* Queue.take(events), {
                type: "compaction.updated",
                phase: "completed",
                turnId,
                aborted,
              });
              yield* harness.pushEvent({
                type: "response",
                command: "compact",
                success: false,
                error,
              });
              assert.include(yield* Queue.take(events), {
                type: "turn.settled",
                turnId,
                outcome: aborted ? "interrupted" : "failed",
              });
              assert.isFalse(harness.received.some((record) => record.type === "prompt"));
              return;
            }
            const result = {
              summary: "Kept decisions",
              tokensBefore: 250,
              estimatedTokensAfter: 90,
              usage: { input: 14, output: 7 },
            };
            yield* harness.pushEvent({ type: "compaction_end", reason: "manual", result });
            assert.include(yield* Queue.take(events), {
              type: "compaction.updated",
              phase: "completed",
              turnId,
            });
            const held = yield* harness.awaitRequest((r) => r.type === "prompt");
            yield* harness.pushEvent({
              type: "response",
              command: "compact",
              success: true,
              data: result,
            });
            yield* harness.pushEvent({
              type: "response",
              id: held.id,
              command: "prompt",
              ...(disposition === "handled"
                ? { success: true, data: { disposition } }
                : { success: false, error: "Command unavailable." }),
            });
            if (disposition === "handled") {
              assert.deepInclude(yield* Queue.take(events), {
                type: "steer.updated",
                turnId,
                messageId: "held-shortcut",
                status: "handled",
              });
            }
            assert.deepInclude(yield* Queue.take(events), {
              type: "turn.settled",
              turnId,
              outcome: disposition === "handled" ? "completed" : "failed",
              tokenUsage: {
                usageScope: "main_agent",
                hasSubagents: false,
                usageStatus: "complete",
                inputTokens: 14,
                outputTokens: 7,
              },
            });
          }),
        ),
    );

    it.effect("accepts a result-only reply but never drops attachments to compact", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeFakePiHarness();
          const spawnerLayer = Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            harness.spawner,
          );
          const driver = yield* buildDriver().pipe(Effect.provide(spawnerLayer));
          const session = yield* driver
            .openSession(baseOpenInput)
            .pipe(Effect.provide(spawnerLayer));
          const settledCompact = yield* Deferred.make<void>();
          const settledAttached = yield* Deferred.make<void>();
          const completed: AgentRuntimeEvent[] = [];
          yield* Stream.runForEach(session.events, (e) =>
            Effect.sync(() => {
              if (e.type === "compaction.updated" && e.phase === "completed") completed.push(e);
              if (e.type === "turn.settled" && e.turnId === "t-cmp")
                Deferred.doneUnsafe(settledCompact, Exit.void);
              if (e.type === "turn.settled" && e.turnId === "t-attached")
                Deferred.doneUnsafe(settledAttached, Exit.void);
            }),
          ).pipe(Effect.forkScoped);

          yield* session.startTurn({ turnId: "t-cmp", prompt: "  /COMPACT\u3000focus errors" });
          yield* Deferred.await(settledCompact);
          assert.lengthOf(completed, 1);
          assert.include(completed[0], { summary: "compacted summary", tokensBefore: 1200 });
          assert.notProperty(completed[0], "tokensAfter");
          assert.isDefined(
            harness.received.find(
              (r) => r.type === "compact" && r.customInstructions === "focus errors",
            ),
          );

          yield* session.startTurn({
            turnId: "t-attached",
            prompt: "/compact",
            attachments: [
              ChatFileAttachment.make({
                type: "file",
                id: ChatAttachmentId.make("compact-file-12345678-1234-1234-1234-123456789abc"),
                name: "notes.txt",
                mimeType: "text/plain",
                sizeBytes: 1,
              }),
            ],
          });
          yield* harness.awaitRequest(
            (r) => r.type === "prompt" && String(r.message).startsWith("/compact"),
          );
          assert.lengthOf(
            harness.received.filter((r) => r.type === "compact"),
            1,
          );
          yield* Deferred.await(settledAttached);
          yield* session.startTurn({ turnId: "t-txt", prompt: "/compacted notes" });
          yield* harness.awaitRequest(
            (r) => r.type === "prompt" && r.message === "/compacted notes",
          );
        }),
      ),
    );
  });
});
