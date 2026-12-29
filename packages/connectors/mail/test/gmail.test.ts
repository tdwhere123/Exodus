import * as NodeBuffer from "node:buffer";
import { describe, expect, it } from "vite-plus/test";

import {
  gmailConfigFromRecord,
  mailSourceDefinition,
  normalizeMailFilter,
} from "../src/definition.ts";
import { parseGmailHistory, parseGmailList, parseGmailMessage } from "../src/gmail.ts";

import {
  decodeGmailProgress,
  encodeGmailProgress,
  takeGmailHistory,
  type GmailProgress,
} from "../src/gmailProgress.ts";

describe("Gmail read-only contract", () => {
  it("round-trips canonical account, label and sender without storing a credential", () => {
    const targetKey = "gmail:acct-fixture";
    const filterDigest = normalizeMailFilter({
      accountId: "acct-fixture",
      label: "INBOX",
      sender: "a@EXAMPLE.invalid",
    });
    expect(gmailConfigFromRecord({ targetKey, filterDigest })).toEqual({
      accountId: "acct-fixture",
      label: "INBOX",
      sender: "a@example.invalid",
    });
    expect(mailSourceDefinition.trustTier).toBe("external_untrusted");
    expect(gmailConfigFromRecord({ targetKey: "gmail:wrong/path", filterDigest })).toBeUndefined();
    expect(
      gmailConfigFromRecord({
        targetKey,
        filterDigest: filterDigest.replace("a@example.invalid", "a@EXAMPLE.invalid"),
      }),
    ).toBeUndefined();
  });

  it("retains opaque decimal history IDs and separates deletions from changed messages", () => {
    const historyId = "98765432109876543210";
    expect(
      parseGmailHistory({
        historyId,
        nextPageToken: "next==",
        history: [
          {
            id: "34",
            messagesAdded: [{ message: { id: "one" } }, { message: { id: "two" } }],
            labelsRemoved: [{ message: { id: "one" } }, { message: { id: "three" } }],
            messagesDeleted: [{ message: { id: "two" } }],
          },
        ],
      }),
    ).toEqual({
      latestHistoryId: historyId,
      next: "next==",
      changes: [
        { historyId: "34", id: "one", kind: "added" },
        { historyId: "34", id: "three", kind: "match_current" },
        { historyId: "34", id: "two", kind: "deleted" },
      ],
    });
    expect(parseGmailHistory({ historyId: 42 })).toBeUndefined();
    expect(
      parseGmailHistory({ historyId, history: [{ id: "34", messagesAdded: [null] }] }),
    ).toBeUndefined();
    expect(parseGmailList({ messages: [{ id: "one" }, { id: "one" }] })).toEqual({
      next: null,
      ids: ["one"],
    });
    expect(parseGmailList({ nextPageToken: "bad\ntoken" })).toBeUndefined();
  });

  it("keeps bounded plain text and attachment metadata but no HTML or attachment data", () => {
    const part = (mimeType: string, text: string) => ({
      mimeType,
      body: { data: NodeBuffer.Buffer.from(text).toString("base64url") },
    });
    const message = parseGmailMessage({
      id: "one",
      threadId: "thread",
      internalDate: "1100",
      labelIds: ["INBOX"],
      payload: {
        mimeType: "multipart/mixed",
        headers: [
          { name: "From", value: "Test <a@example.invalid>" },
          { name: "Subject", value: "a\nb" },
        ],
        parts: [
          part("text/html", "<p>HTML_SENTINEL</p>"),
          part("text/plain", "message ".repeat(10_000)),
          { ...part("text/plain", "ATTACHMENT_SENTINEL"), filename: "note.txt" },
          {
            mimeType: "image/png",
            filename: "preview.png",
            body: { size: 97, attachmentId: "OPAQUE_FETCH_ID" },
          },
        ],
      },
    });
    expect(message?.text.length).toBe(1000);
    expect(message?.subject).toBe("a b");
    expect(message?.attachments).toEqual([
      { name: "note.txt", mimeType: "text/plain", bytes: null },
      { name: "preview.png", mimeType: "image/png", bytes: 97 },
    ]);
    expect(JSON.stringify(message)).not.toMatch(
      /HTML_SENTINEL|ATTACHMENT_SENTINEL|OPAQUE_FETCH_ID/,
    );
  });
});

