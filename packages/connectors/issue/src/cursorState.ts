// @effect-diagnostics-next-line nodeBuiltinImport:off -- Baseline identifiers and pagination checkpoints use synchronous digests.
import * as NodeCrypto from "node:crypto";
import { ObservationInstant } from "@exodus/contracts/observation";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ObservationFeedError } from "@exodus/observation-core/feed";
import type { ObservationCursor } from "@exodus/observation-core/source";
import { copySorted } from "@exodus/shared/Array";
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

const ScanWindow = Schema.Struct({
  anchor: Schema.String,
  width: Schema.Int.check(Schema.isGreaterThan(0)),
  remaining: Schema.Int.check(Schema.isGreaterThan(0)),
});

const IssueCursorEnvelope = Schema.Struct({
  trackerCursor: Schema.NullOr(Schema.String),
  resetAt: Schema.optionalKey(ObservationInstant),
  scan: Schema.optionalKey(ScanWindow),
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

export interface ResolvedIssueBaseline extends Omit<IssueLedgerCheckpoint, "entities"> {
  readonly byEntityKey: ReadonlyMap<
    string,
    {
      readonly entityKey: string;
      readonly snapshot: IssueObservedSnapshot;
    }
  >;
}

// Deployed cursors can be raw provider continuations, or v1 with inline/overflow baselines.
export function readIssueCursor(cursor: ObservationCursor | null) {
  const token = cursor?.cursorToken ?? null;
  if (token === null || !token.startsWith(CURSOR_ENVELOPE_PREFIX))
    return { trackerCursor: token, resetAt: undefined, scan: undefined };
  const decoded = Option.getOrNull(
    decodeCursorEnvelopeOption(token.slice(CURSOR_ENVELOPE_PREFIX.length)),
  );
  return {
    trackerCursor: decoded?.trackerCursor ?? null,
    resetAt: decoded?.resetAt,
    scan: decoded?.scan,
  };
}

// Preserve the v1 wire format for older readers. Snapshot contents live in the committed ledger.
export function encodeIssueCursorToken(
  prior: ReturnType<typeof readIssueCursor>,
  next: {
    readonly trackerCursor: string | null;
    readonly progress: "replay" | "continue" | "complete";
    readonly hasEntities: boolean;
    readonly resetAt: ObservationInstant | undefined;
  },
): string | null {
  const trackerCursor = next.progress === "replay" ? prior.trackerCursor : next.trackerCursor;
  let scan = next.progress === "replay" ? prior.scan : undefined;
  if (next.progress === "continue" && trackerCursor !== null) {
    // Brent's cycle detection keeps one anchor across polls. Doubling the
    // comparison window eventually covers any cycle without a page cap.
    const anchor = NodeCrypto.createHash("sha256").update(trackerCursor).digest("base64url");
    if (trackerCursor === prior.trackerCursor || anchor === prior.scan?.anchor) return null;
    if (prior.scan === undefined || prior.scan.remaining === 1) {
      const width = (prior.scan?.width ?? 1) * 2;
      scan = { anchor, width, remaining: width };
    } else {
      scan = { ...prior.scan, remaining: prior.scan.remaining - 1 };
    }
  }
  const encoded = encodeCursorEnvelopeOption({
    trackerCursor,
    ...(scan && { scan }),
    ...(next.progress !== "complete" && next.resetAt && { resetAt: next.resetAt }),
    baselineEstablished: true,
    ...(next.hasEntities ? { baselineOverflow: true } : {}),
    snapshots: [],
  });
  if (Option.isSome(encoded)) {
    const token = `${CURSOR_ENVELOPE_PREFIX}${encoded.value}`;
    if (token.length <= MAX_CURSOR_TOKEN_LENGTH) return token;
  }
  // A partial continuation would lose either the provider position or the reset boundary.
  return null;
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
  readonly priorMap: ResolvedIssueBaseline["byEntityKey"];
  readonly scope: IssueEntityScopeContext;
}): ReadonlyArray<IssueObservedSnapshot> {
  const merged = new Map<string, IssueObservedSnapshot>();
  for (const { entityKey, snapshot } of input.priorMap.values()) {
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
  readonly resetAt?: ObservationInstant;
  readonly entities: ReadonlyArray<{ readonly entityKey: string; readonly state: Schema.Json }>;
}

export type ReadIssueLedgerCheckpoint<R> = (
  subscriptionId: ObservationSubscriptionId,
) => Effect.Effect<IssueLedgerCheckpoint, ObservationFeedError, R>;

// Untraced helper: resolves baseline within IssueCollectorDriver.collect's trace span.
export const resolveIssueBaselineMap = Effect.fnUntraced(function* (
  snapshot: IssueLedgerCheckpoint,
): Effect.fn.Return<ResolvedIssueBaseline, ObservationFeedError> {
  const byEntityKey = new Map<string, { entityKey: string; snapshot: IssueObservedSnapshot }>();
  for (const entity of snapshot.entities) {
    const decoded = decodeIssueObservedSnapshotOption(entity.state);
    if (Option.isNone(decoded)) return yield* Effect.fail({ _tag: "internal_fault" } as const);
    byEntityKey.set(entity.entityKey.toLowerCase(), {
      entityKey: entity.entityKey,
      snapshot: canonicalizeIssueSnapshot(decoded.value),
    });
  }
  const { entities: _, ...checkpoint } = snapshot;
  return { ...checkpoint, byEntityKey };
});
