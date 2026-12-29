import { assert, it } from "@effect/vitest";
import { ObservationSubscription } from "@exodus/contracts/observation";
import {
  encodeRegistryConfig,
  readRegistryConfig,
} from "@exodus/shared/observation/registryConfig";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  DuplicateObservationSourceKindError,
  EnvironmentSourceRegistry,
  ObservationCoverageInterval,
  ObservationCoverageMode,
  ObservationCursor,
  ObservationHistoryGap,
  ObservationSourceKind,
  SourceTrustTier,
  defineEnvironmentSource,
  defineRegistrySource,
  isObservationSourceKind,
  layerEmpty,
  layerFromDefinitions,
  makeEnvironmentSourceRegistry,
  parseObservationSourceKind,
} from "../src/source.ts";

const T0 = "2026-11-26T00:00:00.000Z";
const T1 = "2026-11-26T01:00:00.000Z";
const T2 = "2026-11-26T02:00:00.000Z";

const decodeSourceKind = Schema.decodeUnknownSync(ObservationSourceKind);
const decodeTrustTier = Schema.decodeUnknownSync(SourceTrustTier);
const decodeCoverageMode = Schema.decodeUnknownSync(ObservationCoverageMode);
const decodeGap = Schema.decodeUnknownSync(ObservationHistoryGap, { onExcessProperty: "error" });
const decodeCursor = Schema.decodeUnknownSync(ObservationCursor, { onExcessProperty: "error" });
const decodeInterval = Schema.decodeUnknownSync(ObservationCoverageInterval, {
  onExcessProperty: "error",
});

const WebhookConfig = Schema.Struct({
  endpointId: Schema.String,
  branch: Schema.String,
});

const HostPerceptionConfig = Schema.Struct({
  domain: Schema.Literals(["memory", "cgroup"]),
});

const webhookDefinition = defineEnvironmentSource({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
  trustTier: "external_untrusted",
  configVersion: 1,
  configSchema: WebhookConfig,
  supportedCoverageModes: ["push_stream"],
  normalizeTarget: (config) => `webhook:${config.endpointId}`,
  normalizeFilter: (config) => `branch=${config.branch}`,
  describeSource: (config) => `Webhook ${config.endpointId}`,
});

const hostPerceptionDefinition = defineEnvironmentSource({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.hostPerception,
  trustTier: "host_local",
  configVersion: 1,
  configSchema: HostPerceptionConfig,
  supportedCoverageModes: ["latest_snapshot", "push_stream"],
  normalizeTarget: (config) => `host:${config.domain}`,
  normalizeFilter: () => "*",
});

const thirdPartyDefinition = defineEnvironmentSource({
  kind: ObservationSourceKind.make("acme.calendar-sync"),
  trustTier: "external_untrusted",
  configVersion: 2,
  configSchema: Schema.Struct({ calendarId: Schema.String }),
  supportedCoverageModes: ["full_catchup", "latest_snapshot"],
  normalizeTarget: (config) => `calendar:${config.calendarId}`,
  normalizeFilter: () => "all",
});

const decodeSubscription = Schema.decodeSync(ObservationSubscription);

it("binds public text fields identically across catalog, schema and input order", () => {
  const definition = defineRegistrySource({
    kind: ObservationSourceKind.make("acme.releases"),
    trustTier: "external_untrusted",
    configVersion: 3,
    configSchema: Schema.Struct({ url: Schema.String, channel: Schema.String }),
    supportedCoverageModes: ["latest_snapshot"],
  });
  const url = "https://example.org/releases.json";
  const wire = encodeRegistryConfig({ channel: "beta", url }, 3);
  assert.deepStrictEqual(encodeRegistryConfig({ url, channel: "beta" }, 3), wire);
  const subscription = decodeSubscription({
    ...wire,
    subscriptionId: "releases",
    sourceKind: definition.kind,
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: 7,
    createdAt: T0,
    updatedAt: T1,
  });
  const config = definition.readConfig(subscription);
  assert(config);
  assert.equal(definition.normalizeTarget(config), url);
  assert.equal(definition.normalizeFilter(config), wire.filterDigest);
  assert.isUndefined(definition.readConfig({ ...subscription, targetKey: "other" }));
  assert.isUndefined(
    definition.readConfig({
      ...subscription,
      ...encodeRegistryConfig({ url, channel: "beta", extra: "value" }, 3),
    }),
  );
  const fields = { project: "example", branch: "main" };
  const fallback = encodeRegistryConfig(fields, 3);
  assert.deepStrictEqual(fallback, encodeRegistryConfig({ branch: "main", project: "example" }, 3));
  assert.deepStrictEqual(readRegistryConfig(fallback)?.values, fields);
});

