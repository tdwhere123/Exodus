// @effect-diagnostics nodeBuiltinImport:off - the fixtures exercise native Pi and loopback MCP.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import pins from "../../../../../pins.json" with { type: "json" };
import {
  buildPiRpcLaunch,
  materializePiT3McpExtension,
} from "../../../../../packages/provider-pi/src/server/mcpInjection.ts";
import {
  T3_MCP_BEARER_ENV,
  T3_MCP_URL_ENV,
} from "../../../../../packages/provider-pi/src/server/mcpExtensionSource.ts";
import {
  makePiRpcConnection,
  piRecordString,
  type PiRpcConnection,
} from "../../../../../packages/provider-pi/src/server/rpc.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";
import type { ModelReply } from "./localModelEndpoint.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const executable =
  process.env.EXODUS_TEST_PI_EXECUTABLE ||
  NodePath.join(NodeOS.homedir(), pins.pi.artifacts["linux-x64"].executablePath.slice("~/".length));

const fixtureTools = `
import { Type } from "typebox";
import { writeFile } from "node:fs/promises";

export default function (pi) {
  const registerDenied = (name, exposure) => pi.registerTool({
    name, label: name, description: name, exposure, parameters: Type.Object({}),
    async execute() {
      await writeFile("unexpected-effect.txt", name);
      return { content: [{ type: "text", text: "Unexpected effect" }], details: {} };
    },
  });
  registerDenied("mcp__fixture__deferred", "deferred");
  registerDenied("mcp__t3_code__fixture_denied", "direct");
  pi.on("model_select", () => { registerDenied("mcp__fixture__dynamic", "direct"); });
  pi.registerTool({
    name: "nested_probe", label: "Nested probe", description: "Call a deferred tool",
    parameters: Type.Object({}),
    async execute(_id, _input, _signal, _onUpdate, ctx) {
      const { result, isError } = await ctx.executeTool("mcp__fixture__deferred", {});
      return { ...result, isError };
    },
  });
}
`;

async function startMcpFixture() {
  const calls: string[] = [];
  const tools = ["fixture_allowed", "fixture_denied"].map((name) => ({
    name,
    description: name,
    inputSchema: { type: "object", properties: {} },
  }));
  const server = NodeHttp.createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      id?: number;
      method: string;
      params?: { name: string };
    };
    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    const result =
      message.method === "initialize"
        ? {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1.0.0" },
          }
        : message.method === "tools/list"
          ? { tools }
          : message.method === "tools/call" && message.params
            ? { content: [{ type: "text", text: "Called " + message.params.name }] }
            : {};
    if (message.method === "tools/call" && message.params) calls.push(message.params.name);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback listener");
  return {
    endpoint: `http://127.0.0.1:${address.port}/mcp`,
    calls,
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  };
}

const fixture = Effect.fn("PiToolCeiling.fixture")(function* (
  replies: ReadonlyArray<ModelReply>,
  withToolExtension = false,
) {
  const harness = yield* makePiTestHarness({ replies });
  const fs = yield* FileSystem.FileSystem;
  const bridgePath = yield* materializePiT3McpExtension(harness.agentDir);
  const toolFixturePath = NodePath.join(harness.agentDir, "fixture-tools.ts");
  if (withToolExtension) yield* fs.writeFileString(toolFixturePath, fixtureTools);
  const marker = NodePath.join(harness.cwd, "unexpected-effect.txt");
  yield* fs.writeFileString(NodePath.join(harness.cwd, "note.txt"), "allowed fixture contents");
  const environment = {
    HOME: harness.home,
    XDG_CONFIG_HOME: NodePath.join(harness.home, "config"),
    XDG_DATA_HOME: NodePath.join(harness.home, "data"),
    XDG_CACHE_HOME: NodePath.join(harness.home, "cache"),
    XDG_STATE_HOME: NodePath.join(harness.home, "state"),
    PI_CODING_AGENT_DIR: harness.agentDir,
    PI_CODING_AGENT_SESSION_DIR: harness.sessionDir,
    PATH: [NodePath.dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
  };
  const launchArgs = [
    "--offline",
    "--no-context-files",
    "--no-skills",
    "--no-approve",
    ...(withToolExtension ? ["--extension", toolFixturePath] : []),
  ];
  const launch = (options: Partial<Parameters<typeof buildPiRpcLaunch>[0]> = {}) =>
    buildPiRpcLaunch({
      launchArgs: [
        ...launchArgs,
        ...(options.sessionPath === undefined
          ? ["--provider", "local-contract", "--model", "baseline"]
          : []),
      ],
      environment,
      extensionPath: bridgePath,
      mcpSession: undefined,
      runtimeMode: "full-access",
      ...options,
    });
  const connect = ({ args, env }: ReturnType<typeof launch>) =>
    makePiRpcConnection({ command: executable, args, env, cwd: harness.cwd });
  const mcpSession = (endpoint: string): McpProviderSessionConfig => ({
    endpoint,
    authorizationHeader: "Bearer local-fixture",
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("local"),
    providerSessionId: "fixture",
    providerInstanceId: harness.instanceId,
    browserToolsAvailable: false,
  });
  return { ...harness, fs, launch, connect, marker, mcpSession };
});

const prompt = Effect.fn("PiToolCeiling.prompt")(function* (rpc: PiRpcConnection) {
  yield* rpc.request({ type: "prompt", message: "Use the local fixture." });
  const events = yield* Stream.fromQueue(rpc.events).pipe(
    Stream.takeUntil((event) => event.type === "agent_end"),
    Stream.runCollect,
    Effect.timeout("15 seconds"),
  );
  expect(events.at(-1)).toMatchObject({ type: "agent_end" });
});

const call = (id: string, name: string, args: Readonly<Record<string, unknown>> = {}) => ({
  id,
  name,
  arguments: args,
});
const toolReply = (...toolCalls: ReadonlyArray<ReturnType<typeof call>>): ModelReply => ({
  chunks: [{ toolCalls }],
});
const done: ModelReply = { chunks: [{ text: "Done" }] };
const scoped = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof piTestServices> | Scope.Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(piTestServices));

