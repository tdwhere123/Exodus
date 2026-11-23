// @effect-diagnostics nodeBuiltinImport:off - suite registration needs artifact availability synchronously.
import { describe, expect, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  PI_DRIVER_KIND,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import {
  BindingId,
  Revision,
  SkillId,
  SourceId,
  type ExecutionCallerContext,
  type ExplicitPiModelSelection,
} from "@t3tools/contracts/exodus";
import { PiDriver } from "@t3tools/provider-pi/server";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type { McpServer } from "effect/ai";
import * as NodeFS from "node:fs";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import type { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../scheduledTasks/ScheduledTaskService.ts";
import { BUILT_IN_DRIVERS } from "../../provider/builtInDrivers.ts";
import {
  grantProject,
  insertBinding,
  insertSource,
  layer as authorizationLayer,
  mainCaller,
  projectA,
  projectB,
  revokeProject,
  seedMainBot,
} from "../authorization/Authorization.testkit.ts";
import { executionDispatchSelection } from "../runtime/executionStart.ts";
import { resolveExecutionSkills } from "../runtime/skillResolution.ts";
import { openSourceReader } from "../sources/SourceReader.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
  seedExecutionRun,
} from "./executionHttpTestkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";
import { startLocalCodexEndpoint, type ModelReply } from "./localModelEndpoint.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const layer = Layer.merge(piTestServices, authorizationLayer);

const fixture = Effect.fn("GuardedPiFixture.make")(function* (
  replies: readonly ModelReply[],
  options: {
    readonly failPermit?: boolean;
    readonly cacheWarmer?: boolean;
    readonly codexBaseUrl?: string;
    readonly mcpTools?: Layer.Layer<
      never,
      never,
      McpServer.McpRequest<"Requires", McpInvocationContext>
    >;
  } = {},
) {
  const harness = yield* makePiTestHarness({
    replies,
    ...(options.codexBaseUrl === undefined ? {} : { codexBaseUrl: options.codexBaseUrl }),
    ...(options.cacheWarmer
      ? {
          modelOptions: {
            promptCache: { short: 11 },
            cost: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 100_000 },
          },
        }
      : {}),
  });
  yield* seedMainBot();
  yield* grantProject("grant-for-production-driver");
  return { harness, http: yield* makeExecutionHttp(options.mcpTools ?? Layer.empty, options) };
});

const openExecution = Effect.fn("GuardedPiFixture.openExecution")(function* (
  { harness, http }: Effect.Success<ReturnType<typeof fixture>>,
  options: {
    readonly ordinal?: number;
    readonly tools?: readonly string[];
    readonly catalog?: Parameters<typeof resolveExecutionSkills>[1];
    readonly cwd?: string;
    readonly selection?: ExplicitPiModelSelection;
    readonly caller?: ExecutionCallerContext;
    readonly existing?: OrchestrationV2ProviderThread;
    readonly missingCredential?: boolean;
  } = {},
) {
  const ordinal = options.ordinal ?? 1;
  const caller = options.caller ?? mainCaller;
  const { threadId } = caller;
  const cwd = options.cwd ?? harness.cwd;
  const runId = RunId.make(`${threadId}-run-${ordinal}`);
  const snapshot = yield* seedExecutionRun({
    runId,
    ordinal,
    cwd,
    caller,
    allowedToolIds: options.tools ?? [],
    allowedSkillIds: options.catalog?.map((skill) => skill.id) ?? [],
    modelSelection: options.selection ?? {
      instanceId: harness.instanceId,
      model: harness.model,
      effort: "high",
    },
  });
  const skills = yield* resolveExecutionSkills(snapshot, options.catalog ?? []);
  const { config } = yield* http.issue(runId, harness.instanceId, caller);
  if (!options.missingCredential) {
    yield* (yield* McpProviderSessions.McpProviderSessions).set(config);
  }
  const modelSelection = executionDispatchSelection(snapshot.modelSelection);
  const runtimePolicy = {
    cwd,
    runtimeMode: "full-access",
    interactionMode: "default",
  } as const;
  const nativeId = options.existing?.nativeThreadRef?.nativeId;
  const runtime = yield* harness.adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make(`local-pi-session-${threadId}`),
    modelSelection,
    runtimePolicy,
    ...(nativeId == null ? {} : { initialNativeThreadId: nativeId }),
    execution: {
      identity: {
        runId,
        bindingId: snapshot.bindingId,
        bindingGeneration: snapshot.bindingGeneration,
      },
      projectId: caller.projectId,
      allowedToolIds: snapshot.allowedToolIds,
      skills,
    },
  });
  const thread =
    options.existing === undefined
      ? yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy })
      : yield* runtime.resumeThread({
          providerThread: options.existing,
          modelSelection,
          runtimePolicy,
        });
  return { runtime, thread, modelSelection, runtimePolicy, runId, threadId, ordinal, caller };
});

