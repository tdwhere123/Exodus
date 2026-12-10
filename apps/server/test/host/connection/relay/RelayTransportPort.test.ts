import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as RelayTransportPort from "../../../../src/host/connection/relay/RelayTransportPort.ts";

it.effect("disabled relay transport reports explicit unlinked status and safe defaults", () =>
  Effect.gen(function* () {
    const relay = yield* RelayTransportPort.RelayTransportPort;

    const status = yield* relay.getStatus;
    assert.equal(status.mode, "disabled");
    assert.equal(status.linked, false);
    assert.equal(status.publishAgentActivity, false);
    assert.equal(yield* relay.isAgentActivityPublishingActive, false);
    assert.isTrue(Option.isNone(yield* relay.getHostedApprovalAppUrl));
    assert.isTrue(
      Option.isNone(
        yield* relay.resolveHostedApprovalUrl({
          issuer: "https://example.test",
          search: "?client_id=test",
          environmentId: "env-1",
        }),
      ),
    );
    assert.deepEqual(yield* relay.linkState(), {
      linked: false,
      cloudUserId: null,
      relayUrl: null,
      relayIssuer: null,
      managedTunnelActive: false,
      publishAgentActivity: false,
      holdWebhooksWhileOffline: false,
      linkRevoked: false,
    });
    assert.deepEqual(yield* relay.updateLiveActivityPreference(true), { ok: false });

    const reachability = yield* relay.checkReachability;
    assert.equal(reachability.status, "unreachable");
    if (reachability.status === "unreachable") {
      assert.equal(reachability.cause, "not_linked");
    }

    const proofError = yield* relay
      .linkProof({
        challenge: "challenge-1",
        relayIssuer: "https://relay.example.test",
        endpoint: {
          providerKind: "cloudflare_tunnel",
          httpBaseUrl: "https://env.example.test",
          wsBaseUrl: "wss://env.example.test",
        },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
      })
      .pipe(Effect.flip);
    assert.equal(proofError._tag, "RelayTransportError");
    assert.equal(proofError.reason, "disabled");
  }).pipe(Effect.provide(RelayTransportPort.layerDisabled)),
);
