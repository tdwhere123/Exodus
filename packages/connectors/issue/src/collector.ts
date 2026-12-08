import {
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
  EntityVersion,
  Revision,
  type ProjectId,
  type ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import type { IssueListState, IssueTrackerKind } from "@exodus/contracts/workspace";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  ObservationCollectorError,
  ObservationFactBatch,
  defineObservationCollectorDriver,
  makeSubscriptionConfigDecoder,
  type NormalizedObservationFactInput,
  type ObservationBaselineEntitySnapshot,
  type ObservationCollectBudget,
  type ObservationCollectorDriver,
  type ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  ObservationHistoryGap,
  type ObservationCursor,
} from "@exodus/observation-core/source";
import { copySorted } from "@exodus/shared/Array";
import { truncate } from "@exodus/shared/String";
import type { IssueTrackerError } from "@exodus/source-control-core/server/IssueTracker";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  computeIssueBaselineId,
  encodeIssueCursorToken,
  mergeIssueBaselineSnapshots,
  parseIssueCursorEnvelope,
  resolveIssueBaselineMap,
} from "./cursorState.ts";
import {
  canonicalizeIssueFilter,
  issueSourceDefinition,
  normalizeIssueHost,
  type IssueSubscriptionConfig,
} from "./definition.ts";
import { buildIssueEntityKey, planIssueObservationFacts } from "./planner.ts";
import { canonicalizeIssueSnapshot, type IssueObservedSnapshot } from "./snapshot.ts";

