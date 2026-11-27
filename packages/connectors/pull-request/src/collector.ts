import {
  NonNegativeInt,
  ProjectId,
  TrimmedNonEmptyString,
  EntityVersion,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  type NormalizedObservationFactInput,
  type ObservationCollectBudget,
  type ObservationCollectorDriver,
  type ObservationCollectorError,
  ObservationFactBatch,
  type ScopedObservationSubscription,
  defineObservationCollectorDriver,
  makeSubscriptionConfigDecoder,
} from "@exodus/observation-core/collector";
import type { ObservationCursor, ObservationHistoryGap } from "@exodus/observation-core/source";
import type { PullRequestProviderError } from "@exodus/source-control-core/server/PullRequestProvider";
import type { SourceControlRateLimitPausedError } from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  type DecodedCursorState,
  decodePriorCursorState,
  encodeNextCursorToken,
  resolvePullRequestCoverageWindow,
  resolvePullRequestHistoryGap,
} from "./checkpoint.ts";
import {
  PULL_REQUEST_SOURCE_CONFIG_VERSION,
  type PullRequestSubscriptionConfig,
  type PullRequestWatchFilter,
  normalizePullRequestHost,
  normalizePullRequestRepository,
  pullRequestSourceDefinition,
} from "./definition.ts";
import { planPullRequestObservationFacts } from "./planner.ts";
import { truncateUtf16Safe } from "./remarks.ts";
import {
  PullRequestObservedSnapshot,
  canonicalizePullRequestSnapshot,
  pullRequestEntityKey,
  stabilizePullRequestMergeability,
} from "./snapshot.ts";

export class PullRequestObservationReadError extends Schema.TaggedError<
  PullRequestObservationReadError,
  { readonly brand: unique symbol }
>()("PullRequestObservationReadError", {
  reason: Schema.Literals([
    "rate_limited",
    "auth_failed",
    "transient_unavailable",
    "invalid_target",
    "not_found",
  ]),
  detail: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  retryAfterMs: Schema.optionalKey(NonNegativeInt),
  retryAtMs: Schema.optionalKey(Schema.Finite),
  field: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
}) {
  override get message(): string {
    return `Pull request observation read failed (${this.reason}): ${this.detail}`;
  }
}

export interface PullRequestReadTarget {
  readonly subscriptionId: ObservationSubscriptionId;
  readonly host: string;
  readonly repository: string;
  readonly number?: number | undefined;
  readonly watchFilter?: PullRequestWatchFilter | undefined;
  readonly credentialScopeKey: string;
  readonly projectId: ProjectId | null;
}

export interface PullRequestSnapshotReadResult {
  readonly snapshots: ReadonlyArray<PullRequestObservedSnapshot>;
  readonly coverageMode: "latest_snapshot" | "full_catchup";
  readonly cursorToken: string | null;
  readonly coveredFromAt?: ObservationInstant | null | undefined;
  readonly coveredThroughAt?: ObservationInstant | null | undefined;
  readonly historyGap?: ObservationHistoryGap | null | undefined;
  readonly truncated?: boolean | undefined;
  readonly truncationReason?: string | undefined;
}

export type PullRequestObservationPortFailure =
  | PullRequestObservationReadError
  | PullRequestProviderError
  | SourceControlRateLimitPausedError;

export interface PullRequestObservationReadPort {
  readonly readPullRequestSnapshot: (
    target: PullRequestReadTarget,
    cursor: ObservationCursor | null,
    budget: ObservationCollectBudget,
  ) => Effect.Effect<PullRequestSnapshotReadResult, PullRequestObservationPortFailure>;
  readonly readPersistedBaselines?: (
    subscriptionId: ObservationSubscriptionId,
  ) => Effect.Effect<ReadonlyArray<PullRequestObservedSnapshot> | null>;
}

const decodeConfig = makeSubscriptionConfigDecoder(pullRequestSourceDefinition);
const decodeBatchEffect = Schema.decodeUnknownEffect(ObservationFactBatch, {
  onExcessProperty: "error",
});

const toInstantMs = (ms: number): ObservationInstant =>
  ObservationInstant.make(DateTime.formatIso(DateTime.toUtc(DateTime.makeUnsafe(ms))));

function retryTiming(
  nowMs: number,
  retryAfterMs?: number,
  retryAtMs?: number,
): { readonly retryAfterMs?: typeof NonNegativeInt.Type; readonly retryAt?: ObservationInstant } {
  if (retryAtMs !== undefined && Number.isFinite(retryAtMs)) {
    return {
      retryAfterMs: NonNegativeInt.make(Math.max(0, Math.round(retryAtMs - nowMs))),
      retryAt: toInstantMs(retryAtMs),
    };
  }
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs)) {
    const after = NonNegativeInt.make(Math.max(0, Math.round(retryAfterMs)));
    return { retryAfterMs: after, retryAt: toInstantMs(nowMs + after) };
  }
  return {};
}

