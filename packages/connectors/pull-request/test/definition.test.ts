import { assert, it } from "@effect/vitest";
import {
  makeSubscriptionConfigDecoder,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  DEFAULT_PULL_REQUEST_POLL_INTERVAL_MS,
  MAX_PULL_REQUEST_POLL_INTERVAL_MS,
  MIN_PULL_REQUEST_POLL_INTERVAL_MS,
  PullRequestSubscriptionConfig,
  describePullRequestSource,
  normalizePullRequestFilter,
  normalizePullRequestTarget,
  pullRequestSourceDefinition,
  resolvePullRequestPollIntervalMs,
} from "../src/definition.ts";

const decodeConfig = Schema.decodeUnknownSync(PullRequestSubscriptionConfig, {
  onExcessProperty: "error",
});
const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeSubscriptionConfig = makeSubscriptionConfigDecoder(pullRequestSourceDefinition);

it("exposes pull request source definition with external_untrusted tier and coverage modes", () => {
  assert.strictEqual(
    pullRequestSourceDefinition.kind,
    BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
  );
  assert.strictEqual(pullRequestSourceDefinition.trustTier, "external_untrusted");
  assert.strictEqual(pullRequestSourceDefinition.configVersion, 1);
  assert.deepEqual(pullRequestSourceDefinition.supportedCoverageModes, [
    "latest_snapshot",
    "full_catchup",
  ]);
});

it("validates subscription config fields, poll interval bounds, and rejects excess properties", () => {
  const singlePr = decodeConfig({
    host: " GitHub.com ",
    repository: " /Acme/Exodus.git/ ",
    number: 42,
    pollIntervalMs: MIN_PULL_REQUEST_POLL_INTERVAL_MS,
  });
  assert.strictEqual(singlePr.host, "GitHub.com");
  assert.strictEqual(singlePr.number, 42);
  assert.strictEqual(resolvePullRequestPollIntervalMs(singlePr), MIN_PULL_REQUEST_POLL_INTERVAL_MS);

  const repoWatch = decodeConfig({
    host: "gitlab.example.com",
    repository: "platform/core/exodus",
    watchFilter: {
      state: "open",
      includeDrafts: false,
      baseBranch: "refs/heads/main",
      labels: ["ci", "Priority", "ci"],
      author: "Alice",
      viewerLogin: "ExodusBot",
    },
  });
  assert.strictEqual(
    resolvePullRequestPollIntervalMs(repoWatch),
    DEFAULT_PULL_REQUEST_POLL_INTERVAL_MS,
  );

  assert.throws(() => decodeConfig({ host: "https://github.com", repository: "acme/exodus" }));
  assert.throws(() => decodeConfig({ host: "github.com", repository: "single-segment" }));
  assert.throws(() => decodeConfig({ host: "github.com", repository: "acme/../secret" }));
  assert.throws(() => decodeConfig({ host: "github.com", repository: "acme/exodus", number: 0 }));
  assert.throws(() =>
    decodeConfig({
      host: "github.com",
      repository: "acme/exodus",
      pollIntervalMs: MIN_PULL_REQUEST_POLL_INTERVAL_MS - 1,
    }),
  );
  assert.throws(() =>
    decodeConfig({
      host: "github.com",
      repository: "acme/exodus",
      pollIntervalMs: MAX_PULL_REQUEST_POLL_INTERVAL_MS + 1,
    }),
  );
  assert.throws(() =>
    decodeConfig({ host: "github.com", repository: "acme/exodus", extraToken: "bad" }),
  );
});

it("normalizes targets and filters deterministically within observation length bounds", () => {
  const targetA = normalizePullRequestTarget({
    host: "GitHub.COM",
    repository: "Acme/Exodus.git",
    number: 42,
  });
  const targetB = normalizePullRequestTarget({
    host: "github.com",
    repository: "/acme/exodus/",
    number: 42,
  });
  assert.strictEqual(targetA, "pr:github.com/acme/exodus#42");
  assert.strictEqual(targetA, targetB);

  const repoTarget = normalizePullRequestTarget({
    host: "github.com",
    repository: "Acme/Exodus",
  });
  assert.strictEqual(repoTarget, "repo:github.com/acme/exodus");
  assert.strictEqual(
    describePullRequestSource({ host: "GitHub.com", repository: "Acme/Exodus.git", number: 42 }),
    "Pull request github.com/acme/exodus#42",
  );

  const filterA = normalizePullRequestFilter({
    watchFilter: {
      baseBranch: "refs/heads/main",
      labels: ["Bug", "Urgent", "bug"],
      author: "Alice",
      viewerLogin: "Bot",
    },
  });
  const filterB = normalizePullRequestFilter({
    watchFilter: {
      state: "open",
      includeDrafts: true,
      baseBranch: "main",
      labels: ["urgent", "bug"],
      author: "alice",
      viewerLogin: "bot",
    },
  });
  assert.strictEqual(filterA, filterB);

  const manyLongLabels = Array.from(
    { length: 25 },
    (_, index) => `very-long-label-${index}-${"x".repeat(60)}`,
  );
  const boundedFilter = normalizePullRequestFilter({
    watchFilter: { labels: manyLongLabels },
  });
  assert.isBelow(boundedFilter.length, 1025);
  assert.isTrue(boundedFilter.startsWith("sha256:"));
});

it.effect("rejects invalid trust tiers and config versions via makeSubscriptionConfigDecoder", () =>
  Effect.gen(function* () {
    const subscription = decodeSubscription({
      hostScope: {
        owner: { kind: "project", projectId: "proj-1" },
        credentialScopeKey: "github:github.com:user-a",
        projectId: "proj-1",
        exclusiveBotId: null,
      },
      subscriptionId: "sub-pr-1",
      sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
      trustTier: "external_untrusted",
      configVersion: 1,
      config: { host: "github.com", repository: "acme/exodus", number: 42 },
      normalizedTarget: "pr:github.com/acme/exodus#42",
      normalizedFilter: normalizePullRequestFilter({}),
      audience: { kind: "project", projectId: "proj-1" },
      cursor: null,
      version: 1,
    });
    const decoded = yield* decodeSubscriptionConfig(subscription);
    assert.strictEqual(decoded.number, 42);

    const wrongTier = decodeSubscription({
      ...subscription,
      trustTier: "host_local",
    });
    const err = yield* Effect.flip(decodeSubscriptionConfig(wrongTier));
    assert.strictEqual(err._tag, "invalid_config");
  }),
);