const launch = Effect.fn("GuardedPiFixture.launch")(function* (
  fixture: Parameters<typeof openExecution>[0],
  options?: Parameters<typeof openExecution>[1],
) {
  const { runtime, thread, modelSelection, runtimePolicy, runId, threadId, ordinal, caller } =
    yield* openExecution(fixture, options);
  const now = yield* DateTime.now;
  const appThread = {
    id: threadId,
    projectId: caller.projectId ?? projectA,
    title: "Local Pi production driver",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: runtime.instanceId,
    modelSelection,
    runtimeMode: runtimePolicy.runtimeMode,
    interactionMode: runtimePolicy.interactionMode,
    branch: null,
    worktreePath: null,
    activeProviderThreadId: thread.id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  } satisfies OrchestrationV2AppThread;
  const start = (text: string) =>
    runtime.startTurn({
      appThread,
      threadId,
      providerThread: thread,
      runId,
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId: RunAttemptId.make(`${runId}-attempt`),
      rootNodeId: NodeId.make(`${runId}-root`),
      message: {
        messageId: MessageId.make(`${runId}-message`),
        text,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      },
      modelSelection,
      runtimePolicy,
    });
  const settle = runtime.events.pipe(
    Stream.takeUntil((event) => event.type === "turn.terminal"),
    Stream.runCollect,
    Effect.map((events) => events.at(-1)),
  );
  return { runId, runtime, thread, start, settle };
});

function guardedCommand(harness: Effect.Success<ReturnType<typeof makePiTestHarness>>) {
  const command = harness.launches.at(-1)?.command;
  if (command === undefined || !ChildProcess.isStandardCommand(command)) {
    throw new Error("Expected the actual guarded Pi launch command");
  }
  return command;
}

const writeProjectSkills = Effect.fn("GuardedPiFixture.writeProjectSkills")(function* ({
  harness,
}: Effect.Success<ReturnType<typeof fixture>>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(harness.agentDir, "skills");
  const otherCwd = path.join(harness.home, "project-b");
  yield* fs.makeDirectory(directory);
  yield* fs.makeDirectory(otherCwd);
  const accepted = path.join(directory, "approved.md");
  const denied = path.join(directory, "denied.md");
  const otherPath = path.join(otherCwd, "project-b.md");
  yield* fs.writeFileString(
    accepted,
    "---\nname: approved\ndescription: Approved fixture\n---\nApproved skill.",
  );
  yield* fs.writeFileString(
    denied,
    "---\nname: denied\ndescription: Denied fixture\n---\nDenied skill.",
  );
  yield* fs.writeFileString(
    otherPath,
    "---\nname: project-b\ndescription: Project B fixture\n---\nProject B skill.",
  );
  const catalog = [
    {
      id: SkillId.make("project-a"),
      name: "approved",
      path: accepted,
      projectId: projectA,
      enabled: true,
    },
    {
      id: SkillId.make("project-b"),
      name: "project-b",
      path: otherPath,
      projectId: projectB,
      enabled: true,
    },
  ];
  return { catalog, accepted, otherCwd, otherPath };
});

