import { WorkBatchRequest, WorkBatchResponse } from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
const decode = Schema.decodeUnknownSync(WorkBatchRequest);
const encode = Schema.encodeSync(WorkBatchRequest);
const response = Schema.decodeUnknownSync(WorkBatchResponse);
it("bounds exact distinct anchor IDs and the optional consistency sequence", () => {
  const input = {
    conversationId: "main",
    bindingId: "binding",
    workItemIds: ["a", "b"],
    asOfSequence: 3,
  };
  expect(encode(decode(input))).toEqual(input);
  for (const invalid of [
    { workItemIds: [] },
    { workItemIds: ["a", "a"] },
    { workItemIds: Array.from({ length: 51 }, (_, i) => "w-" + i) },
    { asOfSequence: -1 },
    { extra: true },
  ])
    expect(() => decode({ ...input, ...invalid })).toThrow();
  expect(response({ kind: "rows", items: [], asOfSequence: 3 })).toEqual({
    kind: "rows",
    items: [],
    asOfSequence: 3,
  });
  expect(response({ kind: "stale" })).toEqual({ kind: "stale" });
  expect(response({ kind: "denied" })).toEqual({ kind: "denied" });
});

it("distinguishes strict project thread batches from timeline anchors", () => {
  const input = { projectId: "project", childThreadIds: ["a", "b"], asOfSequence: 3 };
  expect(encode(decode(input))).toEqual(input);
  for (const invalid of [
    { childThreadIds: [] },
    { childThreadIds: ["same", "same"] },
    { childThreadIds: Array.from({ length: 51 }, (_, i) => "t-" + i) },
    { asOfSequence: -1 },
    { conversationId: "main", workItemIds: ["another-work"] },
    { bindingId: "binding" },
    { extra: true },
  ])
    expect(() => decode({ ...input, ...invalid })).toThrow();
  expect(
    response({ kind: "worktree_rows", items: [], nonWorkerThreadIds: ["a"], asOfSequence: 3 }),
  ).toEqual({ kind: "worktree_rows", items: [], nonWorkerThreadIds: ["a"], asOfSequence: 3 });
});
