import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createRequire } from "node:module";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_HEADER,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
} from "@exodus/contracts/host";
import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { connectMeasureServer, measureSocketUrl } from "./measure-renders-negotiation.mts";

const require = createRequire(import.meta.url);
const { WebSocketServer } = require(
  require.resolve("ws", { paths: [require.resolve("@effect/platform-node/NodeWS")] }),
) as { WebSocketServer: new (options: { server: NodeHttp.Server }) => FakeSocketServer };

interface FakeSocket {
  on(event: "message", listener: (data: { toString(): string }) => void): void;
  send(data: string): void;
}
interface FakeSocketServer {
  on(
    event: "connection",
    listener: (socket: FakeSocket, request: NodeHttp.IncomingMessage) => void,
  ): void;
  close(): void;
}

const TOKEN = "measure-token";
const TICKET = "ticket with+chars/=";

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly negotiated: boolean;
  readonly authorized: boolean;
}

/**
 * A loopback Host that enforces the #97 negotiation the way the real server does: HTTP
 * execution routes need the protocol and schema fingerprint headers, and the WebSocket
 * handshake fails closed without the matching schemaFingerprint query parameter.
 */
async function startFakeHost(projectRoot: string) {
  const http: Array<Recorded> = [];
  const sockets: Array<{ url: URL; accepted: boolean }> = [];
  const rpcs: Array<{ tag: string; payload: unknown }> = [];
  const server = NodeHttp.createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0]!;
    const negotiated =
      request.headers[ORCHESTRATION_PROTOCOL_HEADER] === String(ORCHESTRATION_PROTOCOL_VERSION) &&
      request.headers[SCHEMA_FINGERPRINT_HEADER] === ORCHESTRATION_SCHEMA_FINGERPRINT;
    const authorized = request.headers.authorization === "Bearer " + TOKEN;
    http.push({ method: request.method ?? "", path, negotiated, authorized });
    response.setHeader("content-type", "application/json");
    if (!authorized) {
      response.statusCode = 401;
      return response.end("{}");
    }
    if (path !== "/.well-known/t3/environment" && !negotiated) {
      response.statusCode = 400;
      return response.end(JSON.stringify({ error: "missing schema fingerprint" }));
    }
    if (path === "/.well-known/t3/environment")
      return response.end(
        JSON.stringify({
          environmentId: "env-measure",
          label: "Measure",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "1.0.0",
          orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
          schemaFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
          capabilities: {},
        }),
      );
    if (path === "/api/execution/shell")
      return response.end(
        JSON.stringify({
          schemaVersion: 1,
          snapshotSequence: 0,
          threads: [],
          projects: [
            {
              id: "project-measure",
              title: "Render measurement",
              workspaceRoot: projectRoot,
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      );
    if (path === "/api/auth/websocket-ticket")
      return response.end(JSON.stringify({ ticket: TICKET }));
    response.statusCode = 404;
    response.end("{}");
  });
  const wss = new WebSocketServer({ server });
  wss.on("connection", (socket, request) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const accepted =
      url.searchParams.get(SCHEMA_FINGERPRINT_QUERY_PARAM) === ORCHESTRATION_SCHEMA_FINGERPRINT &&
      url.searchParams.get("orchestrationProtocol") === String(ORCHESTRATION_PROTOCOL_VERSION) &&
      url.searchParams.get("wsTicket") === TICKET;
    sockets.push({ url, accepted });
    if (!accepted) return;
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as {
        _tag: string;
        id: number;
        tag: string;
        payload: unknown;
      };
      if (message._tag !== "Request") return;
      rpcs.push({ tag: message.tag, payload: message.payload });
      socket.send(
        JSON.stringify({
          _tag: "Exit",
          requestId: message.id,
          exit: { _tag: "Success", value: { threadId: "thread-measure", resumed: false } },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    origin: "http://127.0.0.1:" + port,
    http,
    sockets,
    rpcs,
    close: () =>
      new Promise<void>((resolve) => {
        wss.close();
        server.close(() => resolve());
      }),
  };
}

const platform = Layer.mergeAll(
  NodeServices.layer,
  NodeHttpClient.layerUndici,
  NodeWS.layerWebSocketConstructor,
  NodeCrypto.layer,
);

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe("measure-renders Host negotiation", () => {
  it("negotiates descriptor, shell, WS ticket and the first RPC with the schema fingerprint", async () => {
    const projectRoot = NodePath.join(NodeOS.tmpdir(), "measure-renders-smoke-" + process.pid);
    const host = await startFakeHost(projectRoot);
    cleanups.push(host.close);

    const launched = await Effect.runPromise(
      Effect.gen(function* () {
        const { client, environmentId, projectId } = yield* connectMeasureServer({
          server: host.origin,
          token: TOKEN,
          projectRoot,
        });
        expect(environmentId).toBe("env-measure");
        expect(projectId).toBe(ProjectId.make("project-measure"));
        return yield* client["execution.launchThread"]({
          commandId: CommandId.make("command-measure"),
          threadId: ThreadId.make("thread-measure"),
          projectId,
          title: "Render measurement 1",
          modelSelection: { instanceId: ProviderInstanceId.make("evalbot"), model: "fake" },
          runtimeMode: "approval-required",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: { text: "hello", attachments: [] },
        });
      }).pipe(Effect.scoped, Effect.provide(platform)),
    );

    expect(launched.threadId).toBe("thread-measure");
    expect(host.http.map((entry) => entry.method + " " + entry.path)).toEqual([
      "GET /.well-known/t3/environment",
      "GET /api/execution/shell",
      "POST /api/auth/websocket-ticket",
    ]);
    expect(host.http.every((entry) => entry.negotiated && entry.authorized)).toBe(true);
    expect(host.sockets).toHaveLength(1);
    expect(host.sockets[0]!.accepted).toBe(true);
    expect(host.sockets[0]!.url.searchParams.get("wsTicket")).toBe(TICKET);
    expect(host.rpcs.map((rpc) => rpc.tag)).toEqual(["execution.launchThread"]);
  });

  it.each(["/", "///"])(
    "strips trailing slashes (%s) from --server for HTTP and WS",
    async (slashes) => {
      const projectRoot = NodePath.join(NodeOS.tmpdir(), "measure-renders-smoke-" + process.pid);
      const host = await startFakeHost(projectRoot);
      cleanups.push(host.close);

      const launched = await Effect.runPromise(
        Effect.gen(function* () {
          const { client, projectId } = yield* connectMeasureServer({
            server: host.origin + slashes,
            token: TOKEN,
            projectRoot,
          });
          return yield* client["execution.launchThread"]({
            commandId: CommandId.make("command-measure"),
            threadId: ThreadId.make("thread-measure"),
            projectId,
            title: "Render measurement 1",
            modelSelection: { instanceId: ProviderInstanceId.make("evalbot"), model: "fake" },
            runtimeMode: "approval-required",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: { text: "hello", attachments: [] },
          });
        }).pipe(Effect.scoped, Effect.provide(platform)),
      );

      expect(launched.threadId).toBe("thread-measure");
      expect(host.http.map((entry) => entry.path)).toEqual([
        "/.well-known/t3/environment",
        "/api/execution/shell",
        "/api/auth/websocket-ticket",
      ]);
      expect(host.http.some((entry) => entry.path.startsWith("//"))).toBe(false);
      expect(host.sockets).toHaveLength(1);
      expect(host.sockets[0]!.accepted).toBe(true);
    },
  );

  it("keeps the WS ticket and adds the shared negotiation parameters", () => {
    const url = new URL(measureSocketUrl("https://host.example", "a b&c"));
    expect(url.protocol).toBe("wss:");
    expect(url.pathname).toBe("/ws");
    expect(url.searchParams.get("wsTicket")).toBe("a b&c");
    expect(url.searchParams.get(SCHEMA_FINGERPRINT_QUERY_PARAM)).toBe(
      ORCHESTRATION_SCHEMA_FINGERPRINT,
    );
    expect(url.searchParams.get("orchestrationProtocol")).toBe(
      String(ORCHESTRATION_PROTOCOL_VERSION),
    );
  });
});