it("accepts built-in and third-party namespaced source kinds and rejects malformed strings", () => {
  const validKinds = [
    BUILTIN_OBSERVATION_SOURCE_KINDS.schedule,
    BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
    BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
    BUILTIN_OBSERVATION_SOURCE_KINDS.issue,
    BUILTIN_OBSERVATION_SOURCE_KINDS.hostPerception,
    BUILTIN_OBSERVATION_SOURCE_KINDS.workflow,
    "vendor.source-name",
    "acme.ci-events-2",
    "a.b",
  ];
  for (const kind of validKinds) {
    assert.strictEqual(decodeSourceKind(kind), kind);
    assert.strictEqual(parseObservationSourceKind(kind), kind);
    assert.isTrue(isObservationSourceKind(kind));
  }

  const invalidKinds = [
    "",
    "schedule",
    "webhook",
    ".webhook",
    "builtin.",
    "builtin..webhook",
    "Builtin.webhook",
    "builtin.Webhook",
    "builtin.pull_request",
    "1vendor.source",
    "vendor.source-",
    "vendor-.source",
    "vendor.-source",
    "vendor.source.extra",
    " builtin.webhook",
    "builtin.webhook ",
  ];
  for (const invalid of invalidKinds) {
    assert.isNull(parseObservationSourceKind(invalid));
    assert.isFalse(isObservationSourceKind(invalid));
    assert.throws(() => decodeSourceKind(invalid));
  }
});

it("separates external_untrusted connectors from host_local perception sources", () => {
  assert.strictEqual(decodeTrustTier("external_untrusted"), "external_untrusted");
  assert.strictEqual(decodeTrustTier("host_local"), "host_local");
  assert.throws(() => decodeTrustTier("trusted"));
  assert.throws(() => decodeTrustTier("internal"));

  assert.strictEqual(webhookDefinition.trustTier, "external_untrusted");
  assert.strictEqual(hostPerceptionDefinition.trustTier, "host_local");
});

it("validates coverage modes, ordered cursor/interval bounds, and preserves history gaps", () => {
  assert.strictEqual(decodeCoverageMode("full_catchup"), "full_catchup");
  assert.strictEqual(decodeCoverageMode("latest_snapshot"), "latest_snapshot");
  assert.strictEqual(decodeCoverageMode("push_stream"), "push_stream");
  assert.throws(() => decodeCoverageMode("history_gap"));

  const gap = decodeGap({
    reason: "Provider retention window expired",
    gapFromAt: T0,
    gapThroughAt: T1,
    detectedAt: T2,
  });
  assert.strictEqual(gap.reason, "Provider retention window expired");
  assert.throws(() =>
    decodeGap({
      reason: "Reversed bounds",
      gapFromAt: T2,
      gapThroughAt: T0,
      detectedAt: T2,
    }),
  );
  assert.throws(() =>
    decodeGap({
      reason: "Extra field",
      gapFromAt: T0,
      gapThroughAt: T1,
      detectedAt: T2,
      unexpected: true,
    }),
  );

  const cursor = decodeCursor({
    subscriptionId: "sub-1",
    cursorToken: "tok-1",
    coverageMode: "latest_snapshot",
    coveredFromAt: T1,
    coveredThroughAt: T2,
    historyGap: gap,
    syncedAt: T2,
    version: 2,
  });
  assert.strictEqual(cursor.coverageMode, "latest_snapshot");
  assert.deepEqual(cursor.historyGap, gap);
  assert.throws(() =>
    decodeCursor({
      subscriptionId: "sub-1",
      cursorToken: null,
      coverageMode: "full_catchup",
      coveredFromAt: T2,
      coveredThroughAt: T0,
      historyGap: null,
      syncedAt: T2,
      version: 1,
    }),
  );
  assert.throws(() =>
    decodeCursor({
      subscriptionId: "sub-1",
      cursorToken: "tok-1",
      coverageMode: "full_catchup",
      coveredFromAt: T0,
      coveredThroughAt: T1,
      historyGap: null,
      syncedAt: T1,
      version: 1,
      sqlRowId: 99,
    }),
  );

  const interval = decodeInterval({
    subscriptionId: "sub-1",
    cursorVersion: 2,
    intervalOrdinal: 0,
    coverageMode: "latest_snapshot",
    coveredFromAt: T1,
    coveredThroughAt: T2,
    historyGap: gap,
    recordedAt: T2,
  });
  assert.strictEqual(interval.cursorVersion, 2);
  assert.throws(() =>
    decodeInterval({
      subscriptionId: "sub-1",
      cursorVersion: 2,
      intervalOrdinal: 0,
      coverageMode: "full_catchup",
      coveredFromAt: T2,
      coveredThroughAt: T1,
      historyGap: null,
      recordedAt: T2,
    }),
  );
});

