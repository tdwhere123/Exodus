import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";
import { RECONCILE_BEFORE_RETRY_EFFECT_TYPES } from "./effectRequests.ts";

// Delegated completion shares the continuation effect type, but not restart policy.
export const restartContinuationPredicate = (
  sql: SqlClient.SqlClient,
  effectType: Fragment,
  payload: Fragment,
) => sql`${effectType} = 'provider-runtime.continue' AND CASE WHEN json_valid(${payload})
  THEN json_type(${payload}, '$.delegatedCompletion') IS NULL ELSE 0 END`;

export type TerminalEffectOutcome =
  | { readonly status: "succeeded"; readonly outcomeCode: "succeeded"; readonly lastError: null }
  | {
      readonly status: "failed";
      readonly outcomeCode: "failed" | "denied" | "unreadable";
      readonly lastError: string;
    }
  | {
      readonly status: "cancelled";
      readonly outcomeCode: "cancelled" | "denied" | "unknown_native_effect";
      readonly lastError: string | null;
      readonly clearLeaseExpiry?: true;
    };

// The startup barrier can cancel unstarted work, but cannot resolve a lost native attempt.
type BarrierCancellation = {
  readonly status: "cancelled";
  readonly outcomeCode: "startup-barrier";
  readonly lastError: string;
  readonly unknownError: string;
};

type Requeue = {
  readonly status: "pending";
  readonly availableAt: string;
  // A Room recovery retry keeps the earlier diagnostic.
  readonly lastError?: string;
};

// Callers own the evidence, surrounding transaction and wakeups. The outbox owns state writes.
export const transitionEffectInTx = Effect.fn("EffectOutbox.transitionInTx")(function* (
  sql: SqlClient.SqlClient,
  match: Fragment,
  outcome: TerminalEffectOutcome | BarrierCancellation | Requeue,
  options?: { readonly at: string; readonly discardIds?: true },
) {
  const now = options?.at ?? DateTime.formatIso(yield* DateTime.now);
  let fields: Fragment;
  if (outcome.status === "pending") {
    fields = sql`outcome_code = NULL, completed_at = NULL, lease_expires_at = NULL, available_at = ${outcome.availableAt}
      ${outcome.lastError === undefined ? sql`` : sql`, last_error = ${outcome.lastError}`}`;
  } else if (outcome.outcomeCode === "startup-barrier") {
    const possiblyRan = sql`(attempt_count > 0 OR status = 'running')
      AND effect_type IN ${sql.in(RECONCILE_BEFORE_RETRY_EFFECT_TYPES)}`;
    fields = sql`completed_at = ${now}, lease_expires_at = NULL,
      outcome_code = CASE WHEN ${possiblyRan} THEN 'unknown_native_effect' ELSE 'cancelled' END,
      last_error = CASE WHEN ${possiblyRan} THEN ${outcome.unknownError} ELSE ${outcome.lastError} END`;
  } else {
    fields = sql`completed_at = ${now}, outcome_code = ${outcome.outcomeCode},
      last_error = ${outcome.lastError}
      ${outcome.status === "cancelled" && outcome.clearLeaseExpiry ? sql`, lease_expires_at = NULL` : sql``}`;
  }
  return yield* sql<{ readonly effect_id: string }>`
    UPDATE exodus_effect_outbox AS effect
    SET status = ${outcome.status}, lease_owner = NULL, updated_at = ${now}, ${fields}
    WHERE ${match}
    ${options?.discardIds === true ? sql`` : sql`RETURNING effect_id`}
  `;
});
