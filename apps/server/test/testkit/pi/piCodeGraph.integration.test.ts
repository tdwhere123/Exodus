// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the pinned Pi executable at registration.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { StdioTransport } from "@earendil-works/pi-mcp";
import { MainSendCommand, MainSendResult } from "@exodus/contracts/conversation";
import {
  BindingId,
  CommandId,
  ProjectId,
  RequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as NodeProcess from "node:process";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  CodeGraphManagedLaunchPort,
  type CodeGraphManagedLaunch,
  type PrepareCodeGraphLaunch,
} from "../../../src/access/external-mcp/codeGraph.ts";
import { liveDiscoveryIo } from "../../../src/access/external-mcp/discovery.ts";
import { makeExternalMcpRegistry } from "../../../src/access/external-mcp/registry.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import {
  insertMainBindingInTx,
  nextMainGenerationInTx,
  switchMainPointerInTx,
} from "../../../src/conversation/main/mainStore.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject, operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const binary = NodeProcess.env.EXODUS_TEST_CODEGRAPH_BINARY;
const decodeSend = Schema.decodeUnknownEffect(MainSendResult);
const encodeArgs = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const serverId = "codegraph";
const tool = "codegraph_explore";
const directTestLaunch: CodeGraphManagedLaunch = {
  command: (executable, args) => [executable, ...args],
  confirm: () => Effect.void,
  supervise: (work) => work,
};
const testLaunchPort: PrepareCodeGraphLaunch = () => Effect.succeed(directTestLaunch);
const invoke = (id: string, projectPath: string) => ({
  chunks: [
    {
      toolCalls: [
        {
          id,
          name: "mcp__exodus__exodus_mcp_call",
          arguments: {
            serverId,
            version: 3,
            tool,
            requestId: id,
            argumentsJson: encodeArgs({ query: "starLight", projectPath }),
          },
        },
      ],
    },
  ],
});

const fixture = Effect.fn("CodeGraphTest.index")(function* (executable: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "exodus-graph-" }));
  const project = path.join(root, "project");
  const outside = path.join(root, "outside");
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = {
    HOME: root,
    TMPDIR: root,
    PATH: "/usr/bin:/bin",
    CODEGRAPH_TELEMETRY: "0",
    CODEGRAPH_NO_DAEMON: "1",
    CODEGRAPH_NO_UPDATE_CHECK: "1",
  };
  for (const [cwd, marker] of [
    [project, "LANTERN_5931"],
    [outside, "ORCHID_8204"],
  ] as const) {
    yield* fs.makeDirectory(cwd);
    yield* fs.writeFileString(
      path.join(cwd, "demo.ts"),
      'export function starLight() { return "' + marker + '"; }\n',
    );
    const options = { cwd, env, extendEnv: false };
    yield* spawner.string(ChildProcess.make("git", ["init", "-q"], options));
    const version = yield* spawner.string(ChildProcess.make(executable, ["--version"], options));
    expect(version.trim()).toBe("1.6.4");
    yield* spawner.string(ChildProcess.make(executable, ["init", "-y", "--local-only"], options));
    expect(yield* fs.exists(path.join(cwd, ".codegraph"))).toBe(true);
  }
  return { project, outside };
});