it("maintains an immutable registry that rejects duplicate kinds and differentiates lookup vs execution", () => {
  const baseRegistry = makeEnvironmentSourceRegistry([webhookDefinition, hostPerceptionDefinition]);
  assert.deepEqual(
    baseRegistry.definitions.map((definition) => definition.kind),
    ["builtin.host-perception", "builtin.webhook"],
  );
  assert.isTrue(Object.isFrozen(baseRegistry.definitions));

  const extendedRegistry = baseRegistry.extend(thirdPartyDefinition);
  assert.isFalse(baseRegistry.has("acme.calendar-sync"));
  assert.isTrue(extendedRegistry.has("acme.calendar-sync"));

  const unknownLookup = extendedRegistry.lookup("legacy.retired-source");
  assert.deepEqual(unknownLookup, {
    kind: "unknown_source_kind",
    sourceKind: "legacy.retired-source",
  });

  assert.throws(
    () => makeEnvironmentSourceRegistry([webhookDefinition, webhookDefinition]),
    DuplicateObservationSourceKindError,
  );
});

it.effect(
  "provides EnvironmentSourceRegistry service with explicit unknown lookup and unsupported execution",
  () =>
    Effect.gen(function* () {
      const registry = yield* EnvironmentSourceRegistry;
      const found = yield* registry.lookup("builtin.webhook");
      assert.strictEqual(found.kind, "found");

      const unknown = yield* registry.lookup("thirdparty.uninstalled");
      assert.deepEqual(unknown, {
        kind: "unknown_source_kind",
        sourceKind: "thirdparty.uninstalled",
      });

      const execError = yield* Effect.flip(registry.requireForExecution("thirdparty.uninstalled"));
      assert.strictEqual(execError._tag, "unsupported");
      assert.strictEqual(execError.sourceKind, "thirdparty.uninstalled");
    }).pipe(Effect.provide(layerFromDefinitions([webhookDefinition, thirdPartyDefinition]))),
);

it.effect("rejects duplicate registrations in layerFromDefinitions and supports layerEmpty", () =>
  Effect.gen(function* () {
    const emptyRegistry = yield* EnvironmentSourceRegistry;
    assert.deepEqual(emptyRegistry.definitions, []);
    const execFailure = yield* Effect.flip(emptyRegistry.requireForExecution("builtin.webhook"));
    assert.strictEqual(execFailure._tag, "unsupported");

    const duplicateFailure = yield* Effect.flip(
      Effect.void.pipe(
        Effect.provide(layerFromDefinitions([webhookDefinition, webhookDefinition])),
      ),
    );
    assert.strictEqual(duplicateFailure._tag, "DuplicateObservationSourceKindError");
    assert.strictEqual(duplicateFailure.sourceKind, "builtin.webhook");
  }).pipe(Effect.provide(layerEmpty)),
);
