// @effect-diagnostics nodeBuiltinImport:off - suite registration needs artifact availability synchronously.
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EntityVersion,
  RequestId,
  RunId,
  MessageId,
  ThreadId,
  BindingId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  PI_DRIVER_KIND,
  SkillId,
  type OrchestrationV2ProviderThread,
} from "@exodus/contracts/execution";
import {
  AuthSettingsWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
} from "@exodus/contracts/access";
import { ManageSkillPackageCommand, SetBotSkillEnabledCommand } from "@exodus/contracts/bot";
import { PiDriver } from "@exodus/provider-pi/server";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";

import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { readBotSkillInputs, resolveBotSkills } from "../../../src/bot/identity/botSkills.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { makeManagedSkillFiles } from "../../../src/execution/binding/skillResolution.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import { liveThreadShell } from "../../transport/mcp/access/McpToolAccess.testkit.ts";
import { ProjectionStoreV2 } from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagement from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ThreadSearch from "../../../src/execution/engine/streams/ThreadSearch.ts";
import { BUILT_IN_DRIVERS } from "../../../src/composition/drivers/providerBuiltInDrivers.ts";
import {
  grantProject,
  insertBinding,
  insertSource,
  mainCaller,
  projectA,
  projectB,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import { openSourceReader } from "../../../src/source/reader/SourceReader.ts";
import {
  persistProjectSource,
  projectSource,
} from "../../execution/context/ContextAssembler.testkit.ts";
import { readContextEvidence } from "../../../src/execution/context/contextEvidence.ts";
import { initializeMcp, mcpRequest, seedExecutionRun } from "../access/executionHttpTestkit.ts";
import { requirePinnedPiExecutable } from "./piTestHarness.ts";
import { startLocalCodexEndpoint } from "../model/localModelEndpoint.ts";
import { fixture, launch, guardedCommand, layer } from "./piGuardedSession.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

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

const gateContextFetch = Effect.fn("GuardedPiFixture.gateContextFetch")(function* () {
  const arrival = yield* Deferred.make<void>();
  const released = yield* Deferred.make<void>();
  const release = Deferred.succeed(released, undefined);
  yield* Effect.addFinalizer(() => release);
  return {
    wait: Deferred.await(arrival).pipe(Effect.timeout("10 seconds")),
    beforeContextFetch: Deferred.succeed(arrival, undefined).pipe(
      Effect.andThen(Deferred.await(released)),
    ),
    release,
  };
});

const seedCompactionHistory = Effect.fn("GuardedPiFixture.seedCompactionHistory")(function* (
  pi: Effect.Success<ReturnType<typeof fixture>>,
) {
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
        expect(yield* session.settle).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "completed",
        });
        return (yield* session.runtime.readThreadSnapshot({ providerThread: session.thread }))
          .providerThread;
      }),
    );
  }
  return existing!;
});

const awaitCompactingTurn = Effect.fn("GuardedPiFixture.awaitCompactingTurn")(function* (
  session: Effect.Success<ReturnType<typeof launch>>,
) {
  const compaction = (yield* session.runtime.events.pipe(
    Stream.takeUntil((event) => event.type === "compaction.started"),
    Stream.runCollect,
    Effect.timeout("5 seconds"),
  )).at(-1);
  if (compaction?.type !== "compaction.started") {
    return yield* Effect.die("Missing active compaction");
  }
  return compaction.providerTurnId;
});

const heldSkillSteer = {
  messageId: MessageId.make("held-skill-steer"),
  text: "$deploy held steer",
  attachments: [],
  createdBy: "agent",
  creationSource: "mcp",
  linkedSender: {
    threadId: ThreadId.make("steer-thread"),
    environmentId: EnvironmentId.make("steer-environment"),
    title: "Linked steer",
  },
} as const;