// This integration requires the operator-selected CodeGraph bundle. Never fall back to a personal executable.
it.live.runIf(Boolean(binary))(
  "limits real Pi stdio exploration to the bound project and rejects a new call after revocation",
  () =>
    Effect.gen(function* () {
      const { project, outside } = yield* fixture(binary!);
      const starts = yield* Effect.acquireRelease(
        Effect.sync(() => vi.spyOn(StdioTransport.prototype, "start")),
        (spy) =>
          Effect.sync(() => {
            spy.mockRestore();
          }),
      );
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [
              {
                toolCalls: [
                  { id: "search", name: "tool_search", arguments: { query: "exodus_mcp_call" } },
                ],
              },
            ],
          },
          invoke("outside", outside),
          invoke("inside", project),
          {
            ...invoke("revoked", project),
            beforeReply: () => {
              entered.resolve();
              return release.promise;
            },
          },
          { chunks: [{ text: "Done." }] },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const projectId = ProjectId.make("project:graph");
        yield* (yield* ProjectService).create({
          commandId: CommandId.make("project:graph"),
          projectId,
          title: "Graph",
          workspaceRoot: project,
        });
        const {
          bot: { botId },
          mainConversation: { conversationId },
        } = yield* (yield* BotService).createBot({
          name: "Reader",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        expect((yield* grantProject("graph-grant", { botId, projectId })).outcome.kind).toBe(
          "success",
        );
        const sql = yield* SqlClient.SqlClient;
        const threadId = ThreadId.make("thread:graph");
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            const { binding } = yield* insertMainBindingInTx({
              bindingId: BindingId.make("binding:graph"),
              conversationId,
              botId,
              cwd: project,
              threadId,
              projectId,
              now,
              generation: yield* nextMainGenerationInTx(conversationId),
            });
            yield* switchMainPointerInTx(binding, undefined, now);
          }),
        );
        const registry = yield* makeExternalMcpRegistry();
        yield* registry.change({
          serverId,
          requestId: RequestId.make("configure"),
          expectedVersion: 0,
          change: { kind: "configureCodeGraph", name: "CodeGraph", projectId },
        });
        yield* registry.change({
          serverId,
          requestId: RequestId.make("check"),
          expectedVersion: 1,
          change: { kind: "check" },
        });
        const [server] = (yield* registry.list()).servers;
        expect(server).toMatchObject({ state: "available", localProjectId: projectId, grants: [] });
        expect(server?.tools).toContain(tool);
        yield* registry.change({
          serverId,
          requestId: RequestId.make("grant"),
          expectedVersion: 2,
          change: { kind: "grant", botId, tools: [tool] },
        });
        const send = yield* makeCommandDispatch(operatorPrincipal);
        const { outcome } = yield* send({
          command: MainSendCommand,
          requestId: RequestId.make("explore"),
          expectedVersion: null,
          payload: { botId, text: "Explore starLight in my project." },
        });
        if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
        const sent = yield* decodeSend(outcome.value);
        expect(sent).toMatchObject({ threadId, projectId });
        const events = yield* EventSinkV2;
        yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("20 seconds"));
        yield* registry.change({
          serverId,
          requestId: RequestId.make("revoke"),
          expectedVersion: 3,
          change: { kind: "grant", botId, tools: [] },
        });
        release.resolve();
        expect((yield* registry.list()).servers[0]?.grants).toEqual([]);
        const { event } = yield* events.stream({ threadId, afterSequence: 0, bounded: true }).pipe(
          Stream.filter(
            ({ event }) =>
              (event.type === "run.created" || event.type === "run.updated") &&
              event.payload.userMessageId === sent.messageId &&
              ["completed", "failed", "cancelled", "interrupted"].includes(event.payload.status),
          ),
          Stream.runHead,
          Effect.timeout("20 seconds"),
          Effect.map(Option.getOrThrow),
        );
        expect(event.payload).toMatchObject({ status: "completed" });
        const requests = pi.endpoint.requests;
        expect(requests).toHaveLength(5);
        const lastTool = (index: number) => {
          const body = requests[index]!.body as { messages: { role: string; content: unknown }[] };
          return encodeArgs(
            body.messages.filter((message) => message.role === "tool").at(-1)?.content,
          );
        };
        expect(lastTool(2)).toMatch(/capability_denied|invalid_request/);
        expect(lastTool(3)).toContain("LANTERN_5931");
        expect(lastTool(4)).toContain("capability_denied");
        expect(lastTool(4)).not.toContain("LANTERN_5931");
        for (const request of requests) expect(request.rawBody).not.toContain("ORCHID_8204");
        // Only discovery and the granted invocation may launch processes.
        expect(starts).toHaveBeenCalledTimes(2);
        for (const instance of starts.mock.contexts) {
          if (!(instance instanceof StdioTransport)) throw new Error("Missing transport");
          expect(instance.pid).toBeUndefined();
          expect(instance.options.cwd).toBe(project);
          expect(instance.options.inheritEnv).toBe(false);
          expect(NodeFS.existsSync(instance.options.env!.HOME!)).toBe(false);
        }
      }).pipe(
        Effect.ensuring(Effect.sync(() => release.resolve())),
        Effect.provide(
          productionPiLayer(pi, { externalMcp: liveDiscoveryIo }).pipe(
            Layer.provide(Layer.succeed(CodeGraphManagedLaunchPort, testLaunchPort)),
          ),
        ),
      );
    }).pipe(
      Effect.provide(piTestServices),
      Effect.provideService(CodeGraphManagedLaunchPort, testLaunchPort),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: binary }),
      ),
    ),
);
