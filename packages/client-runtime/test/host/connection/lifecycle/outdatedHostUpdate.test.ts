import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_VERSION,
  ExecutionEnvironmentDescriptor,
} from "@exodus/contracts/host";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Socket from "effect/socket/Socket";

import type { ConnectionCatalogEntry } from "../../../../src/host/connection/model/catalog.ts";
import { orchestrationProtocolCompatibilityError } from "../../../../src/host/connection/model/compatibility.ts";
import { PrimaryConnectionTarget } from "../../../../src/host/connection/model/model.ts";
import {
  describeOutdatedHost,
  updateOutdatedHost,
} from "../../../../src/host/connection/lifecycle/outdatedHostUpdate.ts";
import * as EnvironmentRegistry from "../../../../src/host/connection/supervisor/registry.ts";
import * as ConnectionResolver from "../../../../src/host/connection/supervisor/resolver.ts";
import * as RelayEnvironmentDiscovery from "../../../../src/host/connection/relay/discovery.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-old"),
  label: "Build Mac",
  httpBaseUrl: "https://build.example.test",
  wsBaseUrl: "wss://build.example.test",
});

const descriptor = (
  protocol: number | undefined,
  serverVersion: string,
  schemaFingerprint?: string,
  capabilities: ExecutionEnvironmentDescriptor["capabilities"] = {
    repositoryIdentity: true,
    serverSelfUpdate: "boot-service",
    serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION,
  },
): ExecutionEnvironmentDescriptor => ({
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  platform: { os: "darwin", arch: "arm64" },
  serverVersion,
  ...(protocol === undefined ? {} : { orchestrationProtocolVersion: protocol }),
  ...(schemaFingerprint === undefined ? {} : { schemaFingerprint }),
  capabilities,
});

const updatedDescriptor = (
  schemaFingerprint: string | undefined = ORCHESTRATION_SCHEMA_FINGERPRINT,
) => descriptor(ORCHESTRATION_PROTOCOL_VERSION, "0.0.46", schemaFingerprint);

const RpcRequest = Schema.TaggedStruct("Request", {
  id: Schema.Union([Schema.String, Schema.Number]),
  payload: Schema.Unknown,
  tag: Schema.String,
});
const isRpcRequest = Schema.is(RpcRequest);
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeDescriptor = Schema.encodeSync(Schema.fromJsonString(ExecutionEnvironmentDescriptor));

