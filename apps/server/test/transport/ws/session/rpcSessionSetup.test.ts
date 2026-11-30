import { AuthAccessReadScope, AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
} from "@exodus/contracts/host";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  authorizeScopedEffect,
  hasCompatibleOrchestrationProtocol,
  readSettingsClient,
} from "../../../../src/transport/ws/session/rpcSessionSetup.ts";

it.effect("protocol and capability helpers parse URL handshake parameters", () =>
  Effect.sync(() => {
    assert.isTrue(
      hasCompatibleOrchestrationProtocol(
        new URL(
          `ws://localhost/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}`,
        ),
      ),
    );
    assert.isFalse(hasCompatibleOrchestrationProtocol(new URL("ws://localhost/ws")));
    assert.deepEqual(
      readSettingsClient(
        new URL(
          `ws://localhost/ws?${CLIENT_CAPABILITIES_QUERY_PARAM}=foo,${SETTINGS_SECRET_REFERENCES_CAPABILITY}`,
        ),
      ),
      { secretReferences: true },
    );
    assert.deepEqual(readSettingsClient(new URL("ws://localhost/ws")), {
      secretReferences: false,
    });
  }),
);

it.effect("authorizeScopedEffect runs authorized effects and rejects missing scopes", () =>
  Effect.gen(function* () {
    const allowed = yield* authorizeScopedEffect(
      [AuthAccessReadScope],
      AuthAccessReadScope,
      Effect.succeed("ok"),
    );
    assert.equal(allowed, "ok");

    const denied = yield* Effect.flip(
      authorizeScopedEffect(
        [AuthOrchestrationReadScope],
        AuthAccessReadScope,
        Effect.die("must not execute"),
      ),
    );
    assert.equal(denied._tag, "EnvironmentAuthorizationError");
  }),
);