function expectLinkedSteer(body: unknown) {
  expect(body).toMatchObject({
    messages: expect.arrayContaining([
      expect.objectContaining({
        role: "user",
        content: expect.arrayContaining([
          expect.objectContaining({
            text: expect.stringContaining(
              String.raw`agent in Exodus thread \"steer-thread\" on linked environment \"steer-environment\" sent this message, not the user.]\n\n$deploy held steer`,
            ),
          }),
        ]),
      }),
    ]),
  });
}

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
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "completed" });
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
      const gate = yield* gateContextFetch();
      const pi = yield* fixture([], { beforeContextFetch: gate.beforeContextFetch });
      const session = yield* launch(pi);
      yield* session.start("Protected question");
      yield* gate.wait;
      yield* revokeProject("revoke-before-provider-request");
      yield* gate.release;
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
      expect(pi.harness.endpoint.requestCount).toBe(0);
      expect(pi.http.permits).toContain(403);
    }).pipe(Effect.provide(layer)),
  );

  it.live("blocks sending a source page after revoking its separate project", () =>
    Effect.gen(function* () {
      const gate = yield* gateContextFetch();
      const pi = yield* fixture([], { beforeContextFetch: gate.beforeContextFetch });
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
      yield* session.start(page.text);
      yield* gate.wait;
      yield* revokeProject("revoke-source-project", { projectId: projectB });
      yield* gate.release;
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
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
            Layer.mock(ProjectionStoreV2)({}),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({ ...liveThreadShell(mainCaller.threadId), projectId: projectA }),
            }),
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
      const gate = yield* gateContextFetch();
      const pi = yield* fixture([], { mcpTools, beforeContextFetch: gate.beforeContextFetch });
      yield* grantProject("grant-mcp-source-project", { projectId: projectB });
      const session = yield* launch(pi, { tools: ["exodus_thread_search"] });
      const { config } = yield* pi.http.issue(session.runId, pi.harness.instanceId);
      const mcpSessionId = yield* initializeMcp(config);
      const response = yield* mcpRequest(
        config,
        "tools/call",
        {
          name: "exodus_thread_search",
          arguments: { projectId: projectB, query: "protected title" },
        },
        mcpSessionId,
      );
      expect(yield* Effect.promise(() => response.text())).toContain(title);

      yield* session.start(title);
      yield* gate.wait;
      yield* revokeProject("revoke-mcp-source-project", { projectId: projectB });
      yield* gate.release;
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
      expect(pi.http.permits).toContain(403);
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
        expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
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
        if (failure === "failingPermit") expect(pi.http.bootstraps).toContain(503);
      }).pipe(Effect.provide(layer)),
  );

  it.live("delivers context for native compaction and blocks compaction after revocation", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([
        { chunks: [{ text: "First answer" }] },
        { chunks: [{ text: "Second answer" }] },
        { chunks: [{ text: "Approved compaction" }] },
        { chunks: [{ text: "Approved turn-prefix summary" }] },
      ]);
      const existing = yield* seedCompactionHistory(pi);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const compaction = yield* launch(pi, { ordinal: 3, existing });
          yield* compaction.start("/compact");
          const terminal = yield* compaction.settle;
          expect(
            terminal?.type === "turn.settled" ? terminal.outcome : undefined,
            JSON.stringify(terminal),
          ).toBe("completed");
        }),
      );
      expect(JSON.stringify(pi.harness.endpoint.requests[2]?.body)).toContain(
        "## identity_and_scene",
      );
      const compaction = yield* launch(pi, { ordinal: 4, existing });
      yield* revokeProject("revoke-before-compaction");
      const failure = yield* Effect.flip(compaction.start("/compact"));
      expect(failure.cause).toMatchObject({ reason: "caller_unavailable" });
      expect(pi.harness.endpoint.requestCount).toBe(4);
    }).pipe(Effect.provide(layer)),
  );

  it.live("settles a held skill steer only when Pi sends its attributed message", () =>
    Effect.gen(function* () {
      const gate = yield* gateContextFetch();
      const arrival = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let holdContext = false;
      yield* Effect.addFinalizer(() => Effect.sync(release.resolve));
      const pi = yield* fixture(
        [
          { chunks: [{ text: "First answer" }] },
          { chunks: [{ text: "Second answer" }] },
          {
            chunks: [{ text: "Compaction" }],
            beforeReply: () => {
              arrival.resolve();
              return release.promise;
            },
          },
          { chunks: [{ text: "Turn-prefix summary" }] },
          { chunks: [{ text: "Steer answer" }] },
        ],
        {
          beforeContextFetch: Effect.suspend(() =>
            holdContext ? gate.beforeContextFetch : Effect.void,
          ),
        },
      );
      const existing = yield* seedCompactionHistory(pi);
      const session = yield* launch(pi, { ordinal: 3, existing });
      holdContext = true;
      yield* session.start("/compact");
      yield* gate.wait;
      const providerTurnId = yield* awaitCompactingTurn(session);
      yield* session.steer(providerTurnId, heldSkillSteer);
      const statuses = readContextEvidence(session.runId).pipe(
        Effect.map((rows) => rows.map(({ status }) => status)),
      );
      expect(yield* statuses).toEqual(["prepared", "prepared"]);
      yield* gate.release;
      yield* Effect.promise(() => arrival.promise).pipe(Effect.timeout("5 seconds"));
      expect(yield* statuses).toEqual(["submitted", "prepared"]);
      release.resolve();
      const events = yield* session.runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.settled"),
        Stream.runCollect,
        Effect.timeout("10 seconds"),
      );
      expect(events.at(-1)).toMatchObject({ outcome: "completed" });
      const settled = events.findLast((event) => event.type === "turn.settled");
      // Two summary requests and one subsequent skill response; the two seed turns
      // belong to separate provider turns. The final reply must not replace the summary cost.
      expect(pi.harness.endpoint.requestCount).toBe(5);
      expect(settled).toMatchObject({
        tokenUsage: { usageStatus: "complete", inputTokens: 30, outputTokens: 15 },
      });
      expectLinkedSteer(pi.harness.endpoint.requests.at(-1)?.body);
      expect(yield* statuses).toEqual(["submitted", "submitted"]);
    }).pipe(Effect.provide(layer)),
  );

  it.live("blocks the idle cache warmer after revocation", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([{ chunks: [{ text: "Cacheable answer" }] }], {
        cacheWarmer: true,
      });
      const session = yield* launch(pi);
      yield* session.start("Protected cacheable prompt");
      expect(yield* session.settle).toMatchObject({
        type: "turn.settled",
        origin: "native",
        outcome: "completed",
      });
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
      yield* Effect.promise(() => codex.connected).pipe(Effect.timeout("5 seconds"));
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
      expect(pi.http.permits).toContain(403);
      expect(codex.responseCreates).toBe(0);
      expect(codex.httpRequests).toBe(0);
      expect(yield* readContextEvidence(session.runId)).toMatchObject([{ status: "unknown" }]);
    }).pipe(Effect.provide(layer)),
  );

  it.live(
    "expands the exact installed Markdown through the pinned Pi runtime only after an explicit grant",
    () =>
      Effect.gen(function* () {
        const pi = yield* fixture([{ chunks: [{ text: "Understood" }] }]);
        const dispatch = yield* makeCommandDispatch(
          verifyHumanOperatePrincipal({
            subject: "owner",
            sessionId: "test-managed",
            scopes: [
              AuthSettingsWriteScope,
              AuthOrchestrationReadScope,
              AuthOrchestrationOperateScope,
            ],
          }),
        );
        const install = yield* dispatch({
          requestId: RequestId.make("install"),
          expectedVersion: null,
          command: ManageSkillPackageCommand,
          payload: {
            operation: "install",
            document:
              "---\nname: meeting-notes\ndescription: Prepare meeting notes\nversion: 1.2.0\n---\nUse one bullet per decision.\n",
          },
        });
        if (
          install.command !== ManageSkillPackageCommand ||
          install.outcome.kind !== "success" ||
          !install.outcome.value
        )
          return yield* Effect.die("Install failed");
        const { skillId } = install.outcome.value;
        const enable = yield* dispatch({
          requestId: RequestId.make("enable"),
          expectedVersion: EntityVersion.make(1),
          command: ManageSkillPackageCommand,
          payload: { operation: "enable", skillId },
        });
        expect(enable.outcome.kind).toEqual("success");
        const allowed = Effect.gen(function* () {
          return resolveBotSkills({
            ...(yield* readBotSkillInputs(mainCaller.botId)),
            discovered: [],
            targetProjectId: mainCaller.projectId,
          }).allowedSkillIds;
        });
        expect(yield* allowed).toEqual([]);
        const grant = yield* dispatch({
          requestId: RequestId.make("grant"),
          expectedVersion: null,
          command: SetBotSkillEnabledCommand,
          payload: { botId: mainCaller.botId, skillId, enabled: true },
        });
        expect(grant.outcome.kind).toEqual("success");
        const allowedSkillIds = yield* allowed;
        expect(allowedSkillIds).toEqual([skillId]);
        const snapshot = yield* seedExecutionRun({
          runId: RunId.make("managed-skill-admission"),
          ordinal: 1,
          cwd: pi.harness.cwd,
          modelSelection: {
            instanceId: pi.harness.instanceId,
            model: pi.harness.model,
            effort: "high",
          },
          allowedSkillIds,
        });
        const read = yield* makeManagedSkillFiles(yield* SqlClient.SqlClient);
        const catalog = yield* read(snapshot);
        const session = yield* launch(pi, { ordinal: 2, catalog, tools: ["read"] });
        expect(yield* session.runtime.observeExecution!).toMatchObject({
          skills: [{ name: "meeting-notes", path: catalog[0]?.path }],
        });
        yield* session.start("Use $meeting-notes");
        expect(yield* session.settle).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "completed",
        });
        expect(pi.harness.endpoint.requests).toHaveLength(1);
        expect(pi.harness.endpoint.requests[0]?.body).toMatchObject({
          messages: expect.arrayContaining([
            expect.objectContaining({
              role: "user",
              content: expect.arrayContaining([
                expect.objectContaining({
                  type: "text",
                  text: expect.stringContaining("Use one bullet per decision."),
                }),
              ]),
            }),
          ]),
        });
        const revoke = yield* dispatch({
          requestId: RequestId.make("revoke"),
          expectedVersion: EntityVersion.make(1),
          command: SetBotSkillEnabledCommand,
          payload: { botId: mainCaller.botId, skillId, enabled: false },
        });
        expect(revoke.outcome.kind).toEqual("success");
        expect(yield* allowed).toEqual([]);
        expect(yield* Effect.flip(read(snapshot))).toEqual({ _tag: "target_invalidated" });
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
      const observed = {
        model: pi.harness.model,
        effort: "high",
        skills,
        executionLocation: { host: NodeOS.hostname(), cwd: NodeFS.realpathSync(pi.harness.cwd) },
      };
      const existing = yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* launch(pi, { tools: ["read"], catalog });
          expect(yield* session.runtime.observeExecution!).toEqual(observed);
          yield* session.start("Use $approved");
          expect(yield* session.settle).toMatchObject({
            type: "turn.settled",
            origin: "native",
            outcome: "completed",
          });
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
        executionLocation: { host: NodeOS.hostname(), cwd: NodeFS.realpathSync(otherCwd) },
      });
      yield* other.start("Use $approved and $project-b");
      expect(yield* other.settle).toMatchObject({
        type: "turn.settled",
        origin: "native",
        outcome: "completed",
      });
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

  it.live("frames an agent's native skill expansion with attributed context", () =>
    Effect.gen(function* () {
      const pi = yield* fixture([{ chunks: [{ text: "Skill answer" }] }]);
      const { catalog } = yield* writeProjectSkills(pi);
      const source = projectSource("slash-reference");
      yield* persistProjectSource(source);
      const session = yield* launch(pi, {
        catalog,
        references: [{ category: "explicit_reference", source, text: "Verified dynamic material" }],
      });
      const sender = ThreadId.make("thread:skill-sender");
      yield* session.start("/skill:approved slash argument", sender);
      expect(yield* session.settle).toMatchObject({
        type: "turn.settled",
        origin: "native",
        outcome: "completed",
      });
      const payload = JSON.stringify(pi.harness.endpoint.requests[0]?.body);
      expect(payload).toMatch(
        /## identity_and_scene.*Verified dynamic material.*## current_request.*thread:skill-sender.*\/skill:approved slash argument.*Pi command expansion:.*<skill name=/,
      );
    }).pipe(Effect.provide(layer)),
  );
});
