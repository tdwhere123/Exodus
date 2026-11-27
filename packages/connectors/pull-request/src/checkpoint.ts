import type { ObservationInstant } from "@exodus/contracts/observation";
import type {
  ObservationCoverageMode,
  ObservationCursor,
  ObservationHistoryGap,
} from "@exodus/observation-core/source";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { truncateUtf16Safe } from "./remarks.ts";
import {
  PullRequestObservedSnapshot,
  canonicalizePullRequestSnapshot,
  pullRequestEntityKey,
} from "./snapshot.ts";

const MAX_CURSOR_TOKEN_LENGTH = 4096;

const PullRequestCursorCheckpoint = Schema.Struct({
  v: Schema.Literal(1),
  providerToken: Schema.NullOr(Schema.String),
  baselineOverflow: Schema.optionalKey(Schema.Boolean),
  baselines: Schema.Array(PullRequestObservedSnapshot),
}).annotate({ parseOptions: { onExcessProperty: "error" } });

const PullRequestCursorCheckpointJson = Schema.fromJsonString(PullRequestCursorCheckpoint);
const decodeCheckpointOption = Schema.decodeUnknownOption(PullRequestCursorCheckpointJson);
const encodeCheckpointOption = Schema.encodeUnknownOption(PullRequestCursorCheckpointJson);

export type DecodedCursorState =
  | {
      readonly kind: "initial";
      readonly providerToken: null;
      readonly baselinesByKey: ReadonlyMap<string, PullRequestObservedSnapshot>;
    }
  | {
      readonly kind: "verified";
      readonly providerToken: string | null;
      readonly baselinesByKey: ReadonlyMap<string, PullRequestObservedSnapshot>;
    }
  | {
      readonly kind: "unverified";
      readonly providerToken: string | null;
      readonly reason: string;
      readonly baselineOverflow?: boolean | undefined;
    };

export function decodePriorCursorState(cursor: ObservationCursor | null): DecodedCursorState {
  if (cursor === null) return { kind: "initial", providerToken: null, baselinesByKey: new Map() };
  if (cursor.cursorToken === null) {
    return {
      kind: "unverified",
      providerToken: null,
      reason: "Existing pull request cursor lacks a baseline checkpoint",
    };
  }
  const decoded = decodeCheckpointOption(cursor.cursorToken);
  if (Option.isNone(decoded)) {
    return {
      kind: "unverified",
      providerToken: cursor.cursorToken,
      reason: "Existing pull request cursor does not carry a verified baseline checkpoint",
    };
  }
  if (decoded.value.baselineOverflow) {
    return {
      kind: "unverified",
      providerToken: decoded.value.providerToken,
      reason: "Prior pull request baseline exceeded cursor storage bounds",
      baselineOverflow: true,
    };
  }
  const baselinesByKey = new Map<string, PullRequestObservedSnapshot>();
  for (const snapshot of decoded.value.baselines) {
    const canonical = canonicalizePullRequestSnapshot(snapshot);
    baselinesByKey.set(pullRequestEntityKey(canonical), canonical);
  }
  return { kind: "verified", providerToken: decoded.value.providerToken, baselinesByKey };
}

export function encodeNextCursorToken(
  providerToken: string | null,
  baselines: ReadonlyArray<PullRequestObservedSnapshot>,
): { readonly cursorToken: string | null; readonly overflowed: boolean } {
  const compact = baselines.map(({ remarks: { latestRemarks: _ignored, ...core }, ...rest }) => ({
    ...rest,
    remarks: core,
  }));
  const full = encodeCheckpointOption({ v: 1, providerToken, baselines: compact });
  if (Option.isSome(full) && full.value.length <= MAX_CURSOR_TOKEN_LENGTH) {
    return { cursorToken: full.value, overflowed: false };
  }
  const overflow = encodeCheckpointOption({
    v: 1,
    providerToken,
    baselineOverflow: true,
    baselines: [],
  });
  return Option.isSome(overflow) && overflow.value.length <= MAX_CURSOR_TOKEN_LENGTH
    ? { cursorToken: overflow.value, overflowed: true }
    : { cursorToken: null, overflowed: true };
}

export function resolvePullRequestHistoryGap(input: {
  readonly explicitGap?: ObservationHistoryGap | null | undefined;
  readonly truncated?: boolean | undefined;
  readonly truncationReason?: string | undefined;
  readonly cursorState: DecodedCursorState;
  readonly snapshots: ReadonlyArray<PullRequestObservedSnapshot>;
  readonly budgetExceeded: boolean;
  readonly overflowed: boolean;
  readonly cursor: ObservationCursor | null;
  readonly observedAt: ObservationInstant;
}): ObservationHistoryGap | null {
  if (input.explicitGap != null) return input.explicitGap;
  const reasons: string[] = [];
  if (input.cursorState.kind === "unverified") reasons.push(input.cursorState.reason);
  if (input.truncated === true) {
    reasons.push(input.truncationReason ?? "Pull request result list was truncated");
  }
  if (input.snapshots.some((snapshot) => !snapshot.remarks.complete)) {
    reasons.push("Pull request comment or review-thread pagination was incomplete");
  }
  if (input.budgetExceeded) {
    reasons.push("Collected pull request facts exceeded collect budget maxFacts");
  }
  if (input.overflowed) {
    reasons.push("Pull request baseline state exceeded cursor checkpoint capacity");
  }
  if (reasons.length === 0) return null;
  const fromAt = input.cursor?.coveredThroughAt ?? input.cursor?.syncedAt ?? null;
  return {
    reason: truncateUtf16Safe(reasons.join("; "), 512),
    gapFromAt: fromAt !== null && fromAt <= input.observedAt ? fromAt : input.observedAt,
    gapThroughAt: input.observedAt,
    detectedAt: input.observedAt,
  };
}

export function resolvePullRequestCoverageWindow(input: {
  readonly requestedCoverageMode: "latest_snapshot" | "full_catchup";
  readonly coveredFromAt?: ObservationInstant | null | undefined;
  readonly coveredThroughAt?: ObservationInstant | null | undefined;
  readonly hasNewGap: boolean;
  readonly cursor: ObservationCursor | null;
  readonly observedAt: ObservationInstant;
}): {
  readonly coverageMode: ObservationCoverageMode;
  readonly coveredFromAt: ObservationInstant;
  readonly coveredThroughAt: ObservationInstant;
} {
  const coverageMode: ObservationCoverageMode =
    input.hasNewGap || input.cursor?.coverageMode === "latest_snapshot"
      ? "latest_snapshot"
      : input.requestedCoverageMode;
  const coveredThroughAt = input.coveredThroughAt ?? input.observedAt;
  const candidateFromAt =
    input.coveredFromAt ??
    (coverageMode === "full_catchup"
      ? (input.cursor?.coveredFromAt ?? input.cursor?.syncedAt ?? coveredThroughAt)
      : coveredThroughAt);
  const coveredFromAt = candidateFromAt <= coveredThroughAt ? candidateFromAt : coveredThroughAt;
  return { coverageMode, coveredFromAt, coveredThroughAt };
}