describe("bounded Gmail history progress", () => {
  const current: GmailProgress = { start: "9007199254740993", page: null, partial: null };
  const firstPage = {
    historyId: "9007199254741000",
    nextPageToken: "second",
    history: [
      {
        id: "9007199254740994",
        messagesAdded: [{ message: { id: "one" } }, { message: { id: "two" } }],
      },
    ],
  };
  it("retains the start id across partial writes and advances only after all pages", () => {
    const first = takeGmailHistory(current, firstPage, 1)!;
    expect(first.changes.map((x) => x.id)).toEqual(["one"]);
    expect(first.caughtUp).toBe(false);
    const restored = decodeGmailProgress(encodeGmailProgress(first.next))!;
    expect(restored.start).toBe(current.start);
    const second = takeGmailHistory(restored, firstPage, 1)!;
    expect(second.changes.map((x) => x.id)).toEqual(["two"]);
    expect(second.next).toEqual({ ...current, page: "second" });
    expect(takeGmailHistory(second.next, { historyId: "9007199254741003" }, 1)).toEqual({
      changes: [],
      next: { start: "9007199254741003", page: null, partial: null },
      caughtUp: true,
    });
  });
  it("resumes the exact prefix when the last page grows across restart", () => {
    const before = { ...firstPage, nextPageToken: undefined };
    const first = takeGmailHistory(current, before, 1)!;
    const reopened = decodeGmailProgress(encodeGmailProgress(first.next))!;
    const later = {
      ...before,
      historyId: "9007199254741005",
      history: [
        ...before.history,
        { id: "9007199254741004", messagesDeleted: [{ message: { id: "one" } }] },
        { id: "9007199254741005", messagesAdded: [{ message: { id: "three" } }] },
      ],
    };
    const second = takeGmailHistory(reopened, later, 2)!;
    expect(second.changes).toEqual([
      { historyId: "9007199254740994", id: "two", kind: "added" },
      { historyId: "9007199254741004", id: "one", kind: "deleted" },
    ]);
    const third = takeGmailHistory(second.next, later, 1)!;
    expect(third.changes.map((change) => change.id)).toEqual(["three"]);
    expect(third.next.start).toBe("9007199254741005");
    expect(third.caughtUp).toBe(true);
  });
  it("fails closed if the already committed prefix changes or a provider cursor regresses", () => {
    const first = takeGmailHistory(current, firstPage, 1)!;
    expect(takeGmailHistory(first.next, { ...firstPage, history: [] }, 1)).toBeUndefined();
    expect(takeGmailHistory(current, { historyId: "9007199254740992" }, 1)).toBeUndefined();
    expect(decodeGmailProgress('gmail:v2:{"start":"20","partial":null}')).toBeUndefined();
  });
  it("keeps a bounded recovery window bound to an unfinished page and its original anchor", () => {
    const window = { until: firstPage.historyId, openedAfterVersion: 7 };
    const pending = { ...current, continuity: "process:1", page: "second", window };
    expect(decodeGmailProgress(encodeGmailProgress(pending))).toEqual(pending);
    expect(decodeGmailProgress(encodeGmailProgress({ ...pending, page: null }))).toBeUndefined();
    expect(
      decodeGmailProgress(encodeGmailProgress({ ...pending, window: { ...window, until: "90" } })),
    ).toBeUndefined();
    expect(takeGmailHistory(pending, { historyId: current.start }, 2)).toBeUndefined();
  });
});
