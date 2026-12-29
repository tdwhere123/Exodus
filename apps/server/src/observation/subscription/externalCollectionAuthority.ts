import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type {
  AnyEnvironmentSourceDefinition,
  EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { externalAccountCredentialScopeKey } from "../../access/secrets/oauthTokenManager.ts";
import { readSubscriptionInTx } from "../truth/observationStore.ts";
import {
  canonicalObservationSourceKind,
  isSupportedObservationSourceKind,
} from "./sourceKindSupport.ts";

export function privateCollectionPolicy(
  sourceKind: string,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
  input: PrivateCollectionInput,
) {
  const canonical = canonicalObservationSourceKind(sourceKind);
  const definition = registry?.definitions.find((item) => item.kind === canonical);
  return applicablePrivateCollectionPolicy(definition, input);
}

export type PrivateCollectionPolicy = NonNullable<ReturnType<typeof privateCollectionPolicy>>;
export type PrivateCollectionInput = Pick<
  ObservationSubscription,
  | "ownerKind"
  | "ownerId"
  | "projectId"
  | "exclusiveBotId"
  | "targetKey"
  | "filterDigest"
  | "credentialScopeKey"
>;

export function applicablePrivateCollectionPolicy(
  definition: AnyEnvironmentSourceDefinition | undefined,
  input: PrivateCollectionInput,
) {
  const policy = definition?.privateExternalAccount;
  // A definition can explicitly opt a validated direct URL out, but malformed account targets
  // must still be rejected by the common authority check.
  return policy?.(input) === null ? undefined : policy;
}

export const readExternalCollectionGrant = Effect.fn("ObservationAuthority.externalGrant")(
  function* (
    sub: PrivateCollectionInput,
    policy: PrivateCollectionPolicy,
    expectedGmailGrantRevision?: number,
  ) {
    if (
      sub.ownerKind !== "user_private" ||
      sub.ownerId !== "user" ||
      sub.projectId !== null ||
      sub.exclusiveBotId !== null
    )
      return null;
    const account = policy(sub);
    if (
      !account ||
      sub.credentialScopeKey !==
        externalAccountCredentialScopeKey(account.connectorKind, account.accountId)
    ) {
      return null;
    }

    // The caller's canonical SQLite write transaction serializes this guard
    // with the existing OAuth account publish/revoke transition.
    const sql = yield* SqlClient.SqlClient;
    // Starting OAuth fences a running attempt, but leaves the published credential in service.
    const [current] = yield* sql<{ generation: number; publishedGeneration: number }>`
      SELECT secret_generation AS generation, published_generation AS publishedGeneration
      FROM exodus_external_accounts AS account
      WHERE account_id = ${account.accountId} AND connector_kind = ${account.connectorKind}
        AND credential_scope_key = ${sub.credentialScopeKey}
        AND status = 'active' AND published_generation IS NOT NULL
        ${
          expectedGmailGrantRevision === undefined
            ? sql``
            : sql`AND gmail_identity_hash IS NOT NULL AND published_generation = ${expectedGmailGrantRevision}`
        }
        AND EXISTS (SELECT 1 FROM json_each(account.scopes_json) WHERE value = ${account.requiredScope})
    `;
    return current ?? null;
  },
);

/** Evaluated inside a caller's disclosure/read transaction, not from cached account state. */
export const isPrivateObservationSourceLive = (registry: EnvironmentSourceRegistry["Service"]) =>
  Effect.fn("ObservationAuthority.isPrivateSourceLive")(function* (
    subscriptionId: ObservationSubscriptionId,
  ) {
    const sub = yield* readSubscriptionInTx(subscriptionId).pipe(
      Effect.catchTags({ SchemaError: () => Effect.undefined }),
    );
    if (
      !sub ||
      sub.ownerKind !== "user_private" ||
      sub.ownerId !== "user" ||
      (sub.status !== "active" && sub.status !== "paused") ||
      !isSupportedObservationSourceKind(sub.sourceKind, registry)
    )
      return false;
    const policy = privateCollectionPolicy(sub.sourceKind, registry, sub);
    return policy === undefined || (yield* readExternalCollectionGrant(sub, policy)) !== null;
  });

/** A stale attempt cannot overwrite a later success, a new target, or a newly connected account. */
export const recordExternalCollectionOutcome = Effect.fn("ObservationAuthority.recordOutcome")(
  function* (
    sub: ObservationSubscription,
    generation: number,
    cursorVersion: number,
    errorTag: string | null,
    accountStatus: "active" | "pending" = "active",
  ) {
    const sql = yield* SqlClient.SqlClient;
    const failure =
      errorTag === null || errorTag === "auth_failed" || errorTag === "rate_limited"
        ? errorTag
        : "unavailable";
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO exodus_external_collection_health AS h (
        subscription_id, collection_generation, account_generation, last_success_at, last_failure_at, failure, last_complete_at
      )
      -- Starting OAuth advances the attempt counter while the published credential remains live.
      SELECT s.subscription_id, s.collection_generation,
        CASE WHEN a.status = 'active' THEN a.published_generation ELSE a.secret_generation END,
        CASE WHEN ${failure} IS NULL THEN ${now} END,
        CASE WHEN ${failure} IS NOT NULL THEN ${now} END, ${failure},
        CASE WHEN ${failure} IS NULL THEN c.covered_through_at END
      FROM exodus_observation_subscriptions s
      JOIN exodus_external_accounts a ON a.credential_scope_key = s.credential_scope_key
      LEFT JOIN exodus_observation_cursors c USING (subscription_id)
      WHERE s.subscription_id = ${sub.subscriptionId} AND s.version = ${sub.version}
        AND s.status = 'active' AND s.owner_kind = 'user_private' AND s.owner_id = 'user'
        AND s.credential_scope_key = ${sub.credentialScopeKey} AND COALESCE(c.version, 0) = ${cursorVersion}
        AND a.status = ${accountStatus}
        AND a.secret_generation = ${accountStatus === "active" ? generation : generation + 1}
      ON CONFLICT (subscription_id) DO UPDATE SET
        collection_generation = excluded.collection_generation,
        account_generation = excluded.account_generation,
        last_success_at = CASE
          WHEN h.collection_generation = excluded.collection_generation AND h.account_generation = excluded.account_generation
          THEN COALESCE(excluded.last_success_at, h.last_success_at)
          ELSE excluded.last_success_at END,
        -- Historical failure is evidence of recovery after reauthorizing the same collection.
        -- A changed collection cannot inherit it; success and completeness still use the new account generation.
        last_failure_at = CASE WHEN excluded.failure IS NOT NULL OR h.collection_generation <> excluded.collection_generation
          THEN excluded.last_failure_at ELSE h.last_failure_at END,
        failure = excluded.failure,
        last_complete_at = CASE
          WHEN h.collection_generation = excluded.collection_generation AND h.account_generation = excluded.account_generation
          THEN COALESCE(excluded.last_complete_at, h.last_complete_at)
          ELSE excluded.last_complete_at END
    `;
  },
);