export function mapPullRequestReadError(
  error: PullRequestObservationPortFailure,
  nowMs: number,
): ObservationCollectorError {
  const sourceKind = pullRequestSourceDefinition.kind;
  if (error._tag === "SourceControlRateLimitPausedError") {
    return { _tag: "rate_limited", sourceKind, ...retryTiming(nowMs, undefined, error.retryAt) };
  }
  if (error._tag === "PullRequestProviderError") {
    if (error.reason === "rate-limited") {
      return { _tag: "rate_limited", sourceKind, ...retryTiming(nowMs, undefined, error.retryAt) };
    }
    if (error.reason === "unauthenticated" || error.reason === "forbidden") {
      const reason = error.detail.trim();
      return {
        _tag: "auth_failed",
        sourceKind,
        ...(reason.length > 0 ? { reason: truncateUtf16Safe(reason, 256) } : {}),
      };
    }
    return { _tag: "transient_unavailable", sourceKind };
  }
  if (error.reason === "rate_limited") {
    return {
      _tag: "rate_limited",
      sourceKind,
      ...retryTiming(nowMs, error.retryAfterMs, error.retryAtMs),
    };
  }
  if (error.reason === "auth_failed") {
    return { _tag: "auth_failed", sourceKind, reason: truncateUtf16Safe(error.detail.trim(), 256) };
  }
  if (error.reason === "invalid_target") {
    return {
      _tag: "invalid_config",
      sourceKind,
      configVersion: PULL_REQUEST_SOURCE_CONFIG_VERSION,
      ...(error.field !== undefined ? { field: error.field } : {}),
    };
  }
  return {
    _tag: "transient_unavailable",
    sourceKind,
    ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
  };
}

// Untraced helper: resolves overflowed baselines within PullRequestCollector.collect's span.
const resolvePriorCursorState = Effect.fnUntraced(function* (
  readPort: PullRequestObservationReadPort,
  subscriptionId: ObservationSubscriptionId,
  cursor: ObservationCursor | null,
): Effect.fn.Return<DecodedCursorState> {
  const cursorState = decodePriorCursorState(cursor);
  if (
    cursorState.kind !== "unverified" ||
    cursorState.baselineOverflow !== true ||
    readPort.readPersistedBaselines === undefined
  ) {
    return cursorState;
  }
  const persisted = yield* readPort.readPersistedBaselines(subscriptionId);
  if (persisted === null) return cursorState;
  const baselinesByKey = new Map<string, PullRequestObservedSnapshot>();
  for (const snapshot of persisted) {
    const canonical = canonicalizePullRequestSnapshot(snapshot);
    baselinesByKey.set(pullRequestEntityKey(canonical), canonical);
  }
  return {
    kind: "verified",
    providerToken: cursorState.providerToken,
    baselinesByKey,
  };
});

function planSnapshotsForBatch(input: {
  readonly rawSnapshots: ReadonlyArray<PullRequestObservedSnapshot>;
  readonly cursorState: DecodedCursorState;
  readonly ignoreAuthorLogin: string | null;
  readonly observedAt: ObservationInstant;
  readonly maxFacts: number;
}): {
  readonly nextBaselines: ReadonlyArray<PullRequestObservedSnapshot>;
  readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
  readonly budgetExceeded: boolean;
} {
  const snapshots = input.rawSnapshots.map(canonicalizePullRequestSnapshot);
  const facts: NormalizedObservationFactInput[] = [];
  const nextBaselines: PullRequestObservedSnapshot[] = [];
  let budgetExceeded = false;

  for (const rawSnapshot of snapshots) {
    const previous =
      input.cursorState.kind === "verified"
        ? (input.cursorState.baselinesByKey.get(pullRequestEntityKey(rawSnapshot)) ?? null)
        : null;
    if (input.cursorState.kind !== "verified") {
      const plan = planPullRequestObservationFacts(
        previous,
        stabilizePullRequestMergeability(previous, rawSnapshot),
        input.observedAt,
        { ignoreAuthorLogin: input.ignoreAuthorLogin },
      );
      nextBaselines.push(plan.nextBaseline);
      continue;
    }
    if (budgetExceeded) {
      if (previous !== null) nextBaselines.push(previous);
      continue;
    }
    const plan = planPullRequestObservationFacts(
      previous,
      stabilizePullRequestMergeability(previous, rawSnapshot),
      input.observedAt,
      { ignoreAuthorLogin: input.ignoreAuthorLogin },
    );
    if (facts.length + plan.facts.length <= input.maxFacts) {
      facts.push(...plan.facts);
      nextBaselines.push(plan.nextBaseline);
      continue;
    }
    budgetExceeded = true;
    if (facts.length === 0) {
      facts.push(...plan.facts.slice(0, input.maxFacts));
      nextBaselines.push(plan.nextBaseline);
    } else if (previous !== null) {
      nextBaselines.push(previous);
    }
  }
  return { nextBaselines, facts, budgetExceeded };
}

