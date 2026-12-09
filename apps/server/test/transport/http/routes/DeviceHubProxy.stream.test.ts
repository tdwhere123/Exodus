import { expect, it } from "@effect/vitest";
import * as NodeWS from "@effect/platform-node/NodeWS";
import * as NodeNet from "node:net";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";
import * as Socket from "effect/socket/Socket";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { AuthSessionId, ThreadId } from "@exodus/contracts/protocol/identity";
import { DeviceId, DeviceOperationError, LOCAL_DEVICE_HOST_ID } from "@exodus/contracts/workspace";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as EnvironmentAuth from "../../../../src/access/session/EnvironmentAuth.ts";
import * as SessionStore from "../../../../src/access/session/store/SessionStore.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as DeviceHost from "../../../../src/workspace/device/hosts/DeviceHost.ts";
import * as DeviceService from "../../../../src/workspace/device/service/DeviceService.ts";
import * as DeviceHubProxy from "../../../../src/transport/http/routes/DeviceHubProxy.ts";

it.effect("preserves binary input and admission frames through the real socket proxy", () =>
  Effect.gen(function* () {
    const hub = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeWS.WebSocketServer({ port: 0 })),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              for (const client of server.clients) client.terminate();
              server.close(() => resolve());
            }),
        ),
    );
    if (!hub.address())
      yield* Effect.promise(() => new Promise<void>((resolve) => hub.once("listening", resolve)));
    const address = hub.address();
    if (typeof address !== "object" || !address) throw new Error("Missing hub port");
    const upstreamClosed = Promise.withResolvers<void>();
    hub.on("connection", (socket) => {
      socket.once("close", upstreamClosed.resolve);
      socket.send(Uint8Array.of(0x83));
      socket.on("message", (data, binary) => socket.send(data, { binary }));
    });
    const invalidated = yield* Deferred.make<void>();
    const services = yield* Layer.build(
      HttpRouter.serve(DeviceHubProxy.layer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(
          Layer.mock(SessionStore.SessionStore, {
            cookieName: "test",
            legacyCookieName: undefined,
            awaitInvalidation: () => Deferred.await(invalidated),
          }),
        ),
        Layer.provide(
          Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
            authenticateWebSocketUpgrade: () =>
              Effect.succeed({
                sessionId: AuthSessionId.make("test"),
                subject: "test",
                method: "bearer-access-token",
                scopes: [AuthOrchestrationOperateScope],
              }),
          } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
        ),
        Layer.provide(
          Layer.succeed(DeviceService.DeviceService, {
            currentReadiness: () =>
              Effect.succeed({
                hostId: LOCAL_DEVICE_HOST_ID,
                hub: { origin: `http://127.0.0.1:${address.port}` },
              }),
          } as DeviceService.DeviceService["Service"]),
        ),
      ),
    );
    const origin = HttpServer.formatAddress(
      Context.get(services, HttpServer.HttpServer).address,
    ).replace(/^http/, "ws");
    const client = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new WebSocket(
            `${origin}/api/device-hub/vendor/serve-sim/helper/ws?device=test&wsTicket=test`,
          ),
      ),
      (socket) => Effect.sync(() => socket.close()),
    );
    client.binaryType = "arraybuffer";
    const frames: number[][] = [];
    const received = Promise.withResolvers<void>();
    client.addEventListener("error", () => received.reject(new Error("Proxy failed")));
    client.addEventListener("message", ({ data }) => {
      frames.push(Array.from(new Uint8Array(data as ArrayBuffer)));
      if (frames.length === 1) {
        client.send(Uint8Array.of(0x03, 1));
        client.send(Uint8Array.of(0x03, 2));
      } else if (frames.length === 3) received.resolve();
    });
    yield* Effect.promise(() => received.promise);
    expect(frames).toEqual([[0x83], [0x03, 1], [0x03, 2]]);

    const closed = new Promise<void>((resolve) =>
      client.addEventListener("close", () => resolve(), { once: true }),
    );
    yield* Deferred.succeed(invalidated, undefined);
    yield* Effect.promise(() => Promise.all([closed, upstreamClosed.promise]));
  }),
);

