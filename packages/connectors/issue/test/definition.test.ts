import { assert, describe, it } from "@effect/vitest";
import {
  ObservationCollectBudget,
  ScopedObservationSubscription,
  makeSubscriptionConfigDecoder,
} from "@exodus/observation-core/collector";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  EnvironmentSourceRegistry,
  layerFromDefinitions,
  makeEnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ISSUE_DEFAULT_POLL_INTERVAL_SECONDS,
  IssueSubscriptionConfig,
  canonicalizeIssueFilter,
  describeIssueSource,
  issueSourceDefinition,
  normalizeIssueFilterDigest,
  normalizeIssueTarget,
  resolveIssuePollIntervalMs,
} from "../src/definition.ts";

const decodeConfig = Schema.decodeUnknownSync(IssueSubscriptionConfig, {
  onExcessProperty: "error",
});
const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeBudget = Schema.decodeUnknownSync(ObservationCollectBudget, {
  onExcessProperty: "error",
});

const baseSubscription = {
  hostScope: {
    owner: { kind: "project", projectId: "proj-issues" },
    credentialScopeKey: "github:github.com:user-a",
    projectId: "proj-issues",
    exclusiveBotId: null,
  },
  subscriptionId: "sub-issue-1",
  sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.issue,
  trustTier: "external_untrusted",
  configVersion: 1,
  config: {
    tracker: "github",
    host: "GitHub.com",
    scope: "acme/exodus",
    issueKey: "42",
    label: "Tracked issue 42",
    filters: {
      state: "open",
      labels: ["bug", "triage"],
      assignees: ["alice"],
    },
    pollIntervalSeconds: 120,
  },
  normalizedTarget: "issue:github:github.com:acme/exodus#42",
  normalizedFilter: "issue:v1:placeholder",
  audience: { kind: "project", projectId: "proj-issues" },
  cursor: null,
  version: 1,
} as const;

