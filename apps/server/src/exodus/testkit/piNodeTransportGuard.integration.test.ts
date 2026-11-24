// @effect-diagnostics nodeBuiltinImport:off - the fixture measures actual loopback socket traffic.
import { expect, it } from "@effect/vitest";
import {
  EXECUTION_CONTEXT_ACK_PATH,
  EXECUTION_CONTEXT_PATH,
} from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { McpServer } from "effect/ai";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";

import { revokeProject } from "../authorization/Authorization.testkit.ts";
import { fixture, guardedCommand, launch, layer } from "./piGuardedSession.testkit.ts";
import { piTestExecutable, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const startEndpoint = Effect.fn("NodeTransportFixture.startEndpoint")(function* (secure: boolean) {
  let requests = 0;
  let bytes = 0;
  const reply: NodeHttp.RequestListener = (incoming, response) => {
    requests++;
    incoming.resume();
    incoming.once("end", () => response.writeHead(204).end());
  };
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const listener = secure
        ? NodeHttps.createServer(
            {
              cert: NodeFS.readFileSync(
                new URL("../../peer/fixtures/localhost-cert.pem", import.meta.url),
              ),
              key: NodeFS.readFileSync(
                new URL("../../peer/fixtures/localhost-key.pem", import.meta.url),
              ),
            },
            reply,
          )
        : NodeHttp.createServer(reply);
      listener.on(secure ? "secureConnection" : "connection", (socket) => {
        socket.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
        });
      });
      await new Promise<void>((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", resolve);
      });
      return listener;
    }),
    (listener) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            listener.close(() => resolve());
            listener.closeAllConnections();
          }),
      ),
  );
  const address = server.address();
  if (address === null || typeof address === "string")
    return yield* Effect.die("Expected a TCP listener.");
  return {
    url: `${secure ? "https" : "http"}://127.0.0.1:${address.port}/model`,
    traffic: () => ({ requests, bytes }),
  };
});

const spawnProbe = Effect.fn("NodeTransportFixture.spawnProbe")(function* (
  command: ReturnType<typeof guardedCommand>,
  source: string,
  stdin?: Stream.Stream<Uint8Array>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.spawn(
    ChildProcess.make(
      command.command,
      [...command.args.slice(0, 2), "--input-type=module", "--eval", source],
      { ...command.options, ...(stdin === undefined ? {} : { stdin }) },
    ),
  );
});

it.live.each([
  { transport: "http", secure: false },
  { transport: "https", secure: true },
])(
  "sends permitted $transport requests and blocks new bytes after revocation on an assigned socket",
  ({ transport, secure }) =>
    Effect.gen(function* () {
      const endpoint = yield* startEndpoint(secure);
      const deniedEndpoint = yield* startEndpoint(secure);
      const pi = yield* fixture([]);
      const { config } = yield* launch(pi);
      yield* config.execution!.armContext!("Transport fixture", "transport-assembly");
      const release = yield* Deferred.make<Uint8Array>();
      const probe = yield* spawnProbe(
        guardedCommand(pi.harness),
        `
      import { get, request } from "node:${transport}";
      import { once } from "node:events";
      const guard = globalThis.__exodusTransportGuard;
      guard.enableBridge(guard.bridgeToken());
      const mcp = ${JSON.stringify(config.endpoint)};
      const contextRequest = (path, body) => fetch(new URL(path, mcp), {
        method: "POST",
        headers: { authorization: "Bearer " + guard.bridgeToken(), "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const { deliveryId } = await (await contextRequest(${JSON.stringify(EXECUTION_CONTEXT_PATH)})).json();
      const ack = await contextRequest(${JSON.stringify(EXECUTION_CONTEXT_ACK_PATH)}, { deliveryId });
      if (ack.status !== 204) throw new Error("Expected acknowledged transport fixture context");
      const options = ${JSON.stringify(secure ? { rejectUnauthorized: false } : {})};
      const url = ${JSON.stringify(endpoint.url)};
      function discard(response) {
        if (response.statusCode !== 204) throw new Error("Expected success");
        response.resume();
        return once(response, "end");
      }
      await discard((await once(get(url, options), "response"))[0]);
      const post = request(url, { ...options, method: "POST" });
      post.flushHeaders();
      post.write("body");
      post.end();
      await discard((await once(post, "response"))[0]);
      const call = request(${JSON.stringify(deniedEndpoint.url)}, { ...options, method: "POST" });
      const [socket] = await once(call, "socket");
      if (${secure} ? socket.secureConnecting : socket.connecting) {
        await once(socket, ${JSON.stringify(secure ? "secureConnect" : "connect")});
      }
      const denied = new Promise((resolve, reject) => {
        call.once("error", resolve);
        call.once("response", () => reject(new Error("Unexpected egress")));
      });
      process.stdout.write("socket-ready\\n");
      for await (const _ of process.stdin) {
        call.write("protected body");
        call.end();
        process.stdout.write((await denied).message + "\\n");
        break;
      }
    `,
        Stream.fromEffect(Deferred.await(release)),
      );
      const output = yield* probe.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.tap((line) =>
          line === "socket-ready"
            ? revokeProject("revoke-before-first-socket-write").pipe(
                Effect.andThen(Deferred.succeed(release, new TextEncoder().encode("go\n"))),
              )
            : Effect.void,
        ),
        Stream.runCollect,
      );
      const diagnostic = yield* probe.stderr.pipe(Stream.decodeText(), Stream.mkString);
      expect(yield* probe.exitCode, diagnostic).toBe(0);
      expect(output).toEqual(["socket-ready", "Exodus denied this Pi execution send."]);
      expect(endpoint.traffic()).toEqual({ requests: 2, bytes: expect.any(Number) });
      expect(endpoint.traffic().bytes).toBeGreaterThan(0);
      expect(deniedEndpoint.traffic()).toEqual({ requests: 0, bytes: 0 });
    }).pipe(Effect.provide(layer)),
);

