import { msg } from "gt-i18n";
import { MarkedText, translatableMessage } from "../../diagnostics/translatable.ts";
import {
  type ExecutionEnvironmentDescriptor,
  type ServerSelfUpdateInput,
  type ServerSelfUpdateResult,
} from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { ServerSelfUpdateRpcGroup, WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { fetchRemoteEnvironmentDescriptor } from "../descriptor.ts";
import {
  appendServerSelfUpdateChannel,
  classifyOrchestrationProtocolCompatibility,
  orchestrationProtocolCompatibilityError,
} from "../model/compatibility.ts";
import { PING_TIMEOUT } from "../../../transport/rpc/protocol.ts";
import {
  isLegacyUpdateHandoffLoss,
  localizeServerSelfUpdateError,
  resolveServerUpdateProgressResult,
} from "../../settings/server/server.ts";
import * as RelayEnvironmentDiscovery from "../relay/discovery.ts";
import * as ConnectionResolver from "../supervisor/resolver.ts";
import * as EnvironmentRegistry from "../supervisor/registry.ts";
import {
  connectionRoutes,
  hasRelayRoute,
  routeEntry,
  routeHttpBaseUrl,
  usableRoutes,
} from "../model/routes.ts";

// A v1 host restarting into v2 runs migrations before its descriptor answers again.
const OUTDATED_HOST_RESTART_TIMEOUT = Duration.minutes(4);
const SOCKET_OPEN_TIMEOUT = "15 seconds";

export class OutdatedHostUpdateError extends Schema.TaggedError<OutdatedHostUpdateError>()(
  "OutdatedHostUpdateError",
  {
    environmentId: Schema.String,
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
  },
) {}

export type OutdatedHostUpdateStage = "downloading" | "installing" | "resuming";

const reachOutdatedHost = Effect.fn("clientRuntime.connection.reachOutdatedHost")(function* (
  environmentId: EnvironmentId,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const resolver = yield* ConnectionResolver.ConnectionResolver;
  const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
  if (entry === undefined) {
    return yield* new EnvironmentRegistry.EnvironmentNotRegisteredError({ environmentId });
  }
  const { prepared, descriptor } = yield* Effect.firstSuccessOf(
    usableRoutes(entry).map((route) => resolver.prepareForUpdate(routeEntry(entry, route))),
  );
  return { entry, prepared, descriptor };
});

// The normal session cannot read config from a host behind the protocol gate.
export const describeOutdatedHost = (environmentId: EnvironmentId) =>
  reachOutdatedHost(environmentId).pipe(Effect.map(({ descriptor }) => descriptor));

/**
 * The normal session refuses to open against an outdated host, so this opens
 * the host's dedicated self-update management channel (when advertised) and
 * calls only the self-update RPCs.
 */
export const updateOutdatedHost = Effect.fn("clientRuntime.connection.updateOutdatedHost")(
  function* (
    environmentId: EnvironmentId,
    input: ServerSelfUpdateInput,
    onStage: (stage: OutdatedHostUpdateStage) => Effect.Effect<void>,
  ) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const webSocketConstructor = yield* Socket.WebSocketConstructor;
    const httpClient = yield* HttpClient.HttpClient;
    const { entry, prepared, descriptor } = yield* reachOutdatedHost(environmentId);
    // Discovery still holds the old relay descriptor and would re-block the
    // environment from it, so replace that before clearing the block.
    const switchBackOn = Effect.gen(function* () {
      if (hasRelayRoute(entry)) {
        const discovery = yield* RelayEnvironmentDiscovery.RelayEnvironmentDiscovery;
        yield* discovery.refresh;
      }
      yield* registry.setCompatibility(environmentId, null);
      yield* registry.setEnabled(environmentId, true);
    });

    const compatibility = classifyOrchestrationProtocolCompatibility(descriptor);
    // A host updated by hand is already compatible, so there is nothing to update.
    if (compatibility.status === "compatible") {
      yield* switchBackOn;
      return { targetVersion: descriptor.serverVersion };
    }
    if (compatibility.status === "client-outdated") {
      return yield* new OutdatedHostUpdateError({
        environmentId,
        ...translatableMessage(
          msg("This client is not supported by {host}. Update your app manually to connect.", {
            host: descriptor.label,
          }),
        ),
      });
    }
    if (compatibility.status === "direction-unknown") {
      return yield* new OutdatedHostUpdateError({
        environmentId,
        ...translatableMessage(
          msg(
            "This client and {host} use incompatible contract schemas ({serverFingerprint} vs {clientFingerprint}) and the newer side cannot be determined. Update your app or {host} manually so both match.",
            {
              host: descriptor.label,
              serverFingerprint: compatibility.serverFingerprint,
              clientFingerprint: compatibility.clientFingerprint,
            },
          ),
        ),
      });
    }
    if (!compatibility.canAutoUpdate) {
      return yield* new OutdatedHostUpdateError({
        environmentId,
        ...translatableMessage(
          msg("Update T3 Code on {host} manually; it cannot update itself.", {
            host: descriptor.label,
          }),
        ),
      });
    }

    const capabilities = descriptor.capabilities;
    const updateSocketUrl = appendServerSelfUpdateChannel(prepared.socketUrl);

    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const protocolContext = yield* Layer.build(
          Layer.effect(
            RpcClient.Protocol,
            RpcClient.makeProtocolSocket({
              pingTimeout: PING_TIMEOUT,
              retryTransientErrors: false,
              retryPolicy: Schedule.recurs(0),
            }),
          ).pipe(
            Layer.provide(
              Layer.mergeAll(
                Socket.layerWebSocket(updateSocketUrl, {
                  openTimeout: SOCKET_OPEN_TIMEOUT,
                }).pipe(
                  Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)),
                ),
                RpcSerialization.layerJson,
              ),
            ),
          ),
        );
        const client = yield* RpcClient.make(ServerSelfUpdateRpcGroup).pipe(
          Effect.provide(protocolContext),
        );

        const updateResult: ServerSelfUpdateResult =
          capabilities.serverSelfUpdateProgress === true
            ? yield* Effect.gen(function* () {
                const terminal = yield* Ref.make(Option.none<ServerSelfUpdateResult>());
                let receivedProgress = false;
                const streamExit = yield* client[WS_METHODS.serverUpdateServerWithProgress](
                  input,
                ).pipe(
                  Stream.runForEach((event) =>
                    event.type === "complete"
                      ? Ref.set(terminal, Option.some(event.result))
                      : Effect.sync(() => {
                          receivedProgress = true;
                        }).pipe(Effect.andThen(onStage(event.stage))),
                  ),
                  Effect.exit,
                );
                const selfUpdateMethod = capabilities.serverSelfUpdate;
                // Desktop preparation needs its terminal commit token.
                const accepted =
                  receivedProgress &&
                  (selfUpdateMethod === "boot-service" || selfUpdateMethod === "respawn")
                    ? { targetVersion: input.targetVersion, method: selfUpdateMethod }
                    : undefined;
                return yield* resolveServerUpdateProgressResult(
                  input.targetVersion,
                  yield* Ref.get(terminal),
                  streamExit,
                  accepted,
                );
              })
            : yield* client[WS_METHODS.serverUpdateServer](input).pipe(
                // Older servers can drop the socket before acknowledging the restart.
                Effect.catchCauseIf(
                  (cause) =>
                    (capabilities.serverSelfUpdate === "boot-service" ||
                      capabilities.serverSelfUpdate === "respawn") &&
                    isLegacyUpdateHandoffLoss(cause),
                  () =>
                    Effect.succeed({
                      targetVersion: input.targetVersion,
                      method: capabilities.serverSelfUpdate as "boot-service" | "respawn",
                    } satisfies ServerSelfUpdateResult),
                ),
              );

        if (
          updateResult.method === "desktop-app" &&
          updateResult.desktopUpdateToken !== undefined
        ) {
          // The commit relaunches the desktop app, so a dropped socket is success.
          yield* client[WS_METHODS.serverCommitDesktopUpdate]({
            requestId: updateResult.desktopUpdateToken,
          }).pipe(
            Effect.catchCauseIf(
              (cause) => isLegacyUpdateHandoffLoss(cause),
              () => Effect.void,
            ),
          );
        }
        return updateResult;
      }),
    ).pipe(Effect.mapError(localizeServerSelfUpdateError));

    yield* onStage("resuming");
    const pollUrls = [
      prepared.httpBaseUrl,
      ...connectionRoutes(entry).flatMap((route) => routeHttpBaseUrl(route) ?? []),
    ].filter((url, index, all) => all.indexOf(url) === index);
    const resumed = yield* Effect.firstSuccessOf(
      pollUrls.map((httpBaseUrl) =>
        fetchRemoteEnvironmentDescriptor({ httpBaseUrl }).pipe(
          Effect.filterOrFail(
            (descriptor) =>
              descriptor.environmentId === environmentId && isCompatibleDescriptor(descriptor),
            () => "not-ready" as const,
          ),
        ),
      ),
    ).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.option,
      Effect.repeat({
        schedule: Schedule.spaced(Duration.seconds(1)),
        until: (current) => Option.exists(current, isCompatibleDescriptor),
      }),
      Effect.timeoutOption(OUTDATED_HOST_RESTART_TIMEOUT),
      Effect.map(Option.flatten),
    );
    if (Option.isNone(resumed)) {
      return yield* new OutdatedHostUpdateError({
        environmentId,
        ...translatableMessage(
          msg("{host} did not come back on a compatible T3 Code version.", {
            host: descriptor.label,
          }),
        ),
      });
    }

    yield* switchBackOn;
    return { ...result, targetVersion: resumed.value.serverVersion };
  },
);

// Same verdict as the session gate: protocol version and schema fingerprint must both match,
// otherwise clearing the block here would loop back into a fingerprint rejection.
function isCompatibleDescriptor(descriptor: ExecutionEnvironmentDescriptor): boolean {
  return orchestrationProtocolCompatibilityError(descriptor) === null;
}
