import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  NormalizedObservationFactInput,
  ObservationCollectBudget,
  ObservationCollectorError,
  ObservationCorrelationHint,
  ObservationFactBatch,
  ScopedObservationSubscription,
  defineObservationCollectorDriver,
  makeSubscriptionConfigDecoder,
} from "../src/collector.ts";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  ObservationSourceKind,
  defineEnvironmentSource,
} from "../src/source.ts";

const T0 = "2026-11-26T00:00:00.000Z";
const T1 = "2026-11-26T00:05:00.000Z";

const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeBudget = Schema.decodeUnknownSync(ObservationCollectBudget, {
  onExcessProperty: "error",
});
const decodeCorrelationHint = Schema.decodeUnknownSync(ObservationCorrelationHint, {
  onExcessProperty: "error",
});
const decodeFactInput = Schema.decodeUnknownSync(NormalizedObservationFactInput, {
  onExcessProperty: "error",
});
const decodeBatch = Schema.decodeUnknownSync(ObservationFactBatch, {
  onExcessProperty: "error",
});
const decodeCollectorError = Schema.decodeUnknownSync(ObservationCollectorError, {
  onExcessProperty: "error",
});

const PullRequestConfig = Schema.Struct({
  repository: Schema.String,
  includeDrafts: Schema.Boolean,
});

const pullRequestSource = defineEnvironmentSource({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
  trustTier: "external_untrusted",
  configVersion: 1,
  configSchema: PullRequestConfig,
  supportedCoverageModes: ["full_catchup", "latest_snapshot"],
  normalizeTarget: (config) => `repo:${config.repository.toLowerCase()}`,
  normalizeFilter: (config) => `drafts=${String(config.includeDrafts)}`,
});

const baseSubscriptionInput = {
  hostScope: {
    owner: { kind: "project", projectId: "proj-1" },
    credentialScopeKey: "github:github.com:user-a",
    projectId: "proj-1",
    exclusiveBotId: null,
  },
  subscriptionId: "sub-pr-1",
  sourceKind: "builtin.pull-request",
  trustTier: "external_untrusted",
  configVersion: 1,
  config: { repository: "acme/exodus", includeDrafts: false },
  normalizedTarget: "repo:acme/exodus",
  normalizedFilter: "drafts=false",
  audience: { kind: "project", projectId: "proj-1" },
  cursor: null,
  version: 1,
} as const;

it("decodes host-scoped subscriptions and enforces owner/excess-property boundaries", () => {
  const subscription = decodeSubscription(baseSubscriptionInput);
  assert.strictEqual(subscription.trustTier, "external_untrusted");
  assert.strictEqual(subscription.hostScope.projectId, "proj-1");

  assert.throws(() =>
    decodeSubscription({
      ...baseSubscriptionInput,
      hostScope: {
        ...baseSubscriptionInput.hostScope,
        projectId: "proj-other",
      },
    }),
  );

  assert.throws(() =>
    decodeSubscription({
      ...baseSubscriptionInput,
      cursor: {
        subscriptionId: "sub-other",
        cursorToken: "tok-1",
        coverageMode: "full_catchup",
        coveredFromAt: T0,
        coveredThroughAt: T1,
        historyGap: null,
        syncedAt: T1,
        version: 1,
      },
    }),
  );

  assert.throws(() =>
    decodeSubscription({
      ...baseSubscriptionInput,
      audience: { kind: "project", projectId: "proj-1", extraPrivilege: true },
    }),
  );

  assert.throws(() =>
    decodeSubscription({
      ...baseSubscriptionInput,
      extraField: "disallowed",
    }),
  );
});

it("enforces non-authorizing correlation hints and rejects excess properties", () => {
  const explicitHint = decodeCorrelationHint({
    targetKind: "pull_request",
    targetId: "acme/exodus#42",
    authorizing: false,
    hintReason: "Matched PR title reference",
  });
  assert.strictEqual(explicitHint.authorizing, false);

  const defaultedHint = decodeCorrelationHint({
    targetKind: "project",
    targetId: "proj-1",
  });
  assert.strictEqual(defaultedHint.authorizing, false);

  assert.throws(() =>
    decodeCorrelationHint({
      targetKind: "project",
      targetId: "proj-1",
      authorizing: true,
    }),
  );

  assert.throws(() =>
    decodeCorrelationHint({
      targetKind: "project",
      targetId: "proj-1",
      authorizing: false,
      grantAccess: true,
    }),
  );
});