it.live("rejects custom connection routes on the Run MCP endpoint", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([]);
    const session = yield* launch(pi);
    const { config } = yield* pi.http.issue(session.runId, pi.harness.instanceId);
    const probe = yield* spawnProbe(
      guardedCommand(pi.harness),
      `
      import assert from "node:assert/strict";
      import { Agent, request } from "node:http";
      const guard = globalThis.__exodusTransportGuard;
      guard.enableBridge(guard.bridgeToken());
      const url = ${JSON.stringify(config.endpoint)};
      let attempts = 0;
      const route = () => { attempts++; throw new Error("Custom route was invoked"); };
      const options = { method: "POST", headers: { authorization: "Bearer " + guard.bridgeToken() } };
      const denied = /require the local bridge route/;
      await assert.rejects(fetch(url, { ...options, dispatcher: { dispatch: route } }), denied);
      await assert.rejects(fetch(url, { ...options, agent: new Agent() }), denied);
      const agent = new Agent();
      agent.createConnection = route;
      for (const override of [
        { agent }, { createConnection: route }, { lookup: route },
        { socketPath: "/unused" }, { localAddress: "127.0.0.1" },
        { host: "localhost" }, { hostname: "localhost" },
        { headers: { ...options.headers, host: "localhost" } },
      ]) {
        assert.throws(() => request(url, { ...options, ...override }).end(), denied);
      }
      assert.equal(attempts, 0);
      await new Promise((resolve, reject) => {
        const call = request(url, options, (response) => { response.resume(); resolve(); });
        call.once("error", reject);
        call.end();
      });
    `,
    );
    const diagnostic = yield* probe.stderr.pipe(Stream.decodeText(), Stream.mkString);
    expect(yield* probe.exitCode, diagnostic).toBe(0);
    expect(pi.harness.endpoint.requestCount).toBe(0);
  }).pipe(Effect.provide(layer)),
);

it.live("keeps authenticated MCP fetches on loopback with Request and global dispatchers", () =>
  Effect.gen(function* () {
    const streamEnded = yield* Deferred.make<void>();
    const pi = yield* fixture([], {
      mcpTools: McpServer.event({
        name: "fixture.stream",
        payload: Schema.Struct({}),
        stream: () =>
          Effect.succeed({
            cursor: null,
            items: Stream.never.pipe(Stream.onExit(() => Deferred.succeed(streamEnded, undefined))),
          }),
      }),
    });
    const session = yield* launch(pi);
    const { config } = yield* pi.http.issue(session.runId, pi.harness.instanceId);
    const probe = yield* spawnProbe(
      guardedCommand(pi.harness),
      `
      import assert from "node:assert/strict";
      import { createRequire } from "node:module";
      const undici = createRequire(${JSON.stringify(piTestExecutable)})("undici");
      const guard = globalThis.__exodusTransportGuard;
      guard.installTransport(undici);
      const url = ${JSON.stringify(config.endpoint)};
      const options = {
        method: "POST",
        headers: {
          authorization: "Bearer " + guard.bridgeToken(),
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "1" } },
        }),
      };
      let attempts = 0;
      const dispatcher = { dispatch() { attempts++; throw new Error("Unexpected dispatcher"); } };
      const withRequestDispatcher = await fetch(new Request(url, { ...options, dispatcher }));
      assert.equal(withRequestDispatcher.status, 200);
      assert.ok(withRequestDispatcher.headers.get("mcp-session-id"));
      assert.match(await withRequestDispatcher.text(), /protocolVersion/);
      undici.setGlobalDispatcher(dispatcher);
      const withGlobalDispatcher = await fetch(url, options);
      assert.equal(withGlobalDispatcher.status, 200);
      const mcpSession = withGlobalDispatcher.headers.get("mcp-session-id");
      assert.ok(mcpSession);
      assert.match(await withGlobalDispatcher.text(), /protocolVersion/);
      const notified = await fetch(url, {
        ...options,
        headers: { ...options.headers, "mcp-session-id": mcpSession },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      assert.equal(notified.status, 202);
      assert.equal(await notified.text(), "");
      const controller = new AbortController();
      const streamed = await fetch(url, {
        ...options, signal: controller.signal,
        headers: { ...options.headers, "mcp-protocol-version": "2026-07-28", "mcp-method": "events/stream", "mcp-name": "fixture.stream" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "events/stream", id: 2, params: {
          name: "fixture.stream",
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } },
            "io.modelcontextprotocol/clientInfo": { name: "probe", version: "1" },
          },
        } }),
      });
      assert.equal(streamed.status, 200);
      assert.ok(streamed.headers.get("content-type")?.includes("text/event-stream"));
      const reader = streamed.body.getReader();
      const first = await reader.read();
      assert.ok(new TextDecoder().decode(first.value).includes("notifications/events/active"));
      controller.abort();
      await assert.rejects(reader.closed);
      assert.equal(attempts, 0);
    `,
    );
    const diagnostic = yield* probe.stderr.pipe(Stream.decodeText(), Stream.mkString);
    expect(yield* probe.exitCode, diagnostic).toBe(0);
    yield* Deferred.await(streamEnded);
    expect(pi.harness.endpoint.requestCount).toBe(0);
  }).pipe(Effect.provide(layer)),
);