function assembleBatchInput(input: {
  readonly subscription: ScopedObservationSubscription;
  readonly cursor: ObservationCursor | null;
  readonly cursorState: DecodedCursorState;
  readonly config: PullRequestSubscriptionConfig;
  readonly readResult: PullRequestSnapshotReadResult;
  readonly budget: ObservationCollectBudget;
  readonly observedAt: ObservationInstant;
  readonly supportsPersistedBaselineRecovery: boolean;
}) {
  const { subscription, cursor, cursorState, config, readResult, budget, observedAt } = input;
  const { nextBaselines, facts, budgetExceeded } = planSnapshotsForBatch({
    rawSnapshots: readResult.snapshots,
    cursorState,
    ignoreAuthorLogin: config.watchFilter?.viewerLogin ?? null,
    observedAt,
    maxFacts: budget.maxFacts,
  });

  const encodedCursor = encodeNextCursorToken(readResult.cursorToken, nextBaselines);
  const newGap = resolvePullRequestHistoryGap({
    explicitGap: readResult.historyGap,
    truncated: readResult.truncated,
    truncationReason: readResult.truncationReason,
    cursorState,
    snapshots: nextBaselines,
    budgetExceeded,
    overflowed: encodedCursor.overflowed && !input.supportsPersistedBaselineRecovery,
    cursor,
    observedAt,
  });
  const { coverageMode, coveredFromAt, coveredThroughAt } = resolvePullRequestCoverageWindow({
    requestedCoverageMode: readResult.coverageMode,
    coveredFromAt: readResult.coveredFromAt,
    coveredThroughAt: readResult.coveredThroughAt,
    hasNewGap: newGap !== null,
    cursor,
    observedAt,
  });
  const nextVersion = EntityVersion.make((cursor?.version ?? 0) + 1);

  return {
    subscriptionId: subscription.subscriptionId,
    sourceKind: pullRequestSourceDefinition.kind,
    facts,
    nextCursor: {
      subscriptionId: subscription.subscriptionId,
      cursorToken: encodedCursor.cursorToken,
      coverageMode,
      coveredFromAt,
      coveredThroughAt,
      historyGap: newGap ?? cursor?.historyGap ?? null,
      syncedAt: observedAt,
      version: nextVersion,
    },
    coverageInterval: {
      subscriptionId: subscription.subscriptionId,
      cursorVersion: nextVersion,
      intervalOrdinal: 0,
      coverageMode,
      coveredFromAt,
      coveredThroughAt,
      historyGap: newGap,
      recordedAt: observedAt,
    },
    ...(newGap !== null ? { historyGap: newGap } : {}),
    baselineSnapshot: {
      baselineId: `pr-baseline:${subscription.subscriptionId}:v${nextVersion}`,
      capturedAt: observedAt,
      replacesPriorBaseline: true,
      entities: nextBaselines.map((snapshot) => ({
        entityKey: pullRequestEntityKey(snapshot),
        state: snapshot,
        observedAt,
      })),
    },
  };
}

export function makePullRequestCollectorDriver(
  readPort: PullRequestObservationReadPort,
): ObservationCollectorDriver<PullRequestSubscriptionConfig, never> {
  return defineObservationCollectorDriver({
    definition: pullRequestSourceDefinition,
    collect: Effect.fn("PullRequestCollector.collect")(function* (subscription, cursor, budget) {
      if (cursor !== null && cursor.subscriptionId !== subscription.subscriptionId) {
        return yield* Effect.fail({
          _tag: "invalid_config" as const,
          sourceKind: pullRequestSourceDefinition.kind,
          configVersion: PULL_REQUEST_SOURCE_CONFIG_VERSION,
          field: "cursor",
        });
      }
      const config = yield* decodeConfig(subscription);
      const now = DateTime.toUtc(yield* DateTime.now);
      const nowMs = DateTime.toEpochMillis(now);
      const observedAt = ObservationInstant.make(DateTime.formatIso(now));
      const cursorState = yield* resolvePriorCursorState(
        readPort,
        subscription.subscriptionId,
        cursor,
      );
      const target: PullRequestReadTarget = {
        subscriptionId: subscription.subscriptionId,
        host: normalizePullRequestHost(config.host),
        repository: normalizePullRequestRepository(config.repository),
        ...(config.number !== undefined ? { number: config.number } : {}),
        ...(config.watchFilter !== undefined ? { watchFilter: config.watchFilter } : {}),
        credentialScopeKey: subscription.hostScope.credentialScopeKey,
        projectId: subscription.hostScope.projectId,
      };
      const portCursor: ObservationCursor | null =
        cursor === null ? null : { ...cursor, cursorToken: cursorState.providerToken };

      const readResult = yield* readPort
        .readPullRequestSnapshot(target, portCursor, budget)
        .pipe(Effect.mapError((error) => mapPullRequestReadError(error, nowMs)));

      return yield* decodeBatchEffect(
        assembleBatchInput({
          subscription,
          cursor,
          cursorState,
          config,
          readResult,
          budget,
          observedAt,
          supportsPersistedBaselineRecovery: readPort.readPersistedBaselines !== undefined,
        }),
      ).pipe(Effect.orDie);
    }),
  });
}
