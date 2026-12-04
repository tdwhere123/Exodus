import { requestUrl } from "../../../platform/http/requestUrl.ts";
// Loopback-only hubs expose shell execution or unauthenticated actions.
// Proxy with environment read scope for streams and operate scope for input and tuning.
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
} from "@exodus/contracts/access";
import {
  DeviceNotFoundError,
  type DeviceControlSnapshot,
  type DeviceError,
} from "@exodus/contracts/workspace";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  HttpClient,
  HttpClientRequest,
  HttpMethod,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as Socket from "effect/socket/Socket";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as NodeSocket from "@effect/platform-node/NodeSocket";

import { authenticateMediaRequest, failEnvironmentInternal } from "../auth/authHttp.ts";
import * as SessionStore from "../../../access/session/store/SessionStore.ts";
import * as DeviceService from "../../../workspace/device/service/DeviceService.ts";
import { repeatStillFrame } from "../../../workspace/device/control/mjpegStillFrame.ts";

const ALLOWED_PATHS: ReadonlyArray<RegExp> = [
  /^\/api\/devices$/,
  /^\/vendor\/serve-sim\/api$/,
  /^\/vendor\/serve-sim\/api\/screenshot$/,
  /^\/vendor\/serve-sim\/api\/event-log(\/events)?$/,
  /^\/vendor\/serve-sim\/helper\/[^/]+\/(stream\.mjpeg|stream\.avcc|config|health|ax|foreground)$/,
  /^\/vendor\/serve-sim\/helper\/[^/]+\/panel\/(1|3)\/stream\.avcc$/,
  /^\/vendor\/serve-sim\/helper\/[^/]+\/webrtc\/(offer|close)$/,
  /^\/vendor\/serve-sim\/appstate$/,
  /^\/vendor\/serve-emu\/api$/,
  /^\/vendor\/serve-emu\/api\/(devices|screenshot|stream-mode|stream-settings|accessibility|fold)$/,
  /^\/vendor\/serve-emu\/health$/,
];

// Paths that take methods besides GET; one missing from ALLOWED_PATHS takes no GET.
const MUTABLE_PATHS: ReadonlyArray<RegExp> = [
  /^\/vendor\/serve-sim\/api\/screenshot$/,
  // WebRTC signalling: opening and closing a view of the stream, so read scope.
  /^\/vendor\/serve-sim\/helper\/[^/]+\/webrtc\/(offer|close)$/,
  /^\/vendor\/serve-emu\/webrtc\/(offer|close)$/,
  /^\/vendor\/serve-emu\/api\/(screenshot|stream-mode|stream-settings)$/,
  /^\/vendor\/serve-emu\/api\/fold$/,
];

const ALLOWED_WS_PATHS: ReadonlyArray<RegExp> = [
  /^\/api\/devices\/ws$/,
  /^\/vendor\/serve-sim\/helper\/ws$/,
  /^\/vendor\/serve-emu\/ws$/,
];

const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "upgrade",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-protocol",
  "cookie",
  "authorization",
  "dpop",
  "content-length",
  "accept-encoding",
  // The client's HTTPS hop makes the hub reject our loopback Origin over T3 Connect.
  "x-forwarded-proto",
]);

const isWebSocketUpgrade = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers.upgrade?.toLowerCase() === "websocket";

const forwardHeaders = (request: HttpServerRequest.HttpServerRequest, origin: string) => {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (DROPPED_REQUEST_HEADERS.has(name) || value === undefined) continue;
    headers[name] = value;
  }
  // serve-emu refuses mutations whose Origin differs from the request origin.
  if (request.headers.origin !== undefined) headers.origin = origin;
  return headers;
};

// Effect drops its listeners before closing a socket that is still connecting, and `ws` then
// emits an `error` nobody handles, which exits the server.
export const upstreamWebSocketConstructor = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const make = yield* Socket.WebSocketConstructor;
    return (url, options) => {
      const socket = make(url, options);
      socket.addEventListener("error", () => undefined);
      return socket;
    };
  }),
).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor));

