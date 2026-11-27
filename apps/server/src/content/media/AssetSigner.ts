import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

import * as PayloadSigner from "../../access/session/crypto/PayloadSigner.ts";
import type * as ServerSecretStore from "../../access/secrets/ServerSecretStore.ts";

/** Signs asset and attachment-upload URLs; both share one key. */
export class AssetSigner extends Context.Service<
  AssetSigner,
  PayloadSigner.PayloadSigner<ServerSecretStore.SecretStoreError>
>()("@exodus/server/content/media/AssetSigner") {}

export const layer = Layer.effect(AssetSigner, PayloadSigner.make("asset-access-signing-key"));
