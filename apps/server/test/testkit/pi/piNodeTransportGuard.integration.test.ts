// @effect-diagnostics nodeBuiltinImport:off - the fixture measures actual loopback socket traffic.
import { expect, it } from "@effect/vitest";
import {
  EXECUTION_CONTEXT_ACK_PATH,
  EXECUTION_CONTEXT_PATH,
} from "@exodus/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { McpServer } from "effect/ai";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";

import { revokeProject } from "../../access/session/Authorization.testkit.ts";
import {
  persistContextEvidence,
  readContextEvidence,
} from "../../../src/execution/context/contextEvidence.ts";
import { rejectedTurnEvidence } from "../../../src/execution/context/turnContext.ts";
import { fixture, guardedCommand, launch, layer } from "./piGuardedSession.testkit.ts";
import { piTestExecutable, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const startEndpoint = Effect.fn("NodeTransportFixture.startEndpoint")(function* (
  secure: boolean,
  status = 204,
) {
  let requests = 0;
  let bytes = 0;
  const reply: NodeHttp.RequestListener = (incoming, response) => {
    requests++;
    incoming.resume();
    incoming.once("end", () => response.writeHead(status).end());
  };
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const listener = secure
        ? NodeHttps.createServer(
            {
              cert: NodeFS.readFileSync(
                new URL("../../host/connection/peer/fixtures/localhost-cert.pem", import.meta.url),
              ),
              key: NodeFS.readFileSync(
                new URL("../../host/connection/peer/fixtures/localhost-key.pem", import.meta.url),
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

function probeContext(endpoint: string) {
  return `
      const guard = globalThis.__exodusTransportGuard;
      guard.enableBridge(guard.bridgeToken());
      const mcp = ${JSON.stringify(endpoint)};
      const contextRequest = (path, body) => fetch(new URL(path, mcp), {
        method: "POST",
        headers: { authorization: "Bearer " + guard.bridgeToken(), "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      async function acknowledge() {
        const { deliveryId } = await (await contextRequest(${JSON.stringify(EXECUTION_CONTEXT_PATH)})).json();
        const ack = await contextRequest(${JSON.stringify(EXECUTION_CONTEXT_ACK_PATH)}, { deliveryId });
        if (ack.status !== 204) throw new Error("Expected acknowledged transport fixture context");
      }
  `;
}

const prepareEvidence = Effect.fn("NodeTransportFixture.prepareEvidence")(function* (
  { runId, snapshot }: Effect.Success<ReturnType<typeof launch>>,
  assemblyId: string,
) {
  yield* persistContextEvidence(runId, snapshot.snapshotId, {
    ...rejectedTurnEvidence(snapshot.personaVersionRefs),
    status: "prepared",
    assemblyId,
  });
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
      const permitIds: Array<readonly string[] | undefined> = [];
      const pi = yield* fixture([], {
        beforePermitDecision: (ids) => Effect.sync(() => void permitIds.push(ids)),
      });
      const { config } = yield* launch(pi);
      yield* config.execution!.armContext!("Transport fixture", "transport-assembly");
      const release = yield* Deferred.make<Uint8Array>();
      const probe = yield* spawnProbe(
        guardedCommand(pi.harness),
        `
      import { get, request } from "node:${transport}";
      import { once } from "node:events";
      ${probeContext(config.endpoint)}
      await acknowledge();
      const options = ${JSON.stringify(secure ? { rejectUnauthorized: false } : {})};
      const url = ${JSON.stringify(endpoint.url)};
      function discard(response) {
        if (response.statusCode !== 204) throw new Error("Expected success");
        response.resume();
        return once(response, "end");
      }
      await discard((await once(get(url, options), "response"))[0]);
      const prepared = { model: { api: "pi-messages", baseUrl: url } };
      await guard.withModelAssemblies(prepared, { messages: [] }, async () => {
        const post = request(url + "/messages", { ...options, method: "POST" });
        post.flushHeaders();
        post.write("body");
        post.end();
        await discard((await once(post, "response"))[0]);
      });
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
      expect(permitIds).toEqual([undefined, [], undefined]);
      expect(endpoint.traffic()).toEqual({ requests: 2, bytes: expect.any(Number) });
      expect(endpoint.traffic().bytes).toBeGreaterThan(0);
      expect(deniedEndpoint.traffic()).toEqual({ requests: 0, bytes: 0 });
    }).pipe(Effect.provide(layer)),
);

it.live("finishes with unknown evidence when credential fetch fails before the model send", () =>
  Effect.gen(function* () {
    const credentials = yield* startEndpoint(false, 503);
    const pi = yield* fixture([]);
    const session = yield* launch(pi);
    const execution = session.config.execution!;
    const id = uuidV4Unsafe();
    yield* prepareEvidence(session, id);
    const delivery = (yield* execution.armContext!("Credential fixture", id))!;
    const probe = yield* spawnProbe(
      guardedCommand(pi.harness),
      `
      import assert from "node:assert/strict";
      ${probeContext(session.config.endpoint)}
      const refresh = () => fetch(${JSON.stringify(credentials.url)}, { method: "POST" });
      await assert.rejects(refresh(), /Exodus denied this Pi execution send/);
      await acknowledge();
      const response = await refresh();
      assert.equal(response.status, 503);
      await response.text();
    `,
    );
    const diagnostic = yield* probe.stderr.pipe(Stream.decodeText(), Stream.mkString);
    expect(yield* probe.exitCode, diagnostic).toBe(0);
    expect(pi.http.permits).toEqual([403, 204]);
    expect(credentials.traffic().requests).toBe(1);
    expect(pi.harness.endpoint.requestCount).toBe(0);
    yield* execution.finishContext!(delivery);
    expect(yield* readContextEvidence(session.runId)).toMatchObject([
      { assemblyId: id, status: "unknown" },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.live("keeps pending IDs through credential fetches and retires them on the model send", () =>
  Effect.gen(function* () {
    const model = yield* startEndpoint(false);
    const credentials = yield* startEndpoint(false, 401);
    const permitIds: Array<readonly string[] | undefined> = [];
    const pi = yield* fixture([], {
      beforePermitDecision: (ids) => Effect.sync(() => void permitIds.push(ids)),
    });
    const session = yield* launch(pi);
    const execution = session.config.execution!;
    const turnId = uuidV4Unsafe();
    yield* prepareEvidence(session, turnId);
    const delivery = (yield* execution.armContext!("Batch fixture", turnId))!;
    const steerIds = Array.from({ length: 500 }, () => uuidV4Unsafe());
    yield* Effect.forEach(
      steerIds,
      (id) =>
        prepareEvidence(session, id).pipe(
          Effect.andThen(execution.registerSteerContext!(delivery, id)),
        ),
      { discard: true },
    );
    const probe = yield* spawnProbe(
      guardedCommand(pi.harness),
      `
      import assert from "node:assert/strict";
      ${probeContext(session.config.endpoint)}
      const messages = ${JSON.stringify(steerIds)}.map((id) =>
        guard.withPromptContext(undefined, id, () => guard.tagPromptMessage({ role: "user" })));
      const continuation = guard.cloneContextMessages(messages);
      const modelUrl = ${JSON.stringify(model.url)};
      const prepared = { model: { api: "pi-messages", baseUrl: modelUrl } };
      const post = (url, transcript = messages) =>
        guard.withModelAssemblies(prepared, { messages: transcript }, () => fetch(url, { method: "POST" }));
      const inference = modelUrl + "/messages";
      const exchange = modelUrl + "/v1/oauth/token";
      await assert.rejects(post(exchange), /Exodus denied this Pi execution send/);
      await assert.rejects(post(inference), /Exodus denied this Pi execution send/);
      await acknowledge();
      assert.equal((await post(exchange)).status, 204);
      assert.equal((await post(${JSON.stringify(credentials.url + "/messages")})).status, 401);
      assert.equal((await post(inference)).status, 204);
      assert.equal((await post(inference, continuation)).status, 204);
    `,
    );
    const diagnostic = yield* probe.stderr.pipe(Stream.decodeText(), Stream.mkString);
    expect(yield* probe.exitCode, diagnostic).toBe(0);
    expect(model.traffic().requests).toBe(3);
    expect(credentials.traffic().requests).toBe(1);
    expect(pi.http.permits).toEqual([403, 403, 204, 204, 204, 204]);
    expect(permitIds).toEqual([undefined, steerIds, undefined, undefined, steerIds, []]);
    expect((yield* readContextEvidence(session.runId)).map(({ status }) => status)).toEqual(
      Array.from({ length: 501 }, () => "submitted"),
    );
  }).pipe(Effect.provide(layer)),
);

it.live("matches Google Generative AI inference routes strictly by the prepared model ID", () =>
  Effect.gen(function* () {
    const model = yield* startEndpoint(false);
    const permitIds: Array<readonly string[] | undefined> = [];
    const pi = yield* fixture([], {
      beforePermitDecision: (ids) => Effect.sync(() => void permitIds.push(ids)),
    });
    const session = yield* launch(pi);
    const execution = session.config.execution!;
    const [turnId, steerId, tunedSteerId, vertexSteerId, querySteerId] = Array.from(
      { length: 5 },
      () => uuidV4Unsafe(),
    );
    yield* prepareEvidence(session, turnId!);
    const delivery = (yield* execution.armContext!("Google route fixture", turnId!))!;
    yield* Effect.forEach(
      [steerId!, tunedSteerId!, vertexSteerId!, querySteerId!],
      (id) =>
        prepareEvidence(session, id).pipe(
          Effect.andThen(execution.registerSteerContext!(delivery, id)),
        ),
      { discard: true },
    );
    const probe = yield* spawnProbe(
      guardedCommand(pi.harness),
      `
      import assert from "node:assert/strict";
      ${probeContext(session.config.endpoint)}
      await acknowledge();
      const baseUrl = ${JSON.stringify(model.url + "/v1beta")};
      const queryBase = ${JSON.stringify(model.url + "/v1?tenant=a")};
      const altQueryBase = ${JSON.stringify(model.url + "/v1?alt=json")};
      const hashBase = ${JSON.stringify(model.url + "/v1#frag")};
      const tag = (id) => [guard.withPromptContext(undefined, id, () => guard.tagPromptMessage({ role: "user" }))];
      const post = (id, url, messages, base = baseUrl) =>
        guard.withModelAssemblies(
          { model: { api: "google-generative-ai", id, baseUrl: base } },
          { messages },
          () => fetch(url, { method: "POST" }),
        );
      const messages = tag(${JSON.stringify(steerId)});
      const continuation = guard.cloneContextMessages(messages);
      assert.equal((await post("model-a", baseUrl + "/models/model-b:streamGenerateContent?alt=sse", messages)).status, 204);
      assert.equal((await post("models/model-a", baseUrl + "/models/model-b:streamGenerateContent?alt=sse", messages)).status, 204);
      assert.equal((await post("model-a", baseUrl + "/models/model-a:streamGenerateContent?alt=sse", messages)).status, 204);
      assert.equal((await post("models/model-a", baseUrl + "/models/model-a:streamGenerateContent?alt=sse", continuation)).status, 204);
      const tunedMessages = tag(${JSON.stringify(tunedSteerId)});
      assert.equal((await post("tunedModels/custom-a", baseUrl + "/tunedModels/custom-b:streamGenerateContent?alt=sse", tunedMessages)).status, 204);
      assert.equal((await post("tunedModels/custom-a", baseUrl + "/tunedModels/custom-a:streamGenerateContent?alt=sse", tunedMessages)).status, 204);
      const queryMessages = tag(${JSON.stringify(querySteerId)});
      const withSse = (raw) => {
        const parsed = new URL(raw);
        if (parsed.searchParams.get("alt") !== "sse") parsed.searchParams.set("alt", "sse");
        return parsed.toString();
      };
      assert.equal((await post("model-a", queryBase, queryMessages, queryBase)).status, 204);
      assert.equal((await post("model-a", withSse(queryBase + "/models/model-b:streamGenerateContent?alt=sse"), queryMessages, queryBase)).status, 204);
      assert.equal((await post("model-a", withSse(altQueryBase + "/models/model-a:streamGenerateContent?alt=sse"), queryMessages, altQueryBase)).status, 204);
      assert.equal((await post("model-a", hashBase + "/models/model-a:streamGenerateContent?alt=sse", queryMessages, hashBase)).status, 204);
      assert.equal((await post("model-a", withSse(queryBase + "/models/model-a:streamGenerateContent?alt=sse"), queryMessages, queryBase)).status, 204);
      process.env.GOOGLE_GENAI_USE_VERTEXAI = "true";
      const vertexMessages = tag(${JSON.stringify(vertexSteerId)});
      assert.equal((await post("model-a", baseUrl + "/models/model-a:streamGenerateContent?alt=sse", vertexMessages)).status, 204);
      assert.equal((await post("model-a", baseUrl + "/publishers/google/models/model-a:streamGenerateContent?alt=sse", vertexMessages)).status, 204);
    `,
    );
    const diagnostic = yield* probe.stderr.pipe(Stream.decodeText(), Stream.mkString);
    expect(yield* probe.exitCode, diagnostic).toBe(0);
    expect(model.traffic().requests).toBe(13);
    expect(pi.http.permits).toEqual(Array.from({ length: 13 }, () => 204));
    expect(permitIds).toEqual([
      undefined,
      undefined,
      [steerId],
      [],
      undefined,
      [tunedSteerId],
      undefined,
      undefined,
      undefined,
      undefined,
      [querySteerId],
      undefined,
      [vertexSteerId],
    ]);
    expect(yield* readContextEvidence(session.runId)).toMatchObject(
      [turnId, steerId, tunedSteerId, vertexSteerId, querySteerId].map((assemblyId) => ({
        assemblyId,
        status: "submitted",
      })),
    );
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
