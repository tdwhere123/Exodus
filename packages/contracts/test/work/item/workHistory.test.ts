import { WorkHistoryRequest, WorkHistoryResponse } from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

const request = { dispatcher: "all", order: "created_asc", limit: 50 } as const;
const decodeRequest = Schema.decodeUnknownSync(WorkHistoryRequest);
const encodeRequest = Schema.encodeSync(WorkHistoryRequest);
const decodeResponse = Schema.decodeUnknownSync(WorkHistoryResponse);
const encodeResponse = Schema.encodeSync(WorkHistoryResponse);

it("bounds history requests, filters and opaque cursors", () => {
  expect(encodeRequest(decodeRequest({ ...request, cursor: "b3BhcXVl" }))).toEqual({
    ...request,
    cursor: "b3BhcXVl",
  });
  for (const invalid of [
    { limit: 0 },
    { limit: 51 },
    { cursor: "bad!" },
    { cursor: "a".repeat(2049) },
    { extra: true },
    { dispatcher: "something" },
  ])
    expect(() => decodeRequest({ ...request, ...invalid })).toThrow();
});

it("preserves explicit page counts and invalidation states", () => {
  const page = {
    kind: "page",
    items: [],
    nextCursor: null,
    totalCount: 9,
    filteredCount: 2,
    completedCount: 0,
    responsibleBotIds: ["bot"],
    asOfSequence: 5,
  };
  expect(encodeResponse(decodeResponse(page))).toEqual(page);
  expect(() => decodeResponse({ ...page, filteredCount: -1 })).toThrow();
  for (const kind of ["denied", "stale_cursor", "invalid_cursor"])
    expect(decodeResponse({ kind })).toEqual({ kind });
});