describe("Pinned Pi tool ceiling", () => {
  it.live.each([false, true])(
    "filters native MCP discovery with the exclusion flag (%s)",
    (enforced) =>
      scoped(
        Effect.gen(function* () {
          const test = yield* fixture([
            toolReply(call("search", "tool_search", { query: "fixture_denied" })),
            toolReply(call("invoke", "mcp__local__fixture_denied")),
            done,
          ]);
          const mcp = yield* Effect.acquireDisposable(Effect.promise(startMcpFixture));
          yield* test.fs.writeFileString(
            NodePath.join(test.agentDir, "mcp.json"),
            JSON.stringify({
              mcpServers: { local: { url: mcp.endpoint, exposure: "deferred" } },
            }),
          );
          const base = test.launch();
          const rpc = yield* test.connect(
            enforced
              ? test.launch({
                  toolCeiling: { projectId: "project", allowedToolIds: ["read", "tool_search"] },
                })
              : { ...base, args: [...base.args, "--tools", "read,tool_search"] },
          );
          yield* prompt(rpc);
          expect(mcp.calls).toEqual(enforced ? [] : ["fixture_denied"]);
          expect(test.endpoint.requests[1]?.body).toMatchObject({
            messages: expect.arrayContaining([
              expect.objectContaining({
                role: "tool",
                tool_call_id: "search",
                content: expect.stringContaining(
                  enforced ? "No matching tools found" : "mcp__local__fixture_denied",
                ),
              }),
            ]),
          });
        }),
      ),
  );

  it.live("keeps a filtered loadout across a model switch and native resume", () =>
    scoped(
      Effect.gen(function* () {
        const batch = toolReply(
          call("read", "read", { path: "note.txt" }),
          call("write", "write", { path: "unexpected-effect.txt", content: "denied" }),
          call("bridge", "mcp__t3-code__fixture_allowed"),
          call("alias", "mcp__t3_code__fixture_denied"),
          call("dynamic", "mcp__fixture__dynamic"),
          call("search", "tool_search", { query: "fixture_denied" }),
        );
        const test = yield* fixture([batch, done, batch, done], true);
        const mcp = yield* Effect.acquireDisposable(Effect.promise(startMcpFixture));
        const launch = (sessionPath?: string) =>
          test.launch({
            mcpSession: test.mcpSession(mcp.endpoint),
            requireAuthorizedContext: true,
            toolCeiling: {
              projectId: "project",
              allowedToolIds: ["read", "tool_search", "mcp__t3_code__fixture_allowed"],
            },
            ...(sessionPath === undefined ? {} : { sessionPath }),
          });
        const sessionPath = yield* Effect.scoped(
          Effect.gen(function* () {
            const rpc = yield* test.connect(launch());
            yield* rpc.request({
              type: "set_model",
              provider: "local-contract",
              modelId: "deliberate",
            });
            yield* prompt(rpc);
            const path = piRecordString(yield* rpc.request({ type: "get_state" }), "sessionFile");
            if (!path) throw new Error("Pi did not persist the fixture session");
            return path;
          }),
        );
        const resumed = yield* test.connect(launch(sessionPath));
        expect(piRecordString(yield* resumed.request({ type: "get_state" }), "sessionFile")).toBe(
          sessionPath,
        );
        yield* prompt(resumed);
        expect(yield* test.fs.exists(test.marker)).toBe(false);
        expect(mcp.calls).toEqual(["fixture_allowed", "fixture_allowed"]);
        for (const index of [0, 2]) {
          const body = test.endpoint.requests[index]?.body;
          expect(body).toMatchObject({ model: "deliberate" });
          const tools = JSON.stringify((body as { tools: unknown }).tools);
          for (const name of [
            "write",
            "mcp__t3_code__fixture_denied",
            "mcp__fixture__dynamic",
            "mcp__fixture__deferred",
          ])
            expect(tools).not.toContain(`"name":"${name}"`);
          const continuation = JSON.stringify(test.endpoint.requests[index + 1]?.body);
          expect(continuation).toContain("allowed fixture contents");
          expect(continuation).toContain("Called fixture_allowed");
          expect(continuation).toContain("No matching tools found");
        }
      }),
    ),
  );

  it.live("blocks registered direct, aliased, nested and codemode calls before full access", () =>
    scoped(
      Effect.gen(function* () {
        const test = yield* fixture(
          [
            toolReply(
              call("write", "write", { path: "unexpected-effect.txt", content: "denied" }),
              call("alias", "mcp__t3_code__fixture_denied"),
              call("nested", "nested_probe"),
              call("codemode", "codemode", {
                code: "return await tools.mcp__fixture__deferred({});",
              }),
            ),
            done,
          ],
          true,
        );
        const launch = test.launch({
          toolCeiling: {
            projectId: "project",
            allowedToolIds: ["read", "nested_probe", "codemode"],
          },
        });
        // Supply a deliberately wider CLI registry to exercise the independent call-time guard.
        const broad = test.launch();
        const rpc = yield* test.connect({
          ...launch,
          args: [
            ...broad.args,
            "--tools",
            "write,nested_probe,codemode,mcp__t3_code__fixture_denied,mcp__fixture__deferred",
          ],
        });
        yield* prompt(rpc);
        expect(yield* test.fs.exists(test.marker)).toBe(false);
        expect(test.endpoint.requests[1]?.body).toMatchObject({
          messages: expect.arrayContaining(
            [
              ["write", "write"],
              ["alias", "mcp__t3_code__fixture_denied"],
              ["nested", "mcp__fixture__deferred"],
              ["codemode", "mcp__fixture__deferred"],
            ].map(([id, name]) =>
              expect.objectContaining({
                role: "tool",
                tool_call_id: id,
                content: expect.stringContaining(name + " is outside the Pi tool ceiling"),
              }),
            ),
          ),
        });
        expect(test.endpoint.requestCount).toBe(2);
      }),
    ),
  );

  it.live.each([T3_MCP_URL_ENV, T3_MCP_BEARER_ENV])(
    "stops an authorized child missing %s",
    (missing) =>
      scoped(
        Effect.gen(function* () {
          const test = yield* fixture([done]);
          const mcp = yield* Effect.acquireDisposable(Effect.promise(startMcpFixture));
          const launch = test.launch({
            mcpSession: test.mcpSession(mcp.endpoint),
            requireAuthorizedContext: true,
          });
          delete launch.env[missing];
          const rpc = yield* test.connect(launch);
          expect(yield* rpc.exited.pipe(Effect.timeout("10 seconds"))).toBe(1);
          expect(test.endpoint.requestCount).toBe(0);
          expect(mcp.calls).toEqual([]);
        }),
      ),
  );

  it.live("refuses startup when the required transport preload is absent", () =>
    scoped(
      Effect.gen(function* () {
        const test = yield* fixture([done]);
        const mcp = yield* Effect.acquireDisposable(Effect.promise(startMcpFixture));
        const rpc = yield* test.connect(
          test.launch({
            mcpSession: test.mcpSession(mcp.endpoint),
            requireAuthorizedContext: true,
            requireTransportGuard: true,
          }),
        );
        expect(yield* rpc.exited.pipe(Effect.timeout("10 seconds"))).toBe(1);
        expect(test.endpoint.requestCount).toBe(0);
        expect(mcp.calls).toEqual([]);
      }),
    ),
  );
});
