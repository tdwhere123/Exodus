// @effect-diagnostics nodeBuiltinImport:off - Node crypto generates and signs Ed25519 host identity keys.
import * as NodeCrypto from "node:crypto";
import type { HostChallengeResponse } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { buildHostChallengeMessage, bytesToBase64Url, bytesToHex } from "@exodus/shared/remote";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../secrets/ServerSecretStoreTag.ts";

const HOST_KEYPAIR_SECRET_KEY = "host-ed25519-keypair";

interface PersistedHostKeyPair {
  readonly publicKey: string;
  readonly privateKey: string;
}

export interface HostPublicIdentity {
  readonly publicKey: string;
  readonly fingerprint: string;
}

export interface HostKeyPairShape {
  readonly getPublicIdentity: Effect.Effect<HostPublicIdentity>;
  readonly signChallenge: (
    environmentId: EnvironmentId,
    nonce: string,
  ) => Effect.Effect<HostChallengeResponse>;
}

export class HostKeyPair extends Context.Service<HostKeyPair, HostKeyPairShape>()(
  "@exodus/server/platform/identity/HostKeyPair",
) {}

function computeSpkiFingerprint(spkiDer: Buffer): string {
  return bytesToHex(NodeCrypto.createHash("sha256").update(spkiDer).digest());
}

function generateKeyPairMaterial(): {
  readonly persisted: PersistedHostKeyPair;
  readonly publicKeyObj: NodeCrypto.KeyObject;
  readonly privateKeyObj: NodeCrypto.KeyObject;
  readonly fingerprint: string;
} {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const pkcs8Der = privateKey.export({ type: "pkcs8", format: "der" });
  return {
    persisted: {
      publicKey: bytesToBase64Url(spkiDer),
      privateKey: bytesToBase64Url(pkcs8Der),
    },
    publicKeyObj: publicKey,
    privateKeyObj: privateKey,
    fingerprint: computeSpkiFingerprint(spkiDer),
  };
}

function encodePersistedKeyPair(persisted: PersistedHostKeyPair): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(persisted));
}

function parsePersistedKeyPair(raw: Uint8Array): {
  readonly persisted: PersistedHostKeyPair;
  readonly publicKeyObj: NodeCrypto.KeyObject;
  readonly privateKeyObj: NodeCrypto.KeyObject;
  readonly fingerprint: string;
} | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(raw)) as Partial<PersistedHostKeyPair>;
    if (typeof parsed.publicKey !== "string" || typeof parsed.privateKey !== "string") {
      return null;
    }
    const spkiDer = Buffer.from(parsed.publicKey, "base64url");
    const pkcs8Der = Buffer.from(parsed.privateKey, "base64url");
    const publicKeyObj = NodeCrypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" });
    const privateKeyObj = NodeCrypto.createPrivateKey({
      key: pkcs8Der,
      format: "der",
      type: "pkcs8",
    });
    if (
      publicKeyObj.asymmetricKeyType !== "ed25519" ||
      privateKeyObj.asymmetricKeyType !== "ed25519"
    ) {
      return null;
    }
    return {
      persisted: { publicKey: parsed.publicKey, privateKey: parsed.privateKey },
      publicKeyObj,
      privateKeyObj,
      fingerprint: computeSpkiFingerprint(spkiDer),
    };
  } catch {
    return null;
  }
}

export const make = Effect.gen(function* () {
  const secretStore = yield* ServerSecretStore.ServerSecretStore;

  let loaded: ReturnType<typeof parsePersistedKeyPair> = null;
  const existing = yield* secretStore
    .get(HOST_KEYPAIR_SECRET_KEY)
    .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));
  if (Option.isSome(existing)) {
    loaded = parsePersistedKeyPair(existing.value);
  }

  const material = loaded ?? generateKeyPairMaterial();
  if (!loaded) {
    yield* secretStore
      .set(HOST_KEYPAIR_SECRET_KEY, encodePersistedKeyPair(material.persisted))
      .pipe(
        Effect.catch((err) =>
          Effect.logWarning("Failed to persist host Ed25519 key pair", { err }),
        ),
      );
  }

  const identity: HostPublicIdentity = {
    publicKey: material.persisted.publicKey,
    fingerprint: material.fingerprint,
  };

  const signChallenge = Effect.fn("HostKeyPair.signChallenge")(function* (
    environmentId: EnvironmentId,
    nonce: string,
  ) {
    const message = buildHostChallengeMessage(environmentId, nonce);
    const signature = NodeCrypto.sign(null, Buffer.from(message), material.privateKeyObj);
    return {
      environmentId,
      publicKey: identity.publicKey,
      fingerprint: identity.fingerprint,
      nonce,
      signature: bytesToBase64Url(signature),
    };
  });

  return HostKeyPair.of({
    getPublicIdentity: Effect.succeed(identity),
    signChallenge,
  });
});

export const layer = Layer.effect(HostKeyPair, make);