const proxyWebSocket = Effect.fn("DeviceHubProxy.proxyWebSocket")(function* (
  request: HttpServerRequest.HttpServerRequest,
  upstreamUrl: string,
  protocols: ReadonlyArray<string> = [],
  headers: Readonly<Record<string, string>> = {},
  claimControl?: {
    readonly prepare: Effect.Effect<"ready" | "idle" | InputCloseReason>;
    readonly frame: Effect.Effect<"write" | InputCloseReason>;
    readonly admit: () => "write" | InputCloseReason;
    readonly revoked: Effect.Effect<InputCloseReason>;
  },
) {
  const transport = NodeHttpServerRequest.toIncomingMessage(request).socket;
  const client = yield* request.upgrade;
  const upstream = yield* Socket.makeWebSocket(upstreamUrl, {
    openTimeout: "10 seconds",
    ...(protocols.length > 0 ? { protocols: [...protocols] } : {}),
    ...(Object.keys(headers).length > 0 ? { headers: { ...headers } } : {}),
  }).pipe(Effect.provide(upstreamWebSocketConstructor));
  yield* Effect.scoped(
    Effect.gen(function* () {
      const writeToClient = yield* client.writer;
      const writeToUpstream = yield* upstream.writer;
      return yield* Effect.raceFirst(
        pumpFrames(upstream, writeToClient),
        pumpFrames(client, writeToUpstream, claimControl, (reason) =>
          writeToClient.write(new Socket.CloseEvent(1013, reason)),
        ),
      );
    }),
  ).pipe(
    Effect.onInterrupt(() => Effect.sync(() => transport.destroy())),
    Effect.ignoreCause,
  );
  return HttpServerResponse.empty();
});

type InputCloseReason = "pending" | "occupied" | "released" | "not-found";

const controlEntry = (snapshot: DeviceControlSnapshot, hostId: string, deviceId: string) =>
  snapshot.devices.find((device) => device.hostId === hostId && device.deviceId === deviceId);

const admitsInput = (
  snapshot: DeviceControlSnapshot,
  hostId: string,
  deviceId: string,
  viewerId: string,
  epoch?: number,
) => {
  const entry = controlEntry(snapshot, hostId, deviceId);
  return (
    entry !== undefined &&
    entry.controllerId === viewerId &&
    entry.handoff !== "pending" &&
    (epoch === undefined || entry.epoch === epoch)
  );
};

const lossReason = (
  snapshot: DeviceControlSnapshot | undefined,
  hostId: string,
  deviceId: string,
  viewerId: string,
): InputCloseReason => {
  const entry = snapshot && controlEntry(snapshot, hostId, deviceId);
  if (entry?.handoff === "pending" && entry.controllerId === viewerId) return "pending";
  if (entry?.controllerId != null && entry.controllerId !== viewerId) return "occupied";
  return "released";
};

const failureReason = (error: DeviceError): InputCloseReason =>
  error._tag === "DeviceControlInterrupted"
    ? error.reason === "occupied"
      ? "occupied"
      : "released"
    : "not-found";

const pumpFrames =
  /* Frame pumping runs continuously; a span per frame stream adds no diagnostic value. */
  Effect.fnUntraced(function* (
    source: Socket.Socket,
    sink: Socket.Writer,
    claim?: {
      readonly prepare: Effect.Effect<"ready" | "idle" | InputCloseReason>;
      readonly frame: Effect.Effect<"write" | InputCloseReason>;
      readonly admit: () => "write" | InputCloseReason;
      readonly revoked: Effect.Effect<InputCloseReason>;
    },
    closeInput?: (reason: InputCloseReason) => Effect.Effect<void, Socket.SocketError>,
  ) {
    const close = (reason: InputCloseReason) =>
      closeInput === undefined ? Effect.void : closeInput(reason);
    if (claim !== undefined) {
      const opened = yield* claim.prepare;
      if (opened !== "ready" && opened !== "idle") {
        yield* close(opened);
        return;
      }
    }
    const { pull } = yield* source.reader;
    const forward = Effect.gen(function* () {
      while (true) {
        const frame = yield* pull;
        if (claim !== undefined) {
          const decision = yield* claim.frame;
          if (decision !== "write") {
            yield* close(decision);
            return;
          }
          // The frame effect may have yielded. Read the slot again in this turn, then write or refuse.
          const live = claim.admit();
          if (live !== "write") {
            yield* close(live);
            return;
          }
        }
        yield* sink.writeAll(frame);
      }
    });
    if (claim === undefined) {
      yield* forward;
      return;
    }
    yield* Effect.raceFirst(forward, claim.revoked.pipe(Effect.tap(close)));
  });