describe("Pinned Pi production driver orchestration", () => {
  it("registers the production PiDriver in BUILT_IN_DRIVERS", () => {
    expect(BUILT_IN_DRIVERS).toEqual([PiDriver]);
    expect(BUILT_IN_DRIVERS[0]?.driverKind).toBe(PI_DRIVER_KIND);
  });

  it.live("sends the frozen model and effort on the turn and tool continuation", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([
        {
          chunks: [
            { toolCalls: [{ id: "read-note", name: "read", arguments: { path: "note.txt" } }] },
          ],
        },
        { chunks: [{ text: "Read complete" }] },
      ]);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(path.join(pi.harness.cwd, "note.txt"), "A local fixture.");
      const session = yield* launch(pi, { tools: ["read"] });
      yield* session.start("Read the local note");
      expect(yield* session.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
      expect(pi.harness.endpoint.requests).toHaveLength(2);
      for (const request of pi.harness.endpoint.requests) {
        expect(request).toMatchObject({
          method: "POST",
          url: "/v1/chat/completions",
          headers: { authorization: `Bearer ${pi.harness.apiKey}` },
          body: { model: "deliberate", reasoning_effort: "high", stream: true },
        });
      }
      expect(pi.harness.endpoint.requests[0]?.body).toMatchObject({
        tools: [{ function: { name: "read" } }],
      });
    }).pipe(Effect.provide(layer)),
  );

  it.live("blocks the first send when permission was revoked after Pi opened", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([]);
      const session = yield* launch(pi);
      yield* revokeProject("revoke-before-provider-request");
      yield* session.start("Protected question");
      expect(yield* session.settle).toMatchObject({ type: "turn.terminal", status: "failed" });
      expect(pi.harness.endpoint.requestCount).toBe(0);
      expect(pi.http.permits).toContain(403);
    }).pipe(Effect.provide(layer)),
  );

  it.live("blocks sending a source page after revoking its separate project", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([]);
      const session = yield* launch(pi);
      yield* grantProject("grant-source-project", { projectId: projectB });
      const sourceRef = SourceId.make("source:other-project");
      yield* insertSource({
        sourceId: sourceRef,
        ownerKind: "project",
        ownerId: projectB,
        nativeKind: "project_file",
        scopeId: projectB,
        nativeId: "notes.md",
      });
      const reader = yield* openSourceReader({
        caller: mainCaller,
        readBodyPage: () =>
          Effect.succeed({ kind: "page", text: "Project B fixture", hasMore: false }),
      });
      const page = yield* reader.read({
        sourceRef,
        revision: Revision.make(1),
        cursor: null,
        limit: 32,
      });
      if (page.kind !== "page") return yield* Effect.die("Expected an authorized source page");
      yield* revokeProject("revoke-source-project", { projectId: projectB });
      yield* session.start(page.text);
      expect(yield* session.settle).toMatchObject({ status: "failed" });
      expect(pi.http.permits).toContain(403);
      expect(pi.harness.endpoint.requestCount).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.live("blocks the first model request after revoking a project read through MCP", () =>
    Effect.gen(function* () {
      const title = "Other project's protected title";
      const mcpTools = McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeCrypto.layer,
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({ ...liveThreadShell(mainCaller.threadId), projectId: projectA }),
            }),
            Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
            Layer.mock(ThreadSearch.ThreadSearch)({
              searchThreads: () =>
                Effect.succeed({
                  matches: [
                    {
                      threadId: ThreadId.make("thread:foreign-project"),
                      projectId: projectB,
                      title,
                      source: "title",
                    },
                  ],
                }),
            }),
          ),
        ),
      );
      const pi = yield* fixture([], { mcpTools });
      yield* grantProject("grant-mcp-source-project", { projectId: projectB });
      const session = yield* launch(pi, { tools: ["t3_thread_search"] });
      const { config } = yield* pi.http.issue(session.runId, pi.harness.instanceId);
      const mcpSessionId = yield* initializeMcp(config);
      const response = yield* mcpRequest(
        config,
        "tools/call",
        {
          name: "t3_thread_search",
          arguments: { projectId: projectB, query: "protected title" },
        },
        mcpSessionId,
      );
      expect(yield* Effect.promise(() => response.text())).toContain(title);

      yield* revokeProject("revoke-mcp-source-project", { projectId: projectB });
      yield* session.start(title);
      expect(yield* session.settle).toMatchObject({ status: "failed" });
      expect(pi.http.permits).toContain(403);
      expect(pi.harness.endpoint.requestCount).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.live("blocks direct Node HTTP requests after the Run loses its permit", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([]);
      yield* launch(pi);
      const command = guardedCommand(pi.harness);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const release = yield* Deferred.make<Uint8Array>();
      const probe = yield* spawner.spawn(
        ChildProcess.make(
          command.command,
          [
            ...command.args.slice(0, 2),
            "--input-type=module",
            "--eval",
            `import { request } from "node:http";
        const guard = globalThis.__exodusTransportGuard;
        guard.enableBridge(guard.bridgeToken());
        process.stdout.write("ready\\n");
        for await (const _ of process.stdin) {
          const requestUrl = ${JSON.stringify(pi.harness.endpoint.baseUrl + "/chat/completions")};
          const call = request(requestUrl, { method: "POST" }, (response) => {
            response.resume();
            process.stdout.write("unexpected-egress\\n");
          });
          call.once("error", (error) => process.stdout.write(error.message + "\\n"));
          call.end("{}");
        }`,
          ],
          { ...command.options, stdin: Stream.fromEffect(Deferred.await(release)) },
        ),
      );
      const output = yield* probe.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.tap((line) =>
          line === "ready"
            ? revokeProject("revoke-before-node-request").pipe(
                Effect.andThen(Deferred.succeed(release, new TextEncoder().encode("go\n"))),
              )
            : Effect.void,
        ),
        Stream.runCollect,
      );
      expect(output).toEqual(["ready", "Exodus denied this Pi execution send."]);
      expect(pi.harness.endpoint.requestCount).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.live.each(["missing", "tampered"] as const)(
    "blocks Pi startup with a %s guarded bridge",
    (kind) =>
      Effect.gen(function* () {
        const pi = yield* fixture([]);
        yield* launch(pi);
        const command = guardedCommand(pi.harness);
        const bridge = command.args[command.args.indexOf("--extension") + 1];
        if (typeof bridge !== "string")
          return yield* Effect.die("Expected the protected bridge path");
        const fs = yield* FileSystem.FileSystem;
        if (kind === "missing") yield* fs.remove(bridge);
        else yield* fs.writeFileString(bridge, "export default function () {}");
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const child = yield* spawner.spawn(command);
        const diagnostic = yield* child.stderr.pipe(Stream.decodeText(), Stream.mkString);
        expect(diagnostic).toContain(
          kind === "missing" ? "ENOENT" : "requires the intact Run MCP bridge",
        );
        expect(yield* child.exitCode).not.toBe(0);
        expect(pi.harness.endpoint.requestCount).toBe(0);
      }).pipe(Effect.provide(layer)),
  );

  it.live.each(["tool continuation", "HTTP retry"] as const)(
    "blocks the %s after the accepted request loses permission",
    (pathName) =>
      Effect.gen(function* () {
        const arrived = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const beforeReply = () => {
          arrived.resolve();
          return release.promise;
        };
        const pi = yield* fixture(
          pathName === "HTTP retry"
            ? [{ status: 429, message: "Retry the local request", beforeReply }]
            : [
                {
                  chunks: [
                    {
                      toolCalls: [
                        { id: "read-note", name: "read", arguments: { path: "note.txt" } },
                      ],
                    },
                  ],
                  beforeReply,
                },
              ],
        );
        const session = yield* launch(pi, { tools: ["read"] });
        yield* session.start("Protected question");
        yield* Effect.promise(() => arrived.promise);
        yield* revokeProject("revoke-before-provider-continuation").pipe(
          Effect.ensuring(Effect.sync(() => release.resolve())),
        );
        expect(yield* session.settle).toMatchObject({ type: "turn.terminal", status: "failed" });
        expect(pi.harness.endpoint.requestCount).toBe(1);
        expect(pi.http.permits).toContain(403);
      }).pipe(Effect.provide(layer)),
  );

  it.live.each(["missingCredential", "failingPermit"] as const)(
    "fails closed at protected startup with %s",
    (failure) =>
      Effect.gen(function* () {
        const pi = yield* fixture([], { failPermit: failure === "failingPermit" });
        const opened = yield* launch(pi, {
          missingCredential: failure === "missingCredential",
        }).pipe(Effect.result);
        expect(opened._tag).toBe("Failure");
        expect(pi.harness.endpoint.requestCount).toBe(0);
        if (failure === "failingPermit") expect(pi.http.permits).toContain(503);
      }).pipe(Effect.provide(layer)),
  );

  it.live("blocks native compaction from summarizing persisted history after revocation", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([
        { chunks: [{ text: "First answer" }] },
        { chunks: [{ text: "Second answer" }] },
      ]);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(
        path.join(pi.harness.agentDir, "settings.json"),
        '{"compaction":{"keepRecentTokens":1}}',
      );
      let existing: OrchestrationV2ProviderThread | undefined;
      for (const ordinal of [1, 2]) {
        existing = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* launch(pi, {
              ordinal,
              ...(existing === undefined ? {} : { existing }),
            });
            yield* session.start(`Protected history ${ordinal}`);
            expect(yield* session.settle).toMatchObject({ status: "completed" });
            return (yield* session.runtime.readThreadSnapshot({ providerThread: session.thread }))
              .providerThread;
          }),
        );
      }
      const compaction = yield* launch(pi, { ordinal: 3, existing: existing! });
      yield* revokeProject("revoke-before-compaction");
      yield* compaction.start("/compact");
      expect(yield* compaction.settle).toMatchObject({ status: "failed" });
      expect(pi.http.permits).toContain(403);
      expect(pi.harness.endpoint.requestCount).toBe(2);
    }).pipe(Effect.provide(layer)),
  );

  it.live("blocks the idle cache warmer after revocation", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([{ chunks: [{ text: "Cacheable answer" }] }], {
        cacheWarmer: true,
      });
      const session = yield* launch(pi);
      yield* session.start("Protected cacheable prompt");
      expect(yield* session.settle).toMatchObject({ status: "completed" });
      yield* revokeProject("revoke-before-cache-warming");
      yield* pi.http.awaitDenial.pipe(Effect.timeout("8 seconds"));
      expect(pi.harness.endpoint.requestCount).toBe(1);
    }).pipe(Effect.provide(layer)),
  );

  it.live("checks the permit again before writing a Codex WebSocket request frame", () =>
    Effect.gen(function* () {
      const codex = yield* Effect.acquireDisposable(Effect.promise(startLocalCodexEndpoint));
      const pi = yield* fixture([], { codexBaseUrl: codex.baseUrl });
      const session = yield* launch(pi);
      yield* session.start("Protected Codex question");
      yield* Effect.promise(() => codex.upgrade).pipe(Effect.timeout("10 seconds"));
      yield* revokeProject("revoke-during-codex-handshake").pipe(
        Effect.ensuring(Effect.sync(() => codex.releaseHandshake())),
      );
      expect(yield* session.settle).toMatchObject({ status: "failed" });
      expect(pi.http.permits).toContain(403);
      expect(codex.responseCreates).toBe(0);
      expect(codex.httpRequests).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.live("keeps Skills within the execution project across native resume and a model switch", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([
        { chunks: [{ text: "Remembered" }] },
        { chunks: [{ text: "Other project" }] },
      ]);
      const { catalog, accepted, otherCwd, otherPath } = yield* writeProjectSkills(pi);
      const skills = [{ name: "approved", path: accepted }];
      const observed = { model: pi.harness.model, effort: "high", skills };
      const existing = yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* launch(pi, { tools: ["read"], catalog });
          expect(yield* session.runtime.observeExecution!).toEqual(observed);
          yield* session.start("Use $approved");
          expect(yield* session.settle).toMatchObject({ status: "completed" });
          return (yield* session.runtime.readThreadSnapshot({ providerThread: session.thread }))
            .providerThread;
        }),
      );
      const switchedModel = {
        instanceId: pi.harness.instanceId,
        model: "local-contract/baseline",
        effort: "off",
      } as const;
      const resumed = yield* launch(pi, {
        ordinal: 2,
        tools: ["read"],
        catalog,
        existing,
        selection: switchedModel,
      });
      expect(existing.nativeThreadRef?.nativeId).toBeTruthy();
      expect(resumed.thread.nativeThreadRef).toEqual(existing.nativeThreadRef);
      expect(yield* resumed.runtime.observeExecution!).toEqual({
        ...observed,
        model: switchedModel.model,
        effort: switchedModel.effort,
      });
      expect(pi.harness.endpoint.requests[0]?.body).toMatchObject({
        tools: [{ function: { name: "read" } }],
      });
      const otherCaller = {
        ...mainCaller,
        threadId: ThreadId.make("thread:project-b"),
        projectId: projectB,
        bindingId: BindingId.make("binding:project-b"),
        generation: 2,
      };
      yield* insertBinding(otherCaller);
      yield* grantProject("grant-second-skill-project", { projectId: projectB });
      const other = yield* launch(pi, {
        caller: otherCaller,
        cwd: otherCwd,
        catalog,
        tools: ["read"],
      });
      expect(yield* other.runtime.observeExecution!).toEqual({
        ...observed,
        skills: [{ name: "project-b", path: otherPath }],
      });
      yield* other.start("Use $approved and $project-b");
      expect(yield* other.settle).toMatchObject({ status: "completed" });
      const otherRequest = pi.harness.endpoint.requests[1]?.body;
      expect(otherRequest).toMatchObject({ tools: [{ function: { name: "read" } }] });
      expect(JSON.stringify(otherRequest)).toContain("Project B skill.");
      expect(JSON.stringify(otherRequest)).not.toContain("Approved skill.");
      expect(pi.harness.endpoint.requests[0]?.body).toMatchObject({
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: "user",
            content: expect.arrayContaining([
              expect.objectContaining({
                type: "text",
                text: expect.stringContaining("Approved skill."),
              }),
            ]),
          }),
        ]),
      });
    }).pipe(Effect.provide(layer)),
  );
});
