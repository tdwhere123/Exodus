import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { externalAccountCredentialScopeKey } from "../../access/secrets/oauthTokenManager.ts";
import { readSubscriptionInTx } from "../truth/observationStore.ts";
import { canonicalObservationSourceKind, isSupportedObservationSourceKind } from "./sourceKindSupport.ts";

export function privateCollectionPolicy(
  sourceKind: string,
  registry?: EnvironmentSourceRegistry["Service"],
) {
  const canonical = canonicalObservationSourceKind(sourceKind);
  return registry?.definitions.find(definition => definition.kind === canonical)?.privateExternalAccount;
}

export type PrivateCollectionPolicy = NonNullable<ReturnType<typeof privateCollectionPolicy>>;
export type PrivateCollectionInput = Pick<ObservationSubscription,
  "ownerKind" | "ownerId" | "projectId" | "exclusiveBotId" | "targetKey" | "filterDigest" | "credentialScopeKey">;

export const readExternalCollectionGeneration = Effect.fn("ObservationAuthority.externalGeneration")(
  function* (sub: PrivateCollectionInput, policy: PrivateCollectionPolicy) {
    if (sub.ownerKind !== "user_private" || sub.ownerId !== "user" ||
        sub.projectId !== null || sub.exclusiveBotId !== null) return null;
    const account = policy(sub);
    if (!account ||
        sub.credentialScopeKey !== externalAccountCredentialScopeKey(account.connectorKind, account.accountId)) {
      return null;
    }

    // The caller's canonical SQLite write transaction serializes this guard
    // with the existing OAuth account publish/revoke transition.
    const sql = yield* SqlClient.SqlClient;
    const [current] = yield* sql<{ generation: number }>`
      SELECT secret_generation AS generation FROM exodus_external_accounts AS account
      WHERE account_id = ${account.accountId} AND connector_kind = ${account.connectorKind}
        AND credential_scope_key = ${sub.credentialScopeKey}
        AND status = 'active' AND published_generation IS NOT NULL
        AND EXISTS (SELECT 1 FROM json_each(account.scopes_json) WHERE value = ${account.requiredScope})
    `;
    return current?.generation ?? null;
  },
);

/** Evaluated inside a caller's disclosure/read transaction, not from cached account state. */
export const isPrivateObservationSourceLive = (
  registry: EnvironmentSourceRegistry["Service"],
) => Effect.fn("ObservationAuthority.isPrivateSourceLive")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const sub = yield* readSubscriptionInTx(subscriptionId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.undefined }),
  );
  if (!sub || sub.ownerKind !== "user_private" || sub.ownerId !== "user" ||
      (sub.status !== "active" && sub.status !== "paused") ||
      !isSupportedObservationSourceKind(sub.sourceKind, registry)) return false;
  const policy = privateCollectionPolicy(sub.sourceKind, registry);
  return policy === undefined || (yield* readExternalCollectionGeneration(sub, policy)) !== null;
});