const proxyHttp = Effect.fn("DeviceHubProxy.proxyHttp")(function* (
  request: HttpServerRequest.HttpServerRequest,
  upstreamUrl: string,
  invalidated: Effect.Effect<void>,
  extraHeaders: Readonly<Record<string, string>> = {},
) {
  const httpClient = HttpClient.withScope(yield* HttpClient.HttpClient);
  const method = request.method;
  if (!HttpMethod.isHttpMethod(method)) {
    return HttpServerResponse.text("Method Not Allowed", { status: 405 });
  }
  const upstreamRequest = HttpClientRequest.make(method)(upstreamUrl).pipe(
    HttpClientRequest.setHeaders({
      ...forwardHeaders(request, new URL(upstreamUrl).origin),
      ...extraHeaders,
    }),
    method === "GET" || method === "HEAD"
      ? (self) => self
      : // A bare stream body is sent as octet-stream; serve-sim refuses WebRTC
        // offers that are not application/json.
        HttpClientRequest.bodyStream(request.stream, {
          contentType: request.headers["content-type"],
        }),
  );
  const response = yield* httpClient.execute(upstreamRequest);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers)) {
    // A cookie from an upstream such as an Expo Simulators session's preview host would land on T3's origin.
    if (
      name === "content-encoding" ||
      name === "transfer-encoding" ||
      name === "connection" ||
      name === "set-cookie"
    ) {
      continue;
    }
    if (value !== undefined) headers[name] = value;
  }
  // Long-lived MJPEG and AVCC responses must not be buffered by compression.
  headers["cache-control"] = "no-store, no-transform";
  const body = headers["content-type"]?.startsWith("multipart/x-mixed-replace")
    ? repeatStillFrame(response.stream)
    : response.stream;
  return HttpServerResponse.stream(body.pipe(Stream.interruptWhen(invalidated)), {
    status: response.status,
    headers,
    ...(headers["content-type"] ? { contentType: headers["content-type"] } : {}),
  });
});

const inputGate = (
  devices: DeviceService.DeviceService["Service"],
  target: { readonly hostId: string; readonly deviceId: string; readonly viewerId: string },
) =>
  Effect.gen(function* () {
    const { hostId, deviceId, viewerId } = target;
    const held = yield* Deferred.make<number>();
    // Set only after this socket's take is confirmed.
    let epoch: number | undefined;
    const takeSnapshot = devices.takeControl({ viewerId, hostId, deviceId }).pipe(
      Effect.catchTags({
        DeviceHostAmbiguousError: (error) =>
          Effect.fail(new DeviceNotFoundError({ hostId, deviceId: error.deviceId })),
        DeviceOnOtherHostError: (error) =>
          Effect.fail(new DeviceNotFoundError({ hostId, deviceId: error.deviceId })),
      }),
      Effect.result,
    );
    const remember = (next: number) => {
      epoch = next;
      return Deferred.succeed(held, next).pipe(Effect.asVoid);
    };
    const admit = (): "write" | InputCloseReason => {
      const current = devices.controlSnapshot();
      if (epoch === undefined || !admitsInput(current, hostId, deviceId, viewerId, epoch)) {
        return lossReason(current, hostId, deviceId, viewerId);
      }
      return "write";
    };
    return {
      admit,
      // Closes an idle socket. Admission at the write is admit(), not this subscription.
      revoked: Deferred.await(held).pipe(
        Effect.flatMap((heldEpoch) =>
          devices.controlChanges().pipe(
            Stream.filter(
              (snapshot) => !admitsInput(snapshot, hostId, deviceId, viewerId, heldEpoch),
            ),
            Stream.take(1),
            Stream.runHead,
            Effect.map((snapshot) =>
              lossReason(Option.getOrUndefined(snapshot), hostId, deviceId, viewerId),
            ),
          ),
        ),
      ),
      prepare: Effect.gen(function* () {
        const current = devices.controlSnapshot();
        const entry = controlEntry(current, hostId, deviceId);
        // A viewer who never entered the input path must not gain control on reconnect.
        if (entry?.controllerId !== viewerId) return "idle" as const;
        if (entry.handoff !== "pending") {
          yield* remember(entry.epoch);
          return "ready" as const;
        }
        const retried = yield* takeSnapshot;
        if (retried._tag === "Failure") return failureReason(retried.failure);
        const next = controlEntry(retried.success, hostId, deviceId);
        if (next === undefined || !admitsInput(retried.success, hostId, deviceId, viewerId)) {
          return "pending" as const;
        }
        yield* remember(next.epoch);
        return "ready" as const;
      }),
      frame: Effect.gen(function* () {
        if (epoch === undefined) {
          const taken = yield* takeSnapshot;
          if (taken._tag === "Failure") return failureReason(taken.failure);
          const entry = controlEntry(taken.success, hostId, deviceId);
          if (entry === undefined || !admitsInput(taken.success, hostId, deviceId, viewerId)) {
            return entry?.handoff === "pending" ? ("pending" as const) : ("released" as const);
          }
          // The gesture that confirmed Take is real input. The write boundary reads the slot again.
          yield* remember(entry.epoch);
        }
        return admit();
      }),
    };
  });