const inputProxy = Effect.fn("inputProxy")(function* () {
  const hub = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeWS.WebSocketServer({ port: 0 })),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            for (const client of server.clients) client.terminate();
            server.close(() => resolve());
          }),
      ),
  );
  if (!hub.address())
    yield* Effect.promise(() => new Promise<void>((resolve) => hub.once("listening", resolve)));
  const address = hub.address();
  if (typeof address !== "object" || !address) throw new Error("Missing hub port");
  const fromClient: number[][] = [];
  let failRelease = false;
  const phone = {
    id: "Phone",
    name: "Phone",
    platform: "ios" as const,
    version: "test",
    booted: true,
    physical: false,
  };
  const ready: DeviceHost.DeviceHostReady = {
    nodePath: process.execPath,
    hub: { origin: `http://127.0.0.1:${address.port}` },
    devices: {
      list: Effect.succeed({ devices: [phone], detail: undefined }),
      boot: (device) => Effect.succeed(device.id),
      attach: () => Effect.void,
      shutdown: () => Effect.void,
      screenshot: () => Effect.succeed(new Uint8Array()),
    },
    run: () => Effect.succeed({ code: 0, stdout: " V....D libx264", stderr: "" }),
    helpers: { serveSimAxSettings: null, serveSimCli: null },
  };
  const host: DeviceHost.DeviceHost["Service"] = {
    id: LOCAL_DEVICE_HOST_ID,
    label: "This machine",
    summary: Effect.succeed({
      id: LOCAL_DEVICE_HOST_ID,
      kind: "local",
      label: "This machine",
      platforms: [
        { platform: "ios", available: true },
        { platform: "android", available: true },
      ],
      hubInstalled: true,
      agentDeviceInstalled: true,
    }),
    platformAvailability: (platform) => Effect.succeed({ platform, available: true }),
    ensureReady: () => Effect.succeed(ready),
    ensureAgentReady: () =>
      Effect.succeed({
        ...ready,
        agentDevice: { baseUrl: "http://agent.test", token: "test", entryPath: "/agent" },
      }),
    current: Effect.succeed(ready),
    stopAgent: Effect.void,
    stop: Effect.void,
  };
  const service = yield* DeviceService.makeWithHosts(
    new Map([[host.id, host]]),
    undefined,
    () => Effect.succeed("/host.json"),
    undefined,
    {
      bind: ({ session }) => Effect.succeed(session),
      prune: () => Effect.void,
      release: () =>
        failRelease
          ? Effect.fail(
              new DeviceOperationError({
                operation: "agent-device.close",
                reason: "command_failed",
                cause: "close failed",
              }),
            )
          : Effect.void,
    },
  ).pipe(
    Effect.provide(
      Layer.merge(
        NodeCrypto.layer,
        ServerSettings.layerTest({ enableDeviceSupport: true, enableAgentDeviceAccess: true }),
      ),
    ),
  );
  yield* service.configure({ enabled: true, agentAccessEnabled: true });
  const threadId = ThreadId.make("handoff-input");
  const session = yield* service.open({
    threadId,
    deviceId: DeviceId.make("Phone"),
    platform: "ios",
  });
  expect(
    Option.isSome(
      yield* service.agentLauncher({
        threadId,
        hostId: session.hostId,
        deviceId: session.deviceId,
        targetArgs: [],
      }),
    ),
  ).toBe(true);
  const invalidated = yield* Deferred.make<void>();
  const services = yield* Layer.build(
    HttpRouter.serve(DeviceHubProxy.layer, { disableListenLog: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provide(
        Layer.mock(SessionStore.SessionStore, {
          cookieName: "test",
          legacyCookieName: undefined,
          awaitInvalidation: () => Deferred.await(invalidated),
        }),
      ),
      Layer.provide(
        Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
          authenticateWebSocketUpgrade: () =>
            Effect.succeed({
              sessionId: AuthSessionId.make("test"),
              subject: "test",
              method: "bearer-access-token",
              scopes: [AuthOrchestrationOperateScope],
            }),
        } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
      ),
      Layer.provide(Layer.succeed(DeviceService.DeviceService, service)),
    ),
  );
  const origin = HttpServer.formatAddress(
    Context.get(services, HttpServer.HttpServer).address,
  ).replace(/^http/, "ws");
  const connect = Effect.fn("inputProxy.connect")(function* () {
    const client = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new WebSocket(
            `${origin}/api/device-hub/vendor/serve-sim/helper/ws?device=Phone&wsTicket=test`,
          ),
      ),
      (socket) => Effect.sync(() => socket.close()),
    );
    client.binaryType = "arraybuffer";
    const admitted = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<{ code: number; reason: string }>();
    client.addEventListener("error", () => admitted.reject(new Error("Proxy failed")));
    client.addEventListener("message", () => admitted.resolve());
    client.addEventListener("close", (event) => {
      closed.resolve({ code: event.code, reason: event.reason });
    });
    yield* Effect.promise(() => admitted.promise);
    return { client, closed };
  });
  const waiters = new Set<(frame: number[]) => void>();
  hub.on("connection", (socket) => {
    socket.send(Uint8Array.of(0x83));
    socket.on("message", (data) => {
      const frame = Array.from(data as Buffer);
      fromClient.push(frame);
      for (const waiter of waiters) waiter(frame);
    });
  });
  const untilDelivered = (marker: number) =>
    Effect.promise(() => {
      const matches = (frame: number[]) => frame[0] === 0x03 && frame[1] === marker;
      if (fromClient.some(matches)) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const waiter = (frame: number[]) => {
          if (!matches(frame)) return;
          waiters.delete(waiter);
          resolve();
        };
        waiters.add(waiter);
      });
    });
  return {
    service,
    fromClient,
    connect,
    untilDelivered,
    setFailRelease: (fail: boolean) => {
      failRelease = fail;
    },
  };
});

