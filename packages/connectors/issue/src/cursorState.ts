// @effect-diagnostics-next-line nodeBuiltinImport:off -- Baseline summary identifiers hash committed snapshot digests synchronously.
import * as NodeCrypto from "node:crypto";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { ObservationTruthQuery } from "@exodus/observation-core/feed";
import type { ObservationCursor } from "@exodus/observation-core/source";
import { copySorted } from "@exodus/shared/Array";
import { truncate } from "@exodus/shared/String";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { buildIssueEntityKey, type IssueEntityScopeContext } from "./planner.ts";
import {
  IssueObservedSnapshot,
  canonicalizeIssueSnapshot,
  computeIssueSnapshotDigest,
  decodeIssueObservedSnapshotOption,
} from "./snapshot.ts";

const CURSOR_ENVELOPE_PREFIX = "issue-cursor:v1:";
const MAX_CURSOR_TOKEN_LENGTH = 4096;

const IssueCursorEnvelope = Schema.Struct({
  trackerCursor: Schema.NullOr(Schema.String),
  baselineEstablished: Schema.Boolean,
  baselineOverflow: Schema.optionalKey(Schema.Boolean),
  snapshots: Schema.Array(IssueObservedSnapshot),
});

const decodeCursorEnvelopeOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(IssueCursorEnvelope),
);
const encodeCursorEnvelopeOption = Schema.encodeUnknownOption(
  Schema.fromJsonString(IssueCursorEnvelope),
);

export interface ParsedIssueCursor {
  readonly trackerCursor: string | null;
  readonly baselineEstablished: boolean;
  readonly baselineOverflow: boolean;
  readonly snapshots: ReadonlyArray<IssueObservedSnapshot>;
}

export interface ResolvedIssueBaseline {
  readonly baselineEstablished: boolean;
  readonly baselineOverflow: boolean;
  readonly byEntityKey: ReadonlyMap<string, IssueObservedSnapshot>;
}

export function parseIssueCursorEnvelope(cursor: ObservationCursor | null): ParsedIssueCursor {
  if (cursor === null || cursor.cursorToken === null) {
    return {
      trackerCursor: null,
      baselineEstablished: false,
      baselineOverflow: false,
      snapshots: [],
    };
  }
  if (!cursor.cursorToken.startsWith(CURSOR_ENVELOPE_PREFIX)) {
    return {
      trackerCursor: cursor.cursorToken,
      baselineEstablished: false,
      baselineOverflow: false,
      snapshots: [],
    };
  }
  const decoded = decodeCursorEnvelopeOption(
    cursor.cursorToken.slice(CURSOR_ENVELOPE_PREFIX.length),
  );
  if (Option.isNone(decoded)) {
    return {
      trackerCursor: null,
      baselineEstablished: false,
      baselineOverflow: false,
      snapshots: [],
    };
  }
  return {
    trackerCursor: decoded.value.trackerCursor,
    baselineEstablished: decoded.value.baselineEstablished,
    baselineOverflow: decoded.value.baselineOverflow ?? false,
    snapshots: decoded.value.snapshots,
  };
}

export function encodeIssueCursorToken(input: {
  readonly trackerCursor: string | null;
  readonly snapshots: ReadonlyArray<IssueObservedSnapshot>;
}): string | null {
  const full = encodeCursorEnvelopeOption({
    trackerCursor: input.trackerCursor,
    baselineEstablished: true,
    snapshots: input.snapshots,
  });
  if (Option.isSome(full)) {
    const token = `${CURSOR_ENVELOPE_PREFIX}${full.value}`;
    if (token.length <= MAX_CURSOR_TOKEN_LENGTH) return token;
  }
  const overflow = encodeCursorEnvelopeOption({
    trackerCursor: input.trackerCursor,
    baselineEstablished: true,
    baselineOverflow: true,
    snapshots: [],
  });
  if (Option.isSome(overflow)) {
    const token = `${CURSOR_ENVELOPE_PREFIX}${overflow.value}`;
    if (token.length <= MAX_CURSOR_TOKEN_LENGTH) return token;
  }
  return input.trackerCursor !== null && input.trackerCursor.trim() !== ""
    ? truncate(input.trackerCursor, MAX_CURSOR_TOKEN_LENGTH)
    : null;
}

