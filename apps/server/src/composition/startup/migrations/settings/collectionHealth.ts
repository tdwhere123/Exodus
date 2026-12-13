// Failed polls have no ledger cursor. Preserve their outcome separately from immutable coverage.
export const collectionHealthDdl = [
  `CREATE TABLE exodus_external_collection_health (
    subscription_id TEXT PRIMARY KEY REFERENCES exodus_observation_subscriptions(subscription_id) ON DELETE CASCADE,
    collection_generation INTEGER NOT NULL CHECK (collection_generation >= 1),
    account_generation INTEGER NOT NULL CHECK (account_generation >= 1),
    last_success_at TEXT,
    last_failure_at TEXT,
    failure TEXT CHECK (failure IN ('auth_failed','rate_limited','unavailable')),
    CHECK (last_success_at IS NOT NULL OR (failure IS NOT NULL AND last_failure_at IS NOT NULL)),
    CHECK (failure IS NULL OR last_failure_at IS NOT NULL)
  ) STRICT`,
] as const;