const phoneControl = (service: DeviceService.DeviceService["Service"]) =>
  Effect.map(Stream.runHead(service.controlChanges()), (snapshot) =>
    Option.getOrUndefined(snapshot)?.devices.find((device) => device.deviceId === "Phone"),
  );

it.live("delivers a single click after confirmation and does not take while only watching", () =>
  Effect.gen(function* () {
    const proxy = yield* inputProxy();
    const { client } = yield* proxy.connect();
    // connect() has received the upstream frame; observe before any control input.
    expect((yield* phoneControl(proxy.service))?.controllerId).toBeUndefined();
    client.send(Uint8Array.of(0x03, 1));
    yield* proxy.untilDelivered(1);
    expect(proxy.fromClient).toEqual([[0x03, 1]]);
    expect((yield* phoneControl(proxy.service))?.controllerId).toBe("test");
  }),
);

it.live("delivers every frame of a press-move-release gesture", () =>
  Effect.gen(function* () {
    const proxy = yield* inputProxy();
    const { client } = yield* proxy.connect();
    client.send(Uint8Array.of(0x03, 1));
    client.send(Uint8Array.of(0x03, 2));
    client.send(Uint8Array.of(0x03, 3));
    yield* proxy.untilDelivered(3);
    expect(proxy.fromClient).toEqual([
      [0x03, 1],
      [0x03, 2],
      [0x03, 3],
    ]);
  }),
);

it.live("discards input sent while a launcher close is pending", () =>
  Effect.gen(function* () {
    const proxy = yield* inputProxy();
    proxy.setFailRelease(true);
    const { client, closed } = yield* proxy.connect();
    client.send(Uint8Array.of(0x03, 1));
    const close = yield* Effect.promise(() => closed.promise);
    expect(close).toEqual({ code: 1013, reason: "pending" });
    expect(proxy.fromClient).toEqual([]);
    proxy.setFailRelease(false);
    const cleared = yield* Deferred.make<void>();
    yield* Effect.forkChild(
      proxy.service.controlChanges().pipe(
        Stream.filter((snapshot) => {
          const entry = snapshot.devices.find((device) => device.deviceId === "Phone");
          return entry?.controllerId === "test" && entry.handoff === undefined;
        }),
        Stream.take(1),
        Stream.runDrain,
        Effect.andThen(Deferred.succeed(cleared, undefined)),
      ),
    );
    yield* proxy.connect();
    yield* Deferred.await(cleared);
    expect(proxy.fromClient).toEqual([]);
  }),
);

