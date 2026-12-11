import {
  AuthRelayReadScope,
  AuthRelayConfigureScope,
  AuthRelayWriteScope,
} from "@exodus/contracts/access";
import {
  EnvironmentCloudEndpointUnavailableError,
  EnvironmentHttpApi,
  EnvironmentHttpBadRequestError,
  EnvironmentHttpConflictError,
  EnvironmentHttpForbiddenError,
  EnvironmentHttpInternalServerError,
  EnvironmentHttpUnauthorizedError,
} from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import { HttpServerResponse } from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { requireEnvironmentScope } from "../auth/authHttp.ts";
import * as RelayTransportPort from "../../../host/connection/relay/RelayTransportPort.ts";
import { traceRelayRequest } from "../../../platform/http/traceRelayRequest.ts";

const CLOUD_CREDENTIAL_RESPONSE_HEADERS = {
  "cache-control": "no-store",
  pragma: "no-cache",
} as const;

const appendCloudCredentialResponseHeaders = HttpEffect.appendPreResponseHandler(
  (_request, response) =>
    Effect.succeed(HttpServerResponse.setHeaders(response, CLOUD_CREDENTIAL_RESPONSE_HEADERS)),
);

function mapCommonRelayError(error: RelayTransportPort.RelayTransportError) {
  switch (error.reason) {
    case "bad_request":
      return Effect.fail(new EnvironmentHttpBadRequestError({ message: error.message }));
    case "unauthorized":
      return Effect.fail(new EnvironmentHttpUnauthorizedError({ message: error.message }));
    case "forbidden":
      return Effect.fail(new EnvironmentHttpForbiddenError({ message: error.message }));
    case "conflict":
      return Effect.fail(new EnvironmentHttpConflictError({ message: error.message }));
    case "disabled":
    case "unavailable":
      return Effect.fail(new EnvironmentHttpInternalServerError({ message: error.message }));
  }
}

function mapRelayErrorOrUnavailable(error: RelayTransportPort.RelayTransportError) {
  if (
    (error.reason === "disabled" || error.reason === "unavailable") &&
    error.endpointRuntimeStatus !== undefined
  ) {
    return Effect.fail(
      new EnvironmentCloudEndpointUnavailableError({
        message: error.message,
        endpointRuntimeStatus: error.endpointRuntimeStatus,
      }),
    );
  }
  return mapCommonRelayError(error);
}

const toHttpError = <A, R>(effect: Effect.Effect<A, RelayTransportPort.RelayTransportError, R>) =>
  effect.pipe(Effect.catchTags({ RelayTransportError: mapCommonRelayError }));

const toHttpErrorOrUnavailable = <A, R>(
  effect: Effect.Effect<A, RelayTransportPort.RelayTransportError, R>,
) => effect.pipe(Effect.catchTags({ RelayTransportError: mapRelayErrorOrUnavailable }));

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "connect",
  Effect.fnUntraced(function* (handlers) {
    const relayTransport = yield* RelayTransportPort.RelayTransportPort;
    return handlers
      .handle("linkProof", ({ payload }) =>
        Effect.gen(function* () {
          yield* requireEnvironmentScope(AuthRelayConfigureScope);
          const proof = yield* toHttpError(relayTransport.linkProof(payload));
          yield* appendCloudCredentialResponseHeaders;
          return proof;
        }),
      )
      .handle("relayConfig", ({ payload }) =>
        Effect.gen(function* () {
          yield* requireEnvironmentScope(AuthRelayConfigureScope);
          return yield* toHttpErrorOrUnavailable(relayTransport.applyRelayConfig(payload));
        }),
      )
      .handle("linkState", () =>
        Effect.gen(function* () {
          const principal = yield* requireEnvironmentScope(AuthRelayReadScope);
          const state = yield* toHttpError(relayTransport.linkState());
          // Linking also writes relay preferences, so configure alone cannot finish it.
          const linkableHere =
            principal.scopes.has(AuthRelayConfigureScope) &&
            principal.scopes.has(AuthRelayWriteScope);
          return { ...state, linkableHere };
        }),
      )
      .handle("checkReachability", () =>
        requireEnvironmentScope(AuthRelayReadScope).pipe(
          Effect.andThen(relayTransport.checkReachability),
        ),
      )
      .handle("unlink", () =>
        requireEnvironmentScope(AuthRelayWriteScope).pipe(
          Effect.andThen(toHttpError(relayTransport.unlink())),
        ),
      )
      .handle("preferences", ({ payload }) =>
        requireEnvironmentScope(AuthRelayWriteScope).pipe(
          Effect.andThen(toHttpError(relayTransport.updatePreferences(payload))),
        ),
      )
      .handle("liveActivityPreference", ({ payload }) =>
        requireEnvironmentScope(AuthRelayWriteScope).pipe(
          Effect.andThen(
            toHttpError(relayTransport.updateLiveActivityPreference(payload.liveActivitiesEnabled)),
          ),
        ),
      )
      .handle("health", ({ payload }) =>
        toHttpError(relayTransport.answerHealthRequest(payload)).pipe(
          Effect.tap(() => appendCloudCredentialResponseHeaders),
        ),
      )
      .handle("t3MintCredential", ({ payload }) =>
        traceRelayRequest(
          toHttpError(relayTransport.mintCredential(payload)).pipe(
            Effect.tap(() => appendCloudCredentialResponseHeaders),
          ),
        ),
      );
  }),
);