const strictTaggedStruct = <const Tag extends string, Fields extends Schema.Struct.Fields>(
  tag: Tag,
  fields: Fields,
) => Schema.TaggedStruct(tag, fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const IssueObservationReadPortError = Schema.Union([
  strictTaggedStruct("rate_limited", {
    retryAfterMs: Schema.optionalKey(NonNegativeInt),
    retryAt: Schema.optionalKey(ObservationInstant),
  }),
  strictTaggedStruct("auth_failed", {
    reason: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  }),
  strictTaggedStruct("transient_unavailable", {
    retryAfterMs: Schema.optionalKey(NonNegativeInt),
  }),
  strictTaggedStruct("invalid_config", {
    field: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  }),
]);
export type IssueObservationReadPortError = typeof IssueObservationReadPortError.Type;

export type IssueObservationReadError = IssueTrackerError | IssueObservationReadPortError;

export interface IssueObservationReadTarget {
  readonly subscriptionId: ObservationSubscriptionId;
  readonly tracker: IssueTrackerKind;
  readonly host: string | null;
  readonly scope: string;
  readonly issueKey: string | null;
  readonly filters: {
    readonly state: IssueListState;
    readonly stateNames: ReadonlyArray<string>;
    readonly labels: ReadonlyArray<string>;
    readonly assignees: ReadonlyArray<string>;
  };
  readonly credentialScopeKey: string;
  readonly projectId: ProjectId | null;
}

export interface IssueObservationReadResult {
  readonly snapshots: ReadonlyArray<IssueObservedSnapshot>;
  readonly coverageMode: "latest_snapshot" | "full_catchup";
  readonly coveredFromAt?: ObservationInstant | null | undefined;
  readonly coveredThroughAt?: ObservationInstant | null | undefined;
  readonly nextCursorToken?: string | null | undefined;
  readonly historyGap?: ObservationHistoryGap | null | undefined;
  readonly truncated?: boolean | undefined;
  readonly truncationReason?: string | undefined;
}

export interface IssueObservationReadPort {
  readonly readIssueSnapshot: (
    target: IssueObservationReadTarget,
    cursor: ObservationCursor | null,
    budget: ObservationCollectBudget,
  ) => Effect.Effect<IssueObservationReadResult, IssueObservationReadError>;
}

const decodeSubscriptionConfig = makeSubscriptionConfigDecoder(issueSourceDefinition);
const decodeFactBatch = Schema.decodeUnknownSync(ObservationFactBatch, {
  onExcessProperty: "error",
});
const decodeCollectorError = Schema.decodeUnknownSync(ObservationCollectorError, {
  onExcessProperty: "error",
});
const decodeInstantOption = Schema.decodeUnknownOption(ObservationInstant);
const decodeHistoryGapOption = Schema.decodeUnknownOption(ObservationHistoryGap, {
  onExcessProperty: "error",
});

function buildReadTarget(
  subscription: ScopedObservationSubscription,
  config: IssueSubscriptionConfig,
): IssueObservationReadTarget {
  const filter = canonicalizeIssueFilter(config);
  return {
    subscriptionId: subscription.subscriptionId,
    tracker: config.tracker,
    host: normalizeIssueHost(config.host),
    scope: config.scope.trim(),
    issueKey: config.issueKey === undefined ? null : config.issueKey.trim(),
    filters: {
      state: filter.state,
      stateNames: filter.stateNames,
      labels: filter.labels,
      assignees: filter.assignees,
    },
    credentialScopeKey: subscription.hostScope.credentialScopeKey,
    projectId: subscription.hostScope.projectId,
  };
}

function retryAtToInstant(retryAtMs: number | undefined): ObservationInstant | undefined {
  if (retryAtMs === undefined || !Number.isFinite(retryAtMs)) return undefined;
  const parsed = DateTime.make(retryAtMs);
  if (Option.isNone(parsed)) return undefined;
  return Option.getOrUndefined(
    decodeInstantOption(DateTime.formatIso(DateTime.toUtc(parsed.value))),
  );
}

function mapIssueTrackerError(
  error: IssueTrackerError,
  target: Pick<IssueObservationReadTarget, "issueKey">,
  observedAtMs: number,
): ObservationCollectorError {
  const sourceKind = BUILTIN_OBSERVATION_SOURCE_KINDS.issue;
  switch (error.reason) {
    case "rate-limited": {
      const retryAt = retryAtToInstant(error.retryAt);
      const retryAfterMs =
        error.retryAt !== undefined && Number.isFinite(error.retryAt)
          ? Math.max(0, Math.round(error.retryAt - observedAtMs))
          : undefined;
      return decodeCollectorError({
        _tag: "rate_limited",
        sourceKind,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        ...(retryAt === undefined ? {} : { retryAt }),
      });
    }
    case "unauthenticated": {
      const trimmed = error.detail.trim();
      return decodeCollectorError({
        _tag: "auth_failed",
        sourceKind,
        ...(trimmed === "" ? {} : { reason: truncate(trimmed, 250) }),
      });
    }
    case "not-found":
      return decodeCollectorError({
        _tag: "invalid_config",
        sourceKind,
        configVersion: PositiveInt.make(issueSourceDefinition.configVersion),
        field: target.issueKey !== null ? "issueKey" : "scope",
      });
    case "missing-tool":
    case "failed":
      return decodeCollectorError({ _tag: "transient_unavailable", sourceKind });
  }
}

export function mapIssueReadErrorToCollectorError(
  error: IssueObservationReadError,
  target: Pick<IssueObservationReadTarget, "issueKey">,
  observedAtMs: number,
): ObservationCollectorError {
  if (error._tag === "IssueTrackerError") {
    return mapIssueTrackerError(error, target, observedAtMs);
  }
  const sourceKind = BUILTIN_OBSERVATION_SOURCE_KINDS.issue;
  switch (error._tag) {
    case "rate_limited":
      return decodeCollectorError({
        _tag: "rate_limited",
        sourceKind,
        ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
        ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
      });
    case "auth_failed":
      return decodeCollectorError({
        _tag: "auth_failed",
        sourceKind,
        ...(error.reason === undefined ? {} : { reason: error.reason }),
      });
    case "transient_unavailable":
      return decodeCollectorError({
        _tag: "transient_unavailable",
        sourceKind,
        ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
      });
    case "invalid_config":
      return decodeCollectorError({
        _tag: "invalid_config",
        sourceKind,
        configVersion: PositiveInt.make(issueSourceDefinition.configVersion),
        ...(error.field === undefined ? {} : { field: error.field }),
      });
  }
}

function collectOrderedSnapshots(
  snapshots: ReadonlyArray<IssueObservedSnapshot>,
  target: IssueObservationReadTarget,
): ReadonlyArray<{ readonly entityKey: string; readonly snapshot: IssueObservedSnapshot }> {
  const byEntityKey = new Map<string, IssueObservedSnapshot>();
  for (const raw of snapshots) {
    const canonical = canonicalizeIssueSnapshot(raw);
    const entityKey = buildIssueEntityKey(canonical.issueKey, target);
    const existing = byEntityKey.get(entityKey);
    if (existing === undefined || canonical.updatedAt >= existing.updatedAt) {
      byEntityKey.set(entityKey, canonical);
    }
  }
  return copySorted([...byEntityKey.entries()], ([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  ).map(([entityKey, snapshot]) => ({ entityKey, snapshot }));
}

function planBatchWithBudget(input: {
  readonly subscription: ScopedObservationSubscription;
  readonly target: IssueObservationReadTarget;
  readonly orderedSnapshots: ReadonlyArray<{
    readonly entityKey: string;
    readonly snapshot: IssueObservedSnapshot;
  }>;
  readonly priorMap: ReadonlyMap<string, IssueObservedSnapshot>;
  readonly baselineEstablished: boolean;
  readonly observedAt: ObservationInstant;
  readonly maxFacts: number;
}) {
  const facts: Array<NormalizedObservationFactInput> = [];
  const committedSnapshots: Array<IssueObservedSnapshot> = [];
  const entities: Array<ObservationBaselineEntitySnapshot> = [];
  let budgetGap: ObservationHistoryGap | null = null;
  let budgetExhausted = false;

  const commitEntity = (
    entityKey: string,
    state: IssueObservedSnapshot,
    observedAt: ObservationInstant,
  ) => {
    committedSnapshots.push(state);
    entities.push({ entityKey, state: state as unknown as Schema.Json, observedAt });
  };

  for (const { entityKey, snapshot } of input.orderedSnapshots) {
    const previous = input.priorMap.get(entityKey) ?? null;
    if (budgetExhausted) {
      if (previous !== null) commitEntity(entityKey, previous, previous.updatedAt);
      continue;
    }
    const plan = planIssueObservationFacts(previous, snapshot, input.observedAt, {
      entityKey,
      tracker: input.target.tracker,
      host: input.target.host,
      scope: input.target.scope,
      subscription: input.subscription,
      emitNewIssueFact: input.baselineEstablished && previous === null,
    });
    if (facts.length + plan.facts.length <= input.maxFacts) {
      facts.push(...plan.facts);
      commitEntity(entityKey, plan.baseline, input.observedAt);
      continue;
    }
    budgetExhausted = true;
    if (facts.length === 0) {
      facts.push(...plan.facts.slice(0, input.maxFacts));
      commitEntity(entityKey, plan.baseline, input.observedAt);
      budgetGap = Option.getOrNull(
        decodeHistoryGapOption({
          reason: `Fact budget (${input.maxFacts}) truncated transitions for ${entityKey}`,
          gapFromAt: previous?.updatedAt ?? input.observedAt,
          gapThroughAt: input.observedAt,
          detectedAt: input.observedAt,
        }),
      );
    } else if (previous !== null) {
      commitEntity(entityKey, previous, previous.updatedAt);
    }
  }
  return { facts, committedSnapshots, entities, budgetGap };
}

function resolveCoverageAndGap(input: {
  readonly readResult: IssueObservationReadResult;
  readonly priorCursor: ObservationCursor | null;
  readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
  readonly observedAt: ObservationInstant;
  readonly baselineOverflow: boolean;
  readonly budgetGap: ObservationHistoryGap | null;
}) {
  const rawThrough = input.readResult.coveredThroughAt ?? input.observedAt;
  const coveredThroughAt = rawThrough <= input.observedAt ? rawThrough : input.observedAt;
  let earliestFactAt: ObservationInstant | null = null;
  for (const fact of input.facts) {
    if (earliestFactAt === null || fact.occurredAt < earliestFactAt)
      earliestFactAt = fact.occurredAt;
  }
  const rawFrom =
    input.readResult.coveredFromAt ??
    input.priorCursor?.coveredThroughAt ??
    earliestFactAt ??
    coveredThroughAt;
  const coveredFromAt = rawFrom <= coveredThroughAt ? rawFrom : coveredThroughAt;
  const explicitGap =
    input.readResult.historyGap == null
      ? null
      : Option.getOrNull(decodeHistoryGapOption(input.readResult.historyGap));
  const reasons: string[] = [];
  if (input.readResult.truncated === true) {
    reasons.push(
      input.readResult.truncationReason?.trim() || "Issue result list was truncated",
    );
  }
  if (input.budgetGap !== null) reasons.push(input.budgetGap.reason);
  if (input.baselineOverflow) {
    reasons.push("Prior issue baseline exceeded inline cursor storage without truth query");
  }
  const rawGapFrom = input.priorCursor?.coveredThroughAt ?? coveredFromAt;
  const clampedGapFrom = rawGapFrom <= coveredThroughAt ? rawGapFrom : coveredFromAt;
  const derivedGap =
    reasons.length === 0
      ? null
      : reasons.length === 1 && input.budgetGap !== null
        ? input.budgetGap
        : Option.getOrNull(
            decodeHistoryGapOption({
              reason: truncate(reasons.join("; "), 512),
              gapFromAt: clampedGapFrom,
              gapThroughAt: coveredThroughAt,
              detectedAt: input.observedAt,
            }),
          );
  const newGap = explicitGap ?? derivedGap;
  const preservedGap =
    input.readResult.coverageMode === "latest_snapshot"
      ? (input.priorCursor?.historyGap ?? null)
      : null;
  return {
    coveredFromAt,
    coveredThroughAt,
    newGap,
    historyGap: newGap ?? preservedGap,
  };
}

export function makeIssueCollectorDriver(
  readPort: IssueObservationReadPort,
): ObservationCollectorDriver<IssueSubscriptionConfig> {
  return defineObservationCollectorDriver({
    definition: issueSourceDefinition,
    collect: Effect.fn("IssueCollectorDriver.collect")(function* (
      subscription: ScopedObservationSubscription,
      cursor: ObservationCursor | null,
      budget: ObservationCollectBudget,
    ) {
      if (cursor !== null && cursor.subscriptionId !== subscription.subscriptionId) {
        return yield* Effect.fail(
          decodeCollectorError({
            _tag: "invalid_config",
            sourceKind: issueSourceDefinition.kind,
            configVersion: PositiveInt.make(issueSourceDefinition.configVersion),
            field: "cursor",
          }),
        );
      }
      const config = yield* decodeSubscriptionConfig(subscription);
      const target = buildReadTarget(subscription, config);
      const utcNow = DateTime.toUtc(yield* DateTime.now);
      const observedAt = Option.getOrElse(decodeInstantOption(DateTime.formatIso(utcNow)), () =>
        ObservationInstant.make("1970-01-01T00:00:00.000Z"),
      );
      const observedAtMs = DateTime.toEpochMillis(utcNow);
      const envelope = parseIssueCursorEnvelope(cursor);
      const priorBaseline = yield* resolveIssueBaselineMap(
        subscription.subscriptionId,
        target,
        envelope,
      ).pipe(
        Effect.mapError(() =>
          decodeCollectorError({
            _tag: "transient_unavailable",
            sourceKind: issueSourceDefinition.kind,
          }),
        ),
      );
      const forwardedCursor =
        cursor === null ? null : { ...cursor, cursorToken: envelope.trackerCursor };
      const readResult = yield* readPort
        .readIssueSnapshot(target, forwardedCursor, budget)
        .pipe(
          Effect.mapError((error) =>
            mapIssueReadErrorToCollectorError(error, target, observedAtMs),
          ),
        );
      const orderedSnapshots = collectOrderedSnapshots(readResult.snapshots, target);
      const planned = planBatchWithBudget({
        subscription,
        target,
        orderedSnapshots,
        priorMap: priorBaseline.byEntityKey,
        baselineEstablished: priorBaseline.baselineEstablished,
        observedAt,
        maxFacts: budget.maxFacts,
      });
      const coverage = resolveCoverageAndGap({
        readResult,
        priorCursor: cursor,
        facts: planned.facts,
        observedAt,
        baselineOverflow: priorBaseline.baselineOverflow,
        budgetGap: planned.budgetGap,
      });
      const nextVersion = (cursor?.version ?? 0) + 1;
      const rawTrackerCursor = readResult.nextCursorToken ?? null;
      const nextTrackerCursor = rawTrackerCursor === "" ? null : rawTrackerCursor;
      const resumedFromCursor = envelope.trackerCursor !== null;
      const isTruncated = readResult.truncated === true || nextTrackerCursor !== null;
      const preserveUnseenBaselines = resumedFromCursor || isTruncated;
      const nextBaselineSnapshots = preserveUnseenBaselines
        ? mergeIssueBaselineSnapshots({
            committedSnapshots: planned.committedSnapshots,
            seenInSliceKeys: new Set(orderedSnapshots.map(({ entityKey }) => entityKey)),
            priorMap: priorBaseline.byEntityKey,
            scope: target,
          })
        : planned.committedSnapshots;
      const nextCursorToken = encodeIssueCursorToken({
        trackerCursor: nextTrackerCursor,
        snapshots: nextBaselineSnapshots,
      });
      return decodeFactBatch({
        subscriptionId: subscription.subscriptionId,
        sourceKind: issueSourceDefinition.kind,
        facts: planned.facts,
        nextCursor: {
          subscriptionId: subscription.subscriptionId,
          cursorToken: nextCursorToken,
          coverageMode: readResult.coverageMode,
          coveredFromAt: coverage.coveredFromAt,
          coveredThroughAt: coverage.coveredThroughAt,
          historyGap: coverage.historyGap,
          syncedAt: observedAt,
          version: EntityVersion.make(nextVersion),
        },
        coverageInterval: {
          subscriptionId: subscription.subscriptionId,
          cursorVersion: Revision.make(nextVersion),
          intervalOrdinal: 0,
          coverageMode: readResult.coverageMode,
          coveredFromAt: coverage.coveredFromAt,
          coveredThroughAt: coverage.coveredThroughAt,
          historyGap: coverage.newGap,
          recordedAt: observedAt,
        },
        ...(coverage.newGap === null ? {} : { historyGap: coverage.newGap }),
        baselineSnapshot: {
          baselineId: computeIssueBaselineId(nextVersion, nextBaselineSnapshots),
          capturedAt: observedAt,
          replacesPriorBaseline: !preserveUnseenBaselines,
          entities: planned.entities,
        },
      });
    }),
  });
}
