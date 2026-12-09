// @effect-diagnostics-next-line nodeBuiltinImport:off -- Baseline summary identifiers hash committed snapshot digests synchronously.
import * as NodeCrypto from "node:crypto";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ObservationFeedError } from "@exodus/observation-core/feed";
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

export interface ResolvedIssueBaseline {
  readonly baselineEstablished: boolean;
  readonly byEntityKey: ReadonlyMap<string, IssueObservedSnapshot>;
}

// Deployed cursors can be raw provider continuations, or v1 with inline/overflow baselines.
export function readIssueTrackerCursor(cursor: ObservationCursor | null): string | null {
  const token = cursor?.cursorToken ?? null;
  if (token === null || !token.startsWith(CURSOR_ENVELOPE_PREFIX)) return token;
  return (
    Option.getOrNull(decodeCursorEnvelopeOption(token.slice(CURSOR_ENVELOPE_PREFIX.length)))
      ?.trackerCursor ?? null
  );
}

// Preserve the v1 wire format for older readers. Snapshot contents live in the committed ledger.
export function encodeIssueCursorToken(
  trackerCursor: string | null,
  hasEntities: boolean,
): string | null {
  const encoded = encodeCursorEnvelopeOption({
    trackerCursor,
    baselineEstablished: true,
    ...(hasEntities ? { baselineOverflow: true } : {}),
    snapshots: [],
  });
  if (Option.isSome(encoded)) {
    const token = `${CURSOR_ENVELOPE_PREFIX}${encoded.value}`;
    if (token.length <= MAX_CURSOR_TOKEN_LENGTH) return token;
  }
  return trackerCursor !== null && trackerCursor.trim() !== ""
    ? truncate(trackerCursor, MAX_CURSOR_TOKEN_LENGTH)
    : null;
}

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

export interface IssueLedgerCheckpoint {
  readonly baselineEstablished: boolean;
  readonly entities: ReadonlyArray<{ readonly entityKey: string; readonly state: Schema.Json }>;
}

export type ReadIssueLedgerCheckpoint<R> = (
  subscriptionId: ObservationSubscriptionId,
) => Effect.Effect<IssueLedgerCheckpoint, ObservationFeedError, R>;

// Untraced helper: resolves baseline within IssueCollectorDriver.collect's trace span.
export const resolveIssueBaselineMap = Effect.fnUntraced(function* (
  snapshot: IssueLedgerCheckpoint,
): Effect.fn.Return<ResolvedIssueBaseline, ObservationFeedError> {
  const byEntityKey = new Map<string, IssueObservedSnapshot>();
  for (const entity of snapshot.entities) {
    const decoded = decodeIssueObservedSnapshotOption(entity.state);
    if (Option.isNone(decoded)) return yield* Effect.fail({ _tag: "internal_fault" } as const);
    byEntityKey.set(entity.entityKey, canonicalizeIssueSnapshot(decoded.value));
  }
  return {
    baselineEstablished: snapshot.baselineEstablished,
    byEntityKey,
  };
});