const handler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url)) {
    return HttpServerResponse.text("Bad Request", { status: 400 });
  }
  const hubPath = url.value.pathname.slice(DeviceService.DEVICE_HUB_ROUTE_PREFIX.length) || "/";
  const upgrade = isWebSocketUpgrade(request);
  const matches = (paths: ReadonlyArray<RegExp>) => paths.some((pattern) => pattern.test(hubPath));
  const allowed = upgrade
    ? matches(ALLOWED_WS_PATHS)
    : matches(ALLOWED_PATHS) || matches(MUTABLE_PATHS);
  if (!allowed) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  const readOnly = request.method === "GET" || request.method === "HEAD";
  if (!upgrade && !matches(readOnly ? ALLOWED_PATHS : MUTABLE_PATHS)) {
    return HttpServerResponse.text("Method Not Allowed", { status: 405 });
  }
  const controlsDevice =
    (upgrade && hubPath !== "/api/devices/ws") ||
    (!readOnly && /\/api\/(stream-(mode|settings)|fold)$/.test(hubPath));
  const session = yield* authenticateMediaRequest(
    controlsDevice ? AuthOrchestrationOperateScope : AuthOrchestrationReadScope,
  );
  const sessions = yield* SessionStore.SessionStore;
  const invalidated = sessions.awaitInvalidation(session.sessionId).pipe(
    Effect.catchTags({
      SessionCredentialVerificationError: (error) =>
        failEnvironmentInternal("internal_error", error).pipe(Effect.ignore),
    }),
  );
  const devices = yield* DeviceService.DeviceService;
  const ready = yield* devices.currentReadiness(url.value.searchParams.get("hostId") ?? undefined);
  if (!ready) {
    return HttpServerResponse.text("Device hub is not running", { status: 503 });
  }
  // Consume the auth ticket here; never forward it to the hub.
  const upstreamSearch = new URLSearchParams(url.value.search);
  upstreamSearch.delete("wsTicket");
  upstreamSearch.delete("hostId");
  const search = upstreamSearch.size > 0 ? `?${upstreamSearch.toString()}` : "";
  const screenshotDevice = upstreamSearch.get("device");
  if (
    screenshotDevice &&
    ["/vendor/serve-sim/api/screenshot", "/vendor/serve-emu/api/screenshot"].includes(hubPath)
  ) {
    const { png } = yield* devices.screenshot({ hostId: ready.hostId, deviceId: screenshotDevice });
    return HttpServerResponse.uint8Array(png, {
      contentType: "image/png",
      headers: { "cache-control": "no-store, no-transform" },
    });
  }
  // Hosts with several upstreams (one per cloud session) route and authenticate requests themselves.
  const routed = ready.upstream ? yield* ready.upstream(hubPath, upstreamSearch) : undefined;
  if (routed === null) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  const upstreamUrl = routed?.url ?? `${ready.hub.origin}${hubPath}${search}`;
  const deviceId = upstreamSearch.get("device");
  const hostId = ready.hostId;
  const viewerId = session.sessionId;
  // Opening the picture connects this socket. That is not a gesture, so it does not Take.
  const claimControl =
    upgrade && controlsDevice && deviceId !== null && devices.takeControl !== undefined
      ? yield* inputGate(devices, { hostId, deviceId, viewerId })
      : undefined;
  if (upgrade) {
    return yield* Effect.raceFirst(
      proxyWebSocket(
        request,
        upstreamUrl.replace(/^http/, "ws"),
        routed?.protocols,
        routed?.headers,
        claimControl,
      ),
      invalidated.pipe(Effect.as(HttpServerResponse.empty())),
    );
  }
  return yield* proxyHttp(request, upstreamUrl, invalidated, routed?.headers);
});

export const layer = HttpRouter.add("*", `${DeviceService.DEVICE_HUB_ROUTE_PREFIX}/*`, handler);
