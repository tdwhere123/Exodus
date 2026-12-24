// Protocol negotiation and Host connection for measure-renders.mts. Kept apart from the
// script so a test can exercise it without starting the measurement CLI.
import { appendOrchestrationProtocol } from "@exodus/client-runtime/host/connection";
import { withOrchestrationProtocolHeader } from "@exodus/client-runtime/transport/rpc";
import {
  ExecutionEnvironmentDescriptor,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_HEADER,
} from "@exodus/contracts/host";
import { ExecutionShellSnapshot } from "@exodus/contracts/execution";
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { WsRpcGroup } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

export {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_HEADER,
};

/**
 * Bearer-authenticated HTTP client that sends the shared protocol negotiation headers
 * (protocol version and schema fingerprint) on every request.
 */
export const negotiateHttpClient = (http: HttpClient.HttpClient, token: string) =>
  http.pipe(
    HttpClient.mapRequest((request) =>
      request.pipe(
        HttpClientRequest.setHeaders({ ...withOrchestrationProtocolHeader({}) }),
        HttpClientRequest.bearerToken(token),
      ),
    ),
    HttpClient.filterStatusOk,
  );

/** The Host origin without trailing slashes, so paths never start with "//". */
export const measureServerOrigin = (server: string): string => server.replace(/\/+$/, "");

/**
 * WebSocket URL negotiated through the shared builder (protocol version, schema fingerprint
 * and client capabilities). The one-time WS ticket is kept as a query parameter.
 */
export const measureSocketUrl = (server: string, ticket: string): string => {
  const url = new URL(measureServerOrigin(server).replace(/^http/, "ws") + "/ws");
  url.searchParams.set("wsTicket", ticket);
  return appendOrchestrationProtocol(url.toString());
};

const uuid = Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4());

/** Reads the descriptor and shell, resolves the project, and opens the negotiated WS session. */
export const connectMeasureServer = Effect.fn("measure.connectServer")(function* (options: {
  readonly server: string;
  readonly token: string;
  readonly projectRoot: string;
}) {
  const http = negotiateHttpClient(yield* HttpClient.HttpClient, options.token);
  const server = measureServerOrigin(options.server);
  const descriptor = yield* http
    .get(server + "/.well-known/t3/environment")
    .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(ExecutionEnvironmentDescriptor)));
  const shell = yield* http
    .get(server + "/api/execution/shell")
    .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(ExecutionShellSnapshot)));
  let projectId = shell.projects.find(
    (project) => project.workspaceRoot === options.projectRoot,
  )?.id;
  // A project record outlives its folder, and turns fail without it.
  yield* (yield* FileSystem.FileSystem).makeDirectory(options.projectRoot, { recursive: true });
  if (!projectId) {
    projectId = ProjectId.make(yield* uuid);
    yield* http.execute(
      HttpClientRequest.post(server + "/api/projects/mutate").pipe(
        HttpClientRequest.bodyJsonUnsafe({
          type: "project.create",
          commandId: yield* uuid,
          projectId,
          title: "Render measurement",
          workspaceRoot: options.projectRoot,
        }),
      ),
    );
  }
  const ticket = yield* http
    .execute(HttpClientRequest.post(server + "/api/auth/websocket-ticket"))
    .pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ ticket: Schema.String }))),
    );
  // Built into the caller's scope: Effect.provide would close the socket once make returns.
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(Socket.layerWebSocket(measureSocketUrl(server, ticket.ticket))),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
  return { client, environmentId: EnvironmentId.make(descriptor.environmentId), projectId };
});