describe("issueSourceDefinition", () => {
  it("declares external_untrusted builtin.issue metadata and registers cleanly", () => {
    assert.strictEqual(issueSourceDefinition.kind, "builtin.issue");
    assert.strictEqual(issueSourceDefinition.trustTier, "external_untrusted");
    assert.strictEqual(issueSourceDefinition.configVersion, 1);
    assert.deepEqual(issueSourceDefinition.supportedCoverageModes, [
      "latest_snapshot",
      "full_catchup",
    ]);

    const registry = makeEnvironmentSourceRegistry([issueSourceDefinition]);
    const found = registry.lookup(BUILTIN_OBSERVATION_SOURCE_KINDS.issue);
    assert.strictEqual(found.kind, "found");
    if (found.kind === "found") {
      assert.strictEqual(found.definition, issueSourceDefinition);
    }
  });

  it.effect("resolves from EnvironmentSourceRegistry and decodes valid subscription configs", () =>
    Effect.gen(function* () {
      const registry = yield* EnvironmentSourceRegistry;
      const definition = yield* registry.requireForExecution(
        BUILTIN_OBSERVATION_SOURCE_KINDS.issue,
      );
      assert.strictEqual(definition.trustTier, "external_untrusted");

      const decodeSubConfig = makeSubscriptionConfigDecoder(issueSourceDefinition);
      const subscription = decodeSubscription(baseSubscription);
      const parsed = yield* decodeSubConfig(subscription);
      assert.strictEqual(parsed.tracker, "github");
      assert.strictEqual(
        issueSourceDefinition.normalizeTarget(parsed),
        "issue:github:github.com:acme/exodus#42",
      );
      assert.strictEqual(issueSourceDefinition.describeSource?.(parsed), "Tracked issue 42");
      assert.strictEqual(resolveIssuePollIntervalMs(parsed), 120_000);

      const budget = decodeBudget({ maxFacts: 25, timeoutMs: 5_000 });
      assert.strictEqual(budget.maxFacts, 25);
    }).pipe(Effect.provide(layerFromDefinitions([issueSourceDefinition]))),
  );

  it("normalizes targets, descriptions, and canonical filter digests deterministically", () => {
    const scopeConfig = decodeConfig({
      tracker: "linear",
      scope: "  ENG  ",
      filters: {
        labels: ["urgent", "backend", "urgent"],
        assignees: ["bob", "alice", "bob"],
        stateNames: ["In Progress", "Todo"],
      },
    });
    const reorderedScopeConfig = decodeConfig({
      tracker: "linear",
      scope: "ENG",
      label: "Custom display label",
      pollIntervalSeconds: ISSUE_DEFAULT_POLL_INTERVAL_SECONDS,
      filters: {
        state: "all",
        labels: ["backend", "urgent"],
        assignees: ["alice", "bob"],
        stateNames: ["Todo", "In Progress"],
      },
    });

    assert.strictEqual(normalizeIssueTarget(scopeConfig), "issue:linear:default:ENG");
    assert.strictEqual(describeIssueSource(scopeConfig), "linear ENG");
    assert.strictEqual(describeIssueSource(reorderedScopeConfig), "Custom display label");
    assert.strictEqual(resolveIssuePollIntervalMs(scopeConfig), 300_000);
    assert.deepEqual(canonicalizeIssueFilter(scopeConfig), {
      state: "all",
      stateNames: ["In Progress", "Todo"],
      labels: ["backend", "urgent"],
      assignees: ["alice", "bob"],
      pollIntervalSeconds: ISSUE_DEFAULT_POLL_INTERVAL_SECONDS,
    });

    const firstDigest = normalizeIssueFilterDigest(scopeConfig);
    const secondDigest = normalizeIssueFilterDigest(reorderedScopeConfig);
    assert.strictEqual(firstDigest, secondDigest);
    assert.isBelow(firstDigest.length, 1024);

    const omittedFilters = decodeConfig({ tracker: "github", scope: "acme/exodus" });
    const emptyFilters = decodeConfig({
      tracker: "github",
      scope: "acme/exodus",
      filters: { labels: [], assignees: [], stateNames: [] },
    });
    assert.strictEqual(
      normalizeIssueFilterDigest(omittedFilters),
      normalizeIssueFilterDigest(emptyFilters),
    );

    const changedFilters = decodeConfig({
      tracker: "github",
      scope: "acme/exodus",
      filters: { state: "open" },
    });
    assert.notStrictEqual(
      normalizeIssueFilterDigest(omittedFilters),
      normalizeIssueFilterDigest(changedFilters),
    );
  });

  it("rejects embedded secrets, invalid poll bounds, oversized filters, and malformed tracker keys", () => {
    assert.throws(() =>
      decodeConfig({
        tracker: "github",
        scope: "acme/exodus",
        token: "secret-must-not-live-in-config",
      }),
    );
    assert.throws(() =>
      decodeConfig({
        tracker: "github",
        scope: "acme/exodus",
        pollIntervalSeconds: 29,
      }),
    );
    assert.throws(() =>
      decodeConfig({
        tracker: "github",
        scope: "acme/exodus",
        pollIntervalSeconds: 86_401,
      }),
    );
    assert.throws(() =>
      decodeConfig({
        tracker: "GitHub",
        scope: "acme/exodus",
      }),
    );
    assert.throws(() =>
      decodeConfig({
        tracker: "github",
        scope: "   ",
      }),
    );
    assert.throws(() =>
      decodeConfig({
        tracker: "github",
        scope: "acme/exodus",
        filters: {
          labels: Array.from({ length: 33 }, (_, idx) => `label-${idx}`),
        },
      }),
    );
    assert.throws(() =>
      decodeConfig({
        tracker: "github",
        scope: "acme/exodus",
        filters: {
          stateNames: Array.from({ length: 17 }, (_, idx) => `state-${idx}`),
        },
      }),
    );
  });
});