// Untraced helper: called once inside IssueCollectorDriver.collect's own trace span.
const loadPriorBaselineFromTruthQuery = Effect.fnUntraced(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const truthQueryOption = yield* Effect.serviceOption(ObservationTruthQuery);
  if (Option.isNone(truthQueryOption)) {
    return {
      available: false,
      baselineEstablished: false,
      byEntityKey: new Map<string, IssueObservedSnapshot>(),
    };
  }
  const snapshotOption = yield* truthQueryOption.value
    .readTruthSnapshot({ subscriptionId })
    .pipe(Effect.option);
  if (Option.isNone(snapshotOption)) {
    return {
      available: true,
      baselineEstablished: false,
      byEntityKey: new Map<string, IssueObservedSnapshot>(),
    };
  }
  const byEntityKey = new Map<string, IssueObservedSnapshot>();
  for (const entity of snapshotOption.value.entities) {
    const decoded = decodeIssueObservedSnapshotOption(entity.state);
    if (Option.isSome(decoded)) {
      byEntityKey.set(entity.entityKey, canonicalizeIssueSnapshot(decoded.value));
    }
  }
  const baselineEstablished =
    snapshotOption.value.baseline !== null ||
    snapshotOption.value.cursor !== null ||
    byEntityKey.size > 0;
  return { available: true, baselineEstablished, byEntityKey };
});

export function computeIssueBaselineId(
  version: number,
  snapshots: ReadonlyArray<IssueObservedSnapshot>,
): string {
  const digests = snapshots.map(computeIssueSnapshotDigest);
  const hash = NodeCrypto.createHash("sha256")
    .update(JSON.stringify(digests), "utf8")
    .digest("hex")
    .slice(0, 24);
  return `issue-baseline:v${version}:${hash}`;
}

export function mergeIssueBaselineSnapshots(input: {
  readonly committedSnapshots: ReadonlyArray<IssueObservedSnapshot>;
  readonly seenInSliceKeys: ReadonlySet<string>;
  readonly priorMap: ReadonlyMap<string, IssueObservedSnapshot>;
  readonly scope: IssueEntityScopeContext;
}): ReadonlyArray<IssueObservedSnapshot> {
  const merged = new Map<string, IssueObservedSnapshot>();
  for (const [entityKey, snapshot] of input.priorMap) {
    if (!input.seenInSliceKeys.has(entityKey)) {
      merged.set(entityKey, snapshot);
    }
  }
  for (const snapshot of input.committedSnapshots) {
    merged.set(buildIssueEntityKey(snapshot.issueKey, input.scope), snapshot);
  }
  return copySorted([...merged.entries()], ([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  ).map(([, snapshot]) => snapshot);
}

// Untraced helper: resolves baseline within IssueCollectorDriver.collect's trace span.
export const resolveIssueBaselineMap = Effect.fnUntraced(function* (
  subscriptionId: ObservationSubscriptionId,
  scope: IssueEntityScopeContext,
  envelope: ParsedIssueCursor,
): Effect.fn.Return<ResolvedIssueBaseline> {
  const fromTruth = yield* loadPriorBaselineFromTruthQuery(subscriptionId);
  if (fromTruth.available) {
    return {
      baselineEstablished: fromTruth.baselineEstablished,
      baselineOverflow: false,
      byEntityKey: fromTruth.byEntityKey,
    };
  }
  const byEntityKey = new Map<string, IssueObservedSnapshot>();
  for (const snapshot of envelope.snapshots) {
    const canonical = canonicalizeIssueSnapshot(snapshot);
    byEntityKey.set(buildIssueEntityKey(canonical.issueKey, scope), canonical);
  }
  return {
    baselineEstablished: envelope.baselineEstablished,
    baselineOverflow: envelope.baselineOverflow,
    byEntityKey,
  };
});