describe("describeOutdatedHost", () => {
  it.effect("discovers a disabled outdated host without opening a normal session", () =>
    Effect.gen(function* () {
      const expected = descriptor(undefined, "0.0.45");
      const result = yield* describeOutdatedHost(TARGET.environmentId).pipe(
        Effect.provideService(
          EnvironmentRegistry.EnvironmentRegistry,
          EnvironmentRegistry.EnvironmentRegistry.of({
            entries: yield* SubscriptionRef.make<
              ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
            >(
              new Map([
                [TARGET.environmentId, { target: TARGET, profile: Option.none(), enabled: false }],
              ]),
            ),
          } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
        ),
        Effect.provideService(
          ConnectionResolver.ConnectionResolver,
          ConnectionResolver.ConnectionResolver.of({
            prepare: () => Effect.die(new Error("normal sessions reject this protocol")),
            prepareForUpdate: (entry) =>
              Effect.succeed({
                descriptor: expected,
                prepared: {
                  environmentId: entry.target.environmentId,
                  label: entry.target.label,
                  httpBaseUrl: TARGET.httpBaseUrl,
                  socketUrl: "wss://build.example.test/ws",
                  httpAuthorization: null,
                  target: TARGET,
                },
              }),
          }),
        ),
      );
      expect(result).toEqual(expected);
    }),
  );
});

type Listener = (event: { readonly type: string; readonly data?: unknown }) => void;

class OutdatedHostSocket {
  static readonly OPEN = 1;
  readyState = 0;
  readonly requests: Array<typeof RpcRequest.Type> = [];
  private readonly listeners = new Map<string, Set<Listener>>();

  readonly url: string;
  private readonly onUpdate: () => void;

  constructor(url: string, onUpdate: () => void) {
    this.url = url;
    this.onUpdate = onUpdate;
    queueMicrotask(() => {
      this.readyState = OutdatedHostSocket.OPEN;
      this.emit({ type: "open" });
    });
  }

  addEventListener(type: string, listener: Listener) {
    const listeners = this.listeners.get(type) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    const message = decodeJson(data);
    if (!isRpcRequest(message)) return;
    this.requests.push(message);
    if (message.tag === WS_METHODS.serverUpdateServerWithProgress) {
      this.onUpdate();
      queueMicrotask(() =>
        this.emit({
          type: "message",
          data: encodeJson({
            _tag: "Chunk",
            requestId: message.id,
            values: [{ type: "progress", stage: "downloading" }],
          }),
        }),
      );
      return;
    }
    if (message.tag !== WS_METHODS.serverUpdateServer) return;
    this.onUpdate();
    queueMicrotask(() =>
      this.emit({
        type: "message",
        data: encodeJson({
          _tag: "Exit",
          requestId: message.id,
          exit: {
            _tag: "Success",
            value: { targetVersion: "0.0.46", method: "boot-service", updateId: "update-1" },
          },
        }),
      }),
    );
  }

  close() {
    this.readyState = 3;
    this.emit({ type: "close", code: 1006 });
  }

  private emit(event: { readonly type: string; readonly data?: unknown; readonly code?: number }) {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
  }
}

describe("updateOutdatedHost", () => {
  it.effect(
    "updates a protocol-1 host over the compatible self-update management channel, then switches it back on",
    () =>
      Effect.gen(function* () {
        const blocked = orchestrationProtocolCompatibilityError(descriptor(undefined, "0.0.45"));
        expect(blocked).toMatchObject({ serverUpdateRequired: true });

        const sockets: Array<OutdatedHostSocket> = [];
        let served: ExecutionEnvironmentDescriptor = descriptor(undefined, "0.0.45");
        const entries = yield* SubscriptionRef.make<
          ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
        >(
          new Map([
            [
              TARGET.environmentId,
              {
                target: TARGET,
                profile: Option.none(),
                enabled: false,
                unsupportedReason: blocked?.message ?? "",
                serverUpdateRequired: true,
              },
            ],
          ]),
        );
        const calls: Array<string> = [];
        const registry = EnvironmentRegistry.EnvironmentRegistry.of({
          entries,
          setCompatibility: (_environmentId: EnvironmentId, error: unknown) =>
            Effect.sync(() => calls.push(`compatibility:${error === null ? "clear" : "block"}`)),
          setEnabled: (_environmentId: EnvironmentId, enabled: boolean) =>
            Effect.sync(() => calls.push(`enabled:${enabled}`)),
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
        const resolver = ConnectionResolver.ConnectionResolver.of({
          prepare: () => Effect.die(new Error("The update must bypass the protocol gate.")),
          prepareForUpdate: () =>
            Effect.sync(() => served).pipe(
              Effect.map((current) => ({
                descriptor: current,
                prepared: {
                  environmentId: TARGET.environmentId,
                  label: TARGET.label,
                  httpBaseUrl: TARGET.httpBaseUrl,
                  socketUrl: "wss://build.example.test/ws?wsTicket=ticket",
                  httpAuthorization: null,
                  target: TARGET,
                },
              })),
            ),
        });
        const httpClient = HttpClient.make((request) =>
          Effect.sync(() =>
            HttpClientResponse.fromWeb(request, new Response(encodeDescriptor(served))),
          ),
        );

        const result = yield* updateOutdatedHost(
          TARGET.environmentId,
          { targetVersion: "0.0.46" },
          () => Effect.void,
        ).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry),
              Layer.succeed(ConnectionResolver.ConnectionResolver, resolver),
              Layer.succeed(
                RelayEnvironmentDiscovery.RelayEnvironmentDiscovery,
                RelayEnvironmentDiscovery.RelayEnvironmentDiscovery.of({
                  state: yield* SubscriptionRef.make(
                    RelayEnvironmentDiscovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
                  ),
                  refresh: Effect.void,
                }),
              ),
              Layer.succeed(HttpClient.HttpClient, httpClient),
              Layer.succeed(Socket.WebSocketConstructor, (url) => {
                const socket = new OutdatedHostSocket(url, () => {
                  served = updatedDescriptor();
                });
                sockets.push(socket);
                return socket as unknown as globalThis.WebSocket;
              }),
            ),
          ),
        );

        const socketUrl = new URL(sockets[0]?.url ?? "");
        expect(socketUrl.searchParams.get(SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM)).toBe(
          String(SERVER_SELF_UPDATE_CHANNEL_VERSION),
        );
        expect(socketUrl.searchParams.get("orchestrationProtocol")).toBeNull();
        expect(socketUrl.searchParams.get("schemaFingerprint")).toBeNull();
        expect(sockets[0]?.requests.map((request) => request.tag)).toEqual([
          WS_METHODS.serverUpdateServer,
        ]);
        expect(result.targetVersion).toBe("0.0.46");
        expect(calls).toEqual(["compatibility:clear", "enabled:true"]);
      }),
  );

  it.effect.each([
    {
      name: "legacy host without a compatible self-update management channel",
      targetDescriptor: descriptor(undefined, "0.0.45", undefined, {
        repositoryIdentity: true,
        serverSelfUpdate: "boot-service",
      }),
      expectedMessage: "manually",
    },
    {
      name: "same-protocol host with mismatched schema fingerprint (direction unknown)",
      targetDescriptor: descriptor(
        ORCHESTRATION_PROTOCOL_VERSION,
        "0.0.45",
        "sf1:0000000000000000",
      ),
      expectedMessage: "cannot be determined",
    },
    {
      name: "newer host protocol (client outdated)",
      targetDescriptor: descriptor(
        ORCHESTRATION_PROTOCOL_VERSION + 1,
        "0.0.99",
        ORCHESTRATION_SCHEMA_FINGERPRINT,
      ),
      expectedMessage: "not supported",
    },
  ])(
    "refuses $name with a manual update error without opening a socket",
    ({ targetDescriptor, expectedMessage }) =>
      Effect.gen(function* () {
        expect(orchestrationProtocolCompatibilityError(targetDescriptor)).not.toHaveProperty(
          "serverUpdateRequired",
        );
        let opened = false;
        const error = yield* Effect.flip(
          updateOutdatedHost(TARGET.environmentId, { targetVersion: "0.0.46" }, () => Effect.void),
        ).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(
                EnvironmentRegistry.EnvironmentRegistry,
                EnvironmentRegistry.EnvironmentRegistry.of({
                  entries: yield* SubscriptionRef.make<
                    ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
                  >(
                    new Map([
                      [
                        TARGET.environmentId,
                        { target: TARGET, profile: Option.none(), enabled: false },
                      ],
                    ]),
                  ),
                } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
              ),
              Layer.succeed(
                ConnectionResolver.ConnectionResolver,
                ConnectionResolver.ConnectionResolver.of({
                  prepare: () => Effect.die(new Error("unused")),
                  prepareForUpdate: () =>
                    Effect.succeed({
                      descriptor: targetDescriptor,
                      prepared: {
                        environmentId: TARGET.environmentId,
                        label: TARGET.label,
                        httpBaseUrl: TARGET.httpBaseUrl,
                        socketUrl: "wss://build.example.test/ws",
                        httpAuthorization: null,
                        target: TARGET,
                      },
                    }),
                }),
              ),
              Layer.succeed(
                RelayEnvironmentDiscovery.RelayEnvironmentDiscovery,
                RelayEnvironmentDiscovery.RelayEnvironmentDiscovery.of({
                  state: yield* SubscriptionRef.make(
                    RelayEnvironmentDiscovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
                  ),
                  refresh: Effect.void,
                }),
              ),
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => Effect.die(new Error("unused"))),
              ),
              Layer.succeed(Socket.WebSocketConstructor, () => {
                opened = true;
                throw new Error("unused");
              }),
            ),
          ),
        );
        expect(error).toMatchObject({ _tag: "OutdatedHostUpdateError" });
        expect(error.message).toContain(expectedMessage);
        expect(opened).toBe(false);
      }),
  );

  it.effect("refuses a host that cannot update itself without opening a socket", () =>
    Effect.gen(function* () {
      const manual = {
        ...descriptor(undefined, "0.0.45"),
        capabilities: { repositoryIdentity: true },
      };
      let opened = false;
      const error = yield* Effect.flip(
        updateOutdatedHost(TARGET.environmentId, { targetVersion: "0.0.46" }, () => Effect.void),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(
              EnvironmentRegistry.EnvironmentRegistry,
              EnvironmentRegistry.EnvironmentRegistry.of({
                entries: yield* SubscriptionRef.make<
                  ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
                >(
                  new Map([
                    [
                      TARGET.environmentId,
                      { target: TARGET, profile: Option.none(), enabled: false },
                    ],
                  ]),
                ),
              } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
            ),
            Layer.succeed(
              ConnectionResolver.ConnectionResolver,
              ConnectionResolver.ConnectionResolver.of({
                prepare: () => Effect.die(new Error("unused")),
                prepareForUpdate: () =>
                  Effect.succeed({
                    descriptor: manual,
                    prepared: {
                      environmentId: TARGET.environmentId,
                      label: TARGET.label,
                      httpBaseUrl: TARGET.httpBaseUrl,
                      socketUrl: "wss://build.example.test/ws",
                      httpAuthorization: null,
                      target: TARGET,
                    },
                  }),
              }),
            ),
            Layer.succeed(
              RelayEnvironmentDiscovery.RelayEnvironmentDiscovery,
              RelayEnvironmentDiscovery.RelayEnvironmentDiscovery.of({
                state: yield* SubscriptionRef.make(
                  RelayEnvironmentDiscovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
                ),
                refresh: Effect.void,
              }),
            ),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.die(new Error("unused"))),
            ),
            Layer.succeed(Socket.WebSocketConstructor, () => {
              opened = true;
              throw new Error("unused");
            }),
          ),
        ),
      );
      expect(error).toMatchObject({ _tag: "OutdatedHostUpdateError" });
      expect(opened).toBe(false);
    }),
  );

  it.effect("resumes an outdated host update after progress transport loss", () =>
    Effect.gen(function* () {
      const blocked = orchestrationProtocolCompatibilityError(descriptor(undefined, "0.0.45"));
      expect(blocked).toMatchObject({ serverUpdateRequired: true });

      const sockets: Array<OutdatedHostSocket> = [];
      let served: ExecutionEnvironmentDescriptor = {
        ...descriptor(undefined, "0.0.45"),
        capabilities: {
          repositoryIdentity: true,
          serverSelfUpdate: "boot-service",
          serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION,
          serverSelfUpdateProgress: true,
        },
      };
      const entries = yield* SubscriptionRef.make<
        ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
      >(
        new Map([
          [
            TARGET.environmentId,
            {
              target: TARGET,
              profile: Option.none(),
              enabled: false,
              unsupportedReason: blocked?.message ?? "",
              serverUpdateRequired: true,
            },
          ],
        ]),
      );
      const calls: Array<string> = [];
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        setCompatibility: (_environmentId: EnvironmentId, error: unknown) =>
          Effect.sync(() => calls.push(`compatibility:${error === null ? "clear" : "block"}`)),
        setEnabled: (_environmentId: EnvironmentId, enabled: boolean) =>
          Effect.sync(() => calls.push(`enabled:${enabled}`)),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const resolver = ConnectionResolver.ConnectionResolver.of({
        prepare: () => Effect.die(new Error("The update must bypass the protocol gate.")),
        prepareForUpdate: () =>
          Effect.sync(() => served).pipe(
            Effect.map((current) => ({
              descriptor: current,
              prepared: {
                environmentId: TARGET.environmentId,
                label: TARGET.label,
                httpBaseUrl: TARGET.httpBaseUrl,
                socketUrl: "wss://build.example.test/ws?wsTicket=ticket",
                httpAuthorization: null,
                target: TARGET,
              },
            })),
          ),
      });
      const httpClient = HttpClient.make((request) =>
        Effect.sync(() =>
          HttpClientResponse.fromWeb(request, new Response(encodeDescriptor(served))),
        ),
      );

      const stages: Array<string> = [];
      const result = yield* updateOutdatedHost(
        TARGET.environmentId,
        { targetVersion: "0.0.46" },
        (stage) =>
          Effect.sync(() => {
            stages.push(stage);
            // Lose the transport only after the consumer has observed progress.
            if (stage === "downloading") sockets[0]?.close();
          }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry),
            Layer.succeed(ConnectionResolver.ConnectionResolver, resolver),
            Layer.succeed(
              RelayEnvironmentDiscovery.RelayEnvironmentDiscovery,
              RelayEnvironmentDiscovery.RelayEnvironmentDiscovery.of({
                state: yield* SubscriptionRef.make(
                  RelayEnvironmentDiscovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
                ),
                refresh: Effect.void,
              }),
            ),
            Layer.succeed(HttpClient.HttpClient, httpClient),
            Layer.succeed(Socket.WebSocketConstructor, (url) => {
              const socket = new OutdatedHostSocket(url, () => {
                served = updatedDescriptor();
              });
              sockets.push(socket);
              return socket as unknown as globalThis.WebSocket;
            }),
          ),
        ),
      );

      const socketUrl = new URL(sockets[0]?.url ?? "");
      expect(socketUrl.searchParams.get(SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM)).toBe(
        String(SERVER_SELF_UPDATE_CHANNEL_VERSION),
      );
      expect(socketUrl.searchParams.get("orchestrationProtocol")).toBeNull();
      expect(sockets[0]?.requests.map((request) => request.tag)).toEqual([
        WS_METHODS.serverUpdateServerWithProgress,
      ]);
      expect(stages).toEqual(["downloading", "resuming"]);
      expect(result.targetVersion).toBe("0.0.46");
      expect(calls).toEqual(["compatibility:clear", "enabled:true"]);
    }),
  );

  it.effect(
    "updates a same-protocol host whose schema fingerprint is missing instead of switching it back on",
    () =>
      Effect.gen(function* () {
        const schemaFingerprint: string | undefined = undefined;
        const stale = descriptor(ORCHESTRATION_PROTOCOL_VERSION, "0.0.45", schemaFingerprint);
        const blocked = orchestrationProtocolCompatibilityError(stale);
        expect(blocked).toMatchObject({ serverUpdateRequired: true });

        const sockets: Array<OutdatedHostSocket> = [];
        let served: ExecutionEnvironmentDescriptor = stale;
        // After the update restarts, the host first answers on the same protocol with the
        // stale fingerprint, and only later with the matching one.
        let polls = 0;
        const entries = yield* SubscriptionRef.make<
          ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
        >(
          new Map([
            [
              TARGET.environmentId,
              {
                target: TARGET,
                profile: Option.none(),
                enabled: false,
                unsupportedReason: blocked?.message ?? "",
                serverUpdateRequired: true,
              },
            ],
          ]),
        );
        const calls: Array<string> = [];
        const registry = EnvironmentRegistry.EnvironmentRegistry.of({
          entries,
          setCompatibility: (_environmentId: EnvironmentId, error: unknown) =>
            Effect.sync(() => calls.push(`compatibility:${error === null ? "clear" : "block"}`)),
          setEnabled: (_environmentId: EnvironmentId, enabled: boolean) =>
            Effect.sync(() => calls.push(`enabled:${enabled}`)),
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
        const resolver = ConnectionResolver.ConnectionResolver.of({
          prepare: () => Effect.die(new Error("The update must bypass the protocol gate.")),
          prepareForUpdate: () =>
            Effect.succeed({
              descriptor: stale,
              prepared: {
                environmentId: TARGET.environmentId,
                label: TARGET.label,
                httpBaseUrl: TARGET.httpBaseUrl,
                socketUrl: "wss://build.example.test/ws?wsTicket=ticket",
                httpAuthorization: null,
                target: TARGET,
              },
            }),
        });
        const httpClient = HttpClient.make((request) =>
          Effect.sync(() => {
            polls += 1;
            const current =
              polls <= 4
                ? schemaFingerprint === undefined
                  ? descriptor(ORCHESTRATION_PROTOCOL_VERSION, "0.0.46")
                  : updatedDescriptor(schemaFingerprint)
                : served;
            return HttpClientResponse.fromWeb(request, new Response(encodeDescriptor(current)));
          }),
        );

        const fiber = yield* updateOutdatedHost(
          TARGET.environmentId,
          { targetVersion: "0.0.46" },
          () => Effect.void,
        ).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry),
              Layer.succeed(ConnectionResolver.ConnectionResolver, resolver),
              Layer.succeed(
                RelayEnvironmentDiscovery.RelayEnvironmentDiscovery,
                RelayEnvironmentDiscovery.RelayEnvironmentDiscovery.of({
                  state: yield* SubscriptionRef.make(
                    RelayEnvironmentDiscovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
                  ),
                  refresh: Effect.void,
                }),
              ),
              Layer.succeed(HttpClient.HttpClient, httpClient),
              Layer.succeed(Socket.WebSocketConstructor, (url) => {
                const socket = new OutdatedHostSocket(url, () => {
                  served = updatedDescriptor();
                });
                sockets.push(socket);
                return socket as unknown as globalThis.WebSocket;
              }),
            ),
          ),
          Effect.forkChild,
        );
        // The stale same-protocol host must be updated, not switched back on as compatible.
        yield* TestClock.adjust("2 seconds");
        expect(sockets).toHaveLength(1);
        expect(calls).toEqual([]);
        yield* TestClock.adjust("10 seconds");
        const result = yield* Fiber.join(fiber);

        expect(sockets).toHaveLength(1);
        expect(sockets[0]?.requests.map((request) => request.tag)).toEqual([
          WS_METHODS.serverUpdateServer,
        ]);
        expect(polls).toBeGreaterThan(4);
        expect(result.targetVersion).toBe("0.0.46");
        expect(calls).toEqual(["compatibility:clear", "enabled:true"]);
      }),
  );

  it.effect(
    "switches a same-protocol host with the matching schema fingerprint back on without updating",
    () =>
      Effect.gen(function* () {
        const sockets: Array<OutdatedHostSocket> = [];
        const calls: Array<string> = [];
        const current = updatedDescriptor();
        const result = yield* updateOutdatedHost(
          TARGET.environmentId,
          { targetVersion: "0.0.46" },
          () => Effect.void,
        ).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(
                EnvironmentRegistry.EnvironmentRegistry,
                EnvironmentRegistry.EnvironmentRegistry.of({
                  entries: yield* SubscriptionRef.make<
                    ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
                  >(
                    new Map([
                      [
                        TARGET.environmentId,
                        { target: TARGET, profile: Option.none(), enabled: false },
                      ],
                    ]),
                  ),
                  setCompatibility: (_environmentId: EnvironmentId, error: unknown) =>
                    Effect.sync(() =>
                      calls.push(`compatibility:${error === null ? "clear" : "block"}`),
                    ),
                  setEnabled: (_environmentId: EnvironmentId, enabled: boolean) =>
                    Effect.sync(() => calls.push(`enabled:${enabled}`)),
                } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
              ),
              Layer.succeed(
                ConnectionResolver.ConnectionResolver,
                ConnectionResolver.ConnectionResolver.of({
                  prepare: () => Effect.die(new Error("unused")),
                  prepareForUpdate: () =>
                    Effect.succeed({
                      descriptor: current,
                      prepared: {
                        environmentId: TARGET.environmentId,
                        label: TARGET.label,
                        httpBaseUrl: TARGET.httpBaseUrl,
                        socketUrl: "wss://build.example.test/ws",
                        httpAuthorization: null,
                        target: TARGET,
                      },
                    }),
                }),
              ),
              Layer.succeed(
                RelayEnvironmentDiscovery.RelayEnvironmentDiscovery,
                RelayEnvironmentDiscovery.RelayEnvironmentDiscovery.of({
                  state: yield* SubscriptionRef.make(
                    RelayEnvironmentDiscovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
                  ),
                  refresh: Effect.void,
                }),
              ),
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => Effect.die(new Error("unused"))),
              ),
              Layer.succeed(Socket.WebSocketConstructor, (url) => {
                const socket = new OutdatedHostSocket(url, () => {});
                sockets.push(socket);
                return socket as unknown as globalThis.WebSocket;
              }),
            ),
          ),
        );
        expect(sockets).toHaveLength(0);
        expect(result.targetVersion).toBe("0.0.46");
        expect(calls).toEqual(["compatibility:clear", "enabled:true"]);
      }),
  );
});