it("validates fact inputs, baseline entityKey coupling, batches, budgets, and collector errors", () => {
  const fact = decodeFactInput({
    dedupeKey: "pr-42-updated-2026-11-26T00:00:00.000Z",
    occurredAt: T0,
    summary: "PR #42 opened",
    payload: { number: 42, action: "opened" },
    entityKey: "pr:acme/exodus#42",
    stateSnapshot: { state: "open", isDraft: false },
    correlationHints: [{ targetKind: "pull_request", targetId: "acme/exodus#42" }],
  });
  assert.strictEqual(fact.correlationHints?.[0]?.authorizing, false);

  assert.throws(() =>
    decodeFactInput({
      dedupeKey: "missing-entity-key",
      occurredAt: T0,
      summary: "Snapshot without entityKey",
      payload: {},
      stateSnapshot: { state: "open" },
    }),
  );

  assert.throws(() =>
    decodeFactInput({
      dedupeKey: "extra-prop",
      occurredAt: T0,
      summary: "Extra field",
      payload: {},
      rawAuthHeader: "Bearer secret",
    }),
  );

  const batch = decodeBatch({
    subscriptionId: "sub-pr-1",
    sourceKind: "builtin.pull-request",
    facts: [fact],
    nextCursor: {
      subscriptionId: "sub-pr-1",
      cursorToken: "cursor-2",
      coverageMode: "full_catchup",
      coveredFromAt: T0,
      coveredThroughAt: T1,
      historyGap: null,
      syncedAt: T1,
      version: 1,
    },
    coverageInterval: {
      subscriptionId: "sub-pr-1",
      cursorVersion: 1,
      intervalOrdinal: 0,
      coverageMode: "full_catchup",
      coveredFromAt: T0,
      coveredThroughAt: T1,
      historyGap: null,
      recordedAt: T1,
    },
    baselineSnapshot: {
      baselineId: "base-1",
      capturedAt: T1,
      replacesPriorBaseline: true,
      entities: [
        {
          entityKey: "pr:acme/exodus#42",
          state: { state: "open" },
          observedAt: T1,
        },
      ],
    },
  });
  assert.strictEqual(batch.facts.length, 1);

  assert.throws(() =>
    decodeBatch({
      ...batch,
      coverageInterval: {
        ...batch.coverageInterval,
        cursorVersion: 2,
      },
    }),
  );

  assert.throws(() =>
    decodeBatch({
      ...batch,
      unknownEnvelopeField: 123,
    }),
  );

  const budget = decodeBudget({
    maxFacts: 50,
    timeoutMs: 10_000,
    rateLimitHint: { remainingRequests: 400, minIntervalMs: 1000 },
  });
  assert.strictEqual(budget.maxFacts, 50);
  assert.throws(() => decodeBudget({ maxFacts: 0, timeoutMs: 1000 }));
  assert.throws(() => decodeBudget({ maxFacts: 10, timeoutMs: 1000, extra: true }));

  assert.strictEqual(
    decodeCollectorError({
      _tag: "rate_limited",
      sourceKind: "builtin.pull-request",
      retryAfterMs: 5000,
    })._tag,
    "rate_limited",
  );
  assert.strictEqual(
    decodeCollectorError({ _tag: "auth_failed", sourceKind: "builtin.pull-request" })._tag,
    "auth_failed",
  );
  assert.strictEqual(
    decodeCollectorError({ _tag: "transient_unavailable", sourceKind: "builtin.pull-request" })
      ._tag,
    "transient_unavailable",
  );
  assert.strictEqual(
    decodeCollectorError({
      _tag: "invalid_config",
      sourceKind: "builtin.pull-request",
      configVersion: 1,
      field: "repository",
    })._tag,
    "invalid_config",
  );
  assert.strictEqual(
    decodeCollectorError({
      _tag: "unsupported_source_kind",
      sourceKind: "vendor.unknown",
    })._tag,
    "unsupported_source_kind",
  );
  assert.throws(() =>
    decodeCollectorError({
      _tag: "rate_limited",
      sourceKind: "builtin.pull-request",
      rawToken: "secret",
    }),
  );
});

it.effect("validates driver config decoding and executes ObservationCollectorDriver", () =>
  Effect.gen(function* () {
    const decodePrConfig = makeSubscriptionConfigDecoder(pullRequestSource);
    const driver = defineObservationCollectorDriver({
      definition: pullRequestSource,
      collect: (subscription, cursor, budget) =>
        Effect.gen(function* () {
          const config = yield* decodePrConfig(subscription);
          return decodeBatch({
            subscriptionId: subscription.subscriptionId,
            sourceKind: subscription.sourceKind,
            facts: [
              {
                dedupeKey: `${config.repository}:${budget.maxFacts}`,
                occurredAt: T0,
                summary: `Synced ${config.repository}`,
                payload: { repository: config.repository },
              },
            ],
            nextCursor: {
              subscriptionId: subscription.subscriptionId,
              cursorToken: cursor === null ? "c1" : "c2",
              coverageMode: "full_catchup",
              coveredFromAt: T0,
              coveredThroughAt: T1,
              historyGap: null,
              syncedAt: T1,
              version: cursor === null ? 1 : cursor.version + 1,
            },
            coverageInterval: {
              subscriptionId: subscription.subscriptionId,
              cursorVersion: cursor === null ? 1 : cursor.version + 1,
              intervalOrdinal: 0,
              coverageMode: "full_catchup",
              coveredFromAt: T0,
              coveredThroughAt: T1,
              historyGap: null,
              recordedAt: T1,
            },
          });
        }),
    });

    const subscription = decodeSubscription(baseSubscriptionInput);
    const budget = decodeBudget({ maxFacts: 25, timeoutMs: 5000 });
    const batch = yield* driver.collect(subscription, null, budget);
    assert.strictEqual(batch.facts[0]?.dedupeKey, "acme/exodus:25");

    const mismatchedKind = decodeSubscription({
      ...baseSubscriptionInput,
      sourceKind: ObservationSourceKind.make("vendor.other"),
    });
    const unsupportedError = yield* Effect.flip(driver.collect(mismatchedKind, null, budget));
    assert.strictEqual(unsupportedError._tag, "unsupported_source_kind");

    const invalidConfigSub = decodeSubscription({
      ...baseSubscriptionInput,
      config: { repository: 42 },
    });
    const invalidConfigError = yield* Effect.flip(driver.collect(invalidConfigSub, null, budget));
    if (invalidConfigError._tag !== "invalid_config") {
      assert.fail(`Expected invalid_config, got ${invalidConfigError._tag}`);
    }
    assert.strictEqual(invalidConfigError.field, "config");
  }),
);