it.live("clears a pending launcher handoff when the input socket reconnects", () =>
  Effect.gen(function* () {
    const proxy = yield* inputProxy();
    proxy.setFailRelease(true);
    const first = yield* proxy.connect();
    first.client.send(Uint8Array.of(0x03, 1));
    const close = yield* Effect.promise(() => first.closed.promise);
    expect(close).toEqual({ code: 1013, reason: "pending" });
    expect(proxy.fromClient).toEqual([]);
    proxy.setFailRelease(false);
    const cleared = yield* Deferred.make<void>();
    yield* Effect.forkChild(
      proxy.service.controlChanges().pipe(
        Stream.filter((snapshot) => {
          const entry = snapshot.devices.find((device) => device.deviceId === "Phone");
          return entry?.controllerId === "test" && entry.handoff === undefined;
        }),
        Stream.take(1),
        Stream.runDrain,
        Effect.andThen(Deferred.succeed(cleared, undefined)),
      ),
    );
    yield* proxy.connect();
    yield* Deferred.await(cleared);
    expect(proxy.fromClient).toEqual([]);
    expect((yield* phoneControl(proxy.service))?.handoff).toBeUndefined();
  }),
);

it.live("does not deliver input after Release has committed", () =>
  Effect.gen(function* () {
    const proxy = yield* inputProxy();
    const held = yield* proxy.connect();
    held.client.send(Uint8Array.of(0x03, 1));
    yield* proxy.untilDelivered(1);
    yield* proxy.service.releaseControl({
      viewerId: "test",
      hostId: LOCAL_DEVICE_HOST_ID,
      deviceId: DeviceId.make("Phone"),
    });
    expect(held.client.readyState).toBe(WebSocket.OPEN);
    held.client.send(Uint8Array.of(0x03, 2));
    const released = yield* Effect.promise(() => held.closed.promise);
    expect(released).toEqual({ code: 1013, reason: "released" });
    expect(proxy.fromClient).toEqual([[0x03, 1]]);
  }),
);

it.live("stops the already-connected socket after another viewer takes over", () =>
  Effect.gen(function* () {
    const proxy = yield* inputProxy();
    const held = yield* proxy.connect();
    held.client.send(Uint8Array.of(0x03, 1));
    yield* proxy.untilDelivered(1);
    yield* proxy.service.releaseControl({
      viewerId: "test",
      hostId: LOCAL_DEVICE_HOST_ID,
      deviceId: DeviceId.make("Phone"),
    });
    yield* proxy.service.takeControl({
      viewerId: "other",
      hostId: LOCAL_DEVICE_HOST_ID,
      deviceId: DeviceId.make("Phone"),
    });
    if (held.client.readyState === WebSocket.OPEN) held.client.send(Uint8Array.of(0x03, 2));
    const closed = yield* Effect.promise(() => held.closed.promise);
    expect(closed.code).toBe(1013);
    expect(closed.reason === "released" || closed.reason === "occupied").toBe(true);
    expect(proxy.fromClient).toEqual([[0x03, 1]]);
    expect((yield* phoneControl(proxy.service))?.controllerId).toBe("other");
  }),
);

it.live("closes an upstream socket that is still connecting without an unhandled error", () =>
  Effect.gen(function* () {
    const dialed = Promise.withResolvers<NodeNet.Socket>();
    // Accepts the connection and never answers the WebSocket handshake.
    const hub = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeNet.Server>((resolve) => {
            const server = NodeNet.createServer((socket) => dialed.resolve(socket));
            server.listen(0, "127.0.0.1", () => resolve(server));
          }),
      ),
      (server) =>
        Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
    const address = hub.address();
    if (typeof address !== "object" || !address) throw new Error("Missing hub port");
    // Handshake headers, as Simlock's routes send, select the `ws` package over the global WebSocket.
    const upstream = yield* Socket.makeWebSocket(`ws://127.0.0.1:${address.port}`, {
      headers: { authorization: "Bearer test" },
    }).pipe(Effect.provide(DeviceHubProxy.upstreamWebSocketConstructor));
    const reading = yield* Effect.forkChild(
      Effect.scoped(Effect.flatMap(upstream.reader, ({ pull }) => pull)),
    );
    const connection = yield* Effect.promise(() => dialed.promise);
    const abandoned = new Promise<void>((resolve) => connection.once("close", () => resolve()));
    connection.resume();
    yield* Fiber.interrupt(reading);
    yield* Effect.promise(() => abandoned);
  }),
);
