import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ObservationCursor, ThinObservationWakeHeader } from "../index.ts";

const now = "2026-11-26T00:00:00.000Z";
const decodeHeader = Schema.decodeUnknownSync(ThinObservationWakeHeader);
const encodeHeader = Schema.encodeSync(ThinObservationWakeHeader);

it("requires explicit, bounded coverage for each recovery mode", () => {
  const isCursor = Schema.is(ObservationCursor);
  const base = {
    subscriptionId: "schedule",
    cursorValue: now,
    coveredFromAt: now,
    coveredThroughAt: now,
    lastSyncAt: now,
    version: 1,
  };
  assert.isTrue(isCursor({ ...base, coverageMode: "full_catchup", gapReason: null }));
  assert.isTrue(isCursor({ ...base, coverageMode: "latest_snapshot", gapReason: null }));
  assert.isTrue(
    isCursor({ ...base, coverageMode: "history_gap", gapReason: "Provider history expired" }),
  );
  assert.isFalse(isCursor({ ...base, coverageMode: "history_gap", gapReason: "   " }));
  assert.isFalse(
    isCursor({ ...base, coverageMode: "latest_snapshot", gapReason: "History expired" }),
  );
  assert.isFalse(
    isCursor({
      ...base,
      coverageMode: "full_catchup",
      gapReason: null,
      coveredFromAt: "2026-11-27T00:00:00.000Z",
    }),
  );
});

it("accepts only the thin wake index, including revision-only source references", () => {
  const input = {
    subscriptionId: "sub",
    eventIds: ["event"],
    sourceRefs: [{ sourceId: "source", revision: 1 }],
    summaryTitle: "Scheduled observation due",
    coverageMode: "full_catchup",
    occurredAt: now,
  } as const;
  const header = decodeHeader(input);
  assert.deepEqual(encodeHeader(header), input);
  assert.deepEqual(decodeHeader({ ...header, payload: { body: "raw payload" } }), header);
  assert.deepEqual(
    decodeHeader({ ...header, sourceRefs: [{ ...header.sourceRefs[0], text: "raw body" }] }),
    header,
  );
  assert.throws(() => decodeHeader({ ...header, summaryTitle: "X".repeat(257) }));
});
