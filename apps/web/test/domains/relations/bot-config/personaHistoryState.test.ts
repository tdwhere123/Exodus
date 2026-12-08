import type { PersonaHistoryEntry, PersonaHistoryQueryResponse } from "@exodus/contracts/bot";
import { BotId, Revision } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";
import {
  applyHistoryPageResult,
  applyInspectResult,
  type PersonaHistoryState,
} from "~/domains/relations/bot-config/personaHistoryState";

const selector = { kind: "self_agreement", botId: BotId.make("bot-test") } as const;

function entry(n: number, content?: string): PersonaHistoryEntry {
  return {
    revision: Revision.make(n),
    previousRevision: n > 1 ? Revision.make(n - 1) : null,
    createdAt: "2026-12-01T00:00:00.000Z",
    triggerSource: "bot_self_agreement",
    sourceRef: null,
    digest: "a".repeat(64),
    byteLength: 0,
    charLength: 0,
    ...(content === undefined ? {} : { content }),
  };
}

function page(
  entries: ReadonlyArray<PersonaHistoryEntry>,
  pagination?: Pick<PersonaHistoryQueryResponse, "hasMore" | "nextBeforeRevision">,
) {
  return { _tag: "Success", value: { selector, entries, ...pagination } } as const;
}

const failed = { _tag: "Failure", cause: Cause.fail("offline") } as const;

describe("persona history transitions", () => {
  it("keeps inspected bodies across overlapping metadata pages, orders unique revisions and advances the cursor", () => {
    const received = applyHistoryPageResult(
      undefined,
      page([entry(4), entry(3)], {
        hasMore: true,
        nextBeforeRevision: Revision.make(3),
      }),
    );
    const inspected = applyInspectResult(received, Revision.make(3), "3", page([entry(3, "")]));
    const refreshed = { ...entry(3), createdAt: "2026-12-02T00:00:00.000Z" };
    const next = applyHistoryPageResult(
      inspected,
      page([entry(2), refreshed], {
        hasMore: true,
        nextBeforeRevision: Revision.make(2),
      }),
    );
    expect(next.entries).toEqual([entry(4), { ...refreshed, content: "" }, entry(2)]);
    expect(next.nextBeforeRevision).toBe(2);
    expect(next.hasMore).toBe(true);
    const terminal = applyHistoryPageResult(next, page([entry(1)]));
    expect(terminal.entries.map((e) => e.revision)).toEqual([4, 3, 2, 1]);
    expect(terminal.hasMore).toBe(false);
    expect(terminal).not.toHaveProperty("nextBeforeRevision");
  });

  it("keeps existing data and cursor on page failure and permits a subsequent retry", () => {
    const previous = {
      entries: [entry(2, "exact body")],
      loading: true,
      hasMore: true,
      nextBeforeRevision: Revision.make(2),
      loadingRevisions: { "1": true },
      revisionErrors: { "3": "old error" },
    };
    const after = applyHistoryPageResult(previous, failed);
    expect(after).toEqual({ ...previous, loading: false, error: expect.any(String) });
    const retried = applyHistoryPageResult(after, page([entry(1)]));
    expect(retried.entries).toEqual([entry(2, "exact body"), entry(1)]);
    expect(retried.error).toBeNull();
    expect(retried.loadingRevisions).toEqual({ "1": true });
    expect(retried.revisionErrors).toEqual({ "3": "old error" });
  });

  it("clears only the requested revision's loader on failure or a nonmatching response; a retry heals only that row", () => {
    const initial: PersonaHistoryState = {
      entries: [entry(2), entry(1, "keep me")],
      hasMore: true,
      nextBeforeRevision: Revision.make(1),
      loadingRevisions: { "1": true, "2": true },
      revisionErrors: { "1": "other row" },
    };
    for (const response of [failed, page([entry(1, "wrong row")])]) {
      const after = applyInspectResult(initial, Revision.make(2), "2", response);
      expect(after).toEqual({
        ...initial,
        loadingRevisions: { "1": true },
        revisionErrors: { "1": "other row", "2": expect.any(String) },
      });
      const retried = applyInspectResult(
        after,
        Revision.make(2),
        "2",
        page([entry(2, "second body")]),
      );
      expect(retried).toEqual({
        ...initial,
        entries: [entry(2, "second body"), entry(1, "keep me")],
        loadingRevisions: { "1": true },
        revisionErrors: { "1": "other row" },
      });
    }
    expect(initial.loadingRevisions).toEqual({ "1": true, "2": true });
  });
});
