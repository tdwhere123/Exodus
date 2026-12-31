import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  EXODUS_PAIRING_KEY_PREFIX,
  computeHostKeyFingerprint,
  decodeExodusPairingKey,
  encodeExodusPairingKey,
  generateHostChallengeNonce,
  resolveRemotePairingTarget,
  verifyHostChallengeSignature,
} from "@exodus/shared/remote";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { describe } from "vite-plus/test";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import * as HostKeyPair from "../../../src/platform/identity/HostKeyPair.ts";

describe("HostKeyPair & unified pairing key codec", () => {
  it.effect("generates a persistent Ed25519 key pair and verifies challenge signatures", () => {
    const testCrypto = SecureRandom.make((size) => {
      const buf = new Uint8Array(size);
      globalThis.crypto.getRandomValues(buf);
      return buf;
    });
    const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "exodus-host-key-" }).pipe(
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(Layer.succeed(SecureRandom.SecureRandom, testCrypto)),
    );
    const secretLayer = ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));

    return Effect.gen(function* () {
      const hk1 = yield* HostKeyPair.make;
      const id1 = yield* hk1.getPublicIdentity;

      // Second startup against the same ServerSecretStore must reuse the exact same keypair.
      const envId = EnvironmentId.make("env-ed25519-test");
      const nonce = generateHostChallengeNonce();
      const hk2 = yield* HostKeyPair.make;
      const id2 = yield* hk2.getPublicIdentity;
      const challenge = yield* hk2.signChallenge(envId, nonce);

      assert.equal(id2.publicKey, id1.publicKey);
      assert.equal(id2.fingerprint, id1.fingerprint);
      assert.match(id1.fingerprint, /^[a-f0-9]{64}$/);

      const recomputed = yield* Effect.promise(() => computeHostKeyFingerprint(id1.publicKey));
      assert.equal(recomputed, id1.fingerprint);

      const ok = yield* Effect.promise(() =>
        verifyHostChallengeSignature({
          expectedEnvironmentId: envId,
          expectedFingerprint: id1.fingerprint,
          expectedNonce: nonce,
          ...challenge,
        }),
      );
      assert.isTrue(ok.ok);

      const wrongFp = yield* Effect.promise(() =>
        verifyHostChallengeSignature({
          expectedEnvironmentId: envId,
          expectedFingerprint: "0".repeat(64),
          expectedNonce: nonce,
          ...challenge,
        }),
      );
      assert.isFalse(wrongFp.ok);
      if (!wrongFp.ok) assert.equal(wrongFp.reason, "fingerprint_mismatch");

      const wrongNonce = yield* Effect.promise(() =>
        verifyHostChallengeSignature({
          expectedEnvironmentId: envId,
          expectedFingerprint: id1.fingerprint,
          expectedNonce: "different-nonce-value-123456",
          ...challenge,
        }),
      );
      assert.isFalse(wrongNonce.ok);
      if (!wrongNonce.ok) assert.equal(wrongNonce.reason, "nonce_mismatch");
    }).pipe(Effect.provide(secretLayer));
  });

  it("encodes and decodes exodus-pair-v1 unified pairing keys with multi-route fallbacks", () => {
    const fp = "a".repeat(64);
    const key = encodeExodusPairingKey({
      v: 1,
      mode: "peer",
      envId: "env-host-1",
      primaryUrl: "https://host.example.com/",
      fallbackUrls: [
        "http://192.168.1.10:3773/",
        "http://100.64.0.5:3773/",
        "https://host.example.com/",
      ],
      fp,
      code: "pair-secret-5min",
      label: "阿衡的服务器",
    });

    assert.isTrue(key.startsWith(EXODUS_PAIRING_KEY_PREFIX));
    const decoded = decodeExodusPairingKey(key);
    assert.isNotNull(decoded);
    assert.equal(decoded!.mode, "peer");
    assert.equal(decoded!.envId, "env-host-1");
    assert.equal(decoded!.primaryUrl, "https://host.example.com/");
    assert.deepStrictEqual(decoded!.fallbackUrls, [
      "http://192.168.1.10:3773/",
      "http://100.64.0.5:3773/",
    ]);
    assert.equal(decoded!.fp, fp);
    assert.equal(decoded!.code, "pair-secret-5min");
    assert.equal(decoded!.label, "阿衡的服务器");

    const resolved = resolveRemotePairingTarget({ pairingUrl: key });
    assert.equal(resolved.httpBaseUrl, "https://host.example.com/");
    assert.equal(resolved.wsBaseUrl, "wss://host.example.com/");
    assert.equal(resolved.credential, "pair-secret-5min");
    assert.equal(resolved.expectedEnvironmentId, "env-host-1");
    assert.equal(resolved.hostKeyFingerprint, fp);
    assert.equal(resolved.mode, "peer");
    assert.deepStrictEqual(resolved.fallbackHttpBaseUrls, [
      "http://192.168.1.10:3773/",
      "http://100.64.0.5:3773/",
    ]);

    assert.isNull(decodeExodusPairingKey("exodus-pair-v1:not-valid-base64!!!"));
    assert.isNull(decodeExodusPairingKey("https://example.com"));
  });
});
