import { AuthAccessReadScope, AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
} from "@exodus/contracts/host";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  authorizeScopedEffect,
  hasCompatibleOrchestrationProtocol,
  readSettingsClient,
  validateOrchestrationHandshake,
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

it.effect("validateOrchestrationHandshake enforces schemaFingerprint fail-closed", () =>
  Effect.sync(() => {
    const valid = validateOrchestrationHandshake(
      new URL(
        `ws://localhost/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}&${SCHEMA_FINGERPRINT_QUERY_PARAM}=${encodeURIComponent(ORCHESTRATION_SCHEMA_FINGERPRINT)}`,
      ),
    );
    assert.deepEqual(valid, { ok: true, channel: "orchestration" });

    const bare = validateOrchestrationHandshake(new URL("ws://localhost/ws"));
    assert.isFalse(bare.ok);
    if (!bare.ok) {
      assert.equal(bare.code, "orchestration_protocol_incompatible");
    }

    const validUpdateChannel = validateOrchestrationHandshake(
      new URL(
        `ws://localhost/ws?${SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM}=${SERVER_SELF_UPDATE_CHANNEL_VERSION}`,
      ),
    );
    assert.deepEqual(validUpdateChannel, { ok: true, channel: "server-self-update" });

    const invalidUpdateChannel = validateOrchestrationHandshake(
      new URL(
        `ws://localhost/ws?${SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM}=${SERVER_SELF_UPDATE_CHANNEL_VERSION + 1}`,
      ),
    );
    assert.isFalse(invalidUpdateChannel.ok);
    if (!invalidUpdateChannel.ok) {
      assert.equal(invalidUpdateChannel.code, "server_self_update_channel_incompatible");
    }

    const missing = validateOrchestrationHandshake(
      new URL(
        `ws://localhost/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}`,
      ),
    );
    assert.isFalse(missing.ok);
    if (!missing.ok) {
      assert.equal(missing.code, "schema_fingerprint_missing");
      assert.equal(missing.receivedSchemaFingerprint, null);
      assert.include(missing.message, ORCHESTRATION_SCHEMA_FINGERPRINT);
    }

    const mismatched = validateOrchestrationHandshake(
      new URL(
        `ws://localhost/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}&${SCHEMA_FINGERPRINT_QUERY_PARAM}=sf1:deadbeefcafebabe`,
      ),
    );
    assert.isFalse(mismatched.ok);
    if (!mismatched.ok) {
      assert.equal(mismatched.code, "schema_fingerprint_mismatch");
      assert.equal(mismatched.receivedSchemaFingerprint, "sf1:deadbeefcafebabe");
      assert.include(mismatched.message, "sf1:deadbeefcafebabe");
      assert.include(mismatched.message, ORCHESTRATION_SCHEMA_FINGERPRINT);
      assert.include(mismatched.message, "RPC and stream schemas");
    }

    const wrongProtocol = validateOrchestrationHandshake(
      new URL(
        `ws://localhost/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION + 1}&${SCHEMA_FINGERPRINT_QUERY_PARAM}=${encodeURIComponent(ORCHESTRATION_SCHEMA_FINGERPRINT)}`,
      ),
    );
    assert.isFalse(wrongProtocol.ok);
    if (!wrongProtocol.ok) {
      assert.equal(wrongProtocol.code, "orchestration_protocol_incompatible");
    }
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
