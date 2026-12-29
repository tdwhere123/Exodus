import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";
import { makeGmailSync, type GmailOperation, type GmailExchange } from "../src/gmailSync.ts";

const config = { accountId: "synthetic", label: "INBOX", sender: "test@example.invalid" };
const message = (id: string, labelIds = ["INBOX"]) => ({
  id,
  threadId: "t1",
  labelIds,
  payload: { headers: [{ name: "From", value: "Test <test@example.invalid>" }] },
});
const okay = (body: unknown) => ({ status: 200, body }) as const;

describe("Gmail sync against a scripted read-only exchange", () => {
  it.effect("keeps the previous checkpoint when filter metadata is malformed", () =>
    Effect.gen(function* () {
      const prior = { start: "100", page: null, partial: null };
      for (const invalid of [
        { labelIds: null },
        { labelIds: [false] },
        { payload: { headers: {} } },
      ]) {
        const sync = makeGmailSync((_config, _scope, op) =>
          Effect.succeed(
            okay(
              op.kind === "history"
                ? {
                    historyId: "101",
                    history: [{ id: "101", labelsAdded: [{ message: { id: "one" } }] }],
                  }
                : { ...message("one"), ...invalid },
            ),
          ),
        );
        expect(yield* Effect.flip(sync(config, "fixture", prior, 4))).toEqual({
          _tag: "transient_unavailable",
        });
      }
    }),
  );

  it.effect(
    "captures an anchor before snapshot, then collects each history page and label removal",
    () =>
      Effect.gen(function* () {
        const ops: GmailOperation[] = [];
        const get: GmailExchange = (_config, _scope, op) =>
          Effect.sync(() => {
            ops.push(op);
            if (op.kind === "profile") return okay({ historyId: "100" });
            if (op.kind === "list")
              return okay({ messages: [{ id: "old" }], nextPageToken: "snapshot-more" });
            if (op.kind === "message" || op.kind === "message_metadata")
              return okay(message(op.id, op.id === "old-hidden" ? [] : ["INBOX"]));
            return op.page === null
              ? okay({
                  historyId: "103",
                  nextPageToken: "next",
                  history: [{ id: "101", messagesAdded: [{ message: { id: "new" } }] }],
                })
              : okay({
                  historyId: "103",
                  history: [
                    {
                      id: "103",
                      labelsRemoved: [{ message: { id: "old-hidden" } }],
                      messagesDeleted: [{ message: { id: "old" } }],
                    },
                  ],
                });
          });
        const sync = makeGmailSync(get);
        const seed = yield* sync(config, "fixture", null, 4);
        expect(ops.slice(0, 3).map((x) => x.kind)).toEqual(["profile", "list", "message"]);
        expect(seed).toMatchObject({
          mode: "snapshot",
          snapshotTruncated: true,
          next: { start: "100" },
        });
        const first = yield* sync(config, "fixture", seed.next, 4);
        expect(first).toMatchObject({
          mode: "incremental",
          changes: [{ id: "new", kind: "matched" }],
          next: { start: "100", page: "next" },
          caughtUp: false,
        });
        const second = yield* sync(config, "fixture", first.next, 4);
        expect(second).toMatchObject({
          mode: "incremental",
          changes: [
            { id: "old", kind: "removed", historyId: "103" },
            { id: "old-hidden", kind: "outside_filter", historyId: "103" },
          ],
          next: { start: "103", page: null },
          caughtUp: true,
        });
      }),
  );

  it.effect(
    "records history expiration through a fresh snapshot and does not treat auth failures as empty mail",
    () =>
      Effect.gen(function* () {
        const prior = { start: "100", page: null, partial: null };
        const get: GmailExchange = (_config, _scope, op) =>
          Effect.succeed(
            op.kind === "history"
              ? { status: 404 }
              : okay(op.kind === "profile" ? { historyId: "110" } : {}),
          );
        expect(yield* makeGmailSync(get)(config, "fixture", prior, 4)).toMatchObject({
          mode: "snapshot",
          historyGap: "gmail_history_expired",
          next: { start: "110" },
        });
        const revoked: GmailExchange = () => Effect.fail({ _tag: "auth_failed" });
        expect(yield* Effect.flip(makeGmailSync(revoked)(config, "fixture", prior, 4))).toEqual({
          _tag: "auth_failed",
        });
      }),
  );
});

it.effect("retains bounded metadata and reaches later mail after one oversized message", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const get: GmailExchange = (_config, _scope, op) => {
      if (op.kind === "history")
        return Effect.succeed(
          okay({
            historyId: "110",
            history: [
              {
                id: "110",
                messagesAdded: [{ message: { id: "large" } }, { message: { id: "normal" } }],
              },
            ],
          }),
        );
      if (op.kind === "message" || op.kind === "message_metadata") {
        calls.push(op.kind + ":" + op.id);
        if (op.kind === "message" && op.id === "large")
          return Effect.fail({ _tag: "response_too_large" });
        return Effect.succeed(
          okay({
            ...message(op.id),
            payload: {
              ...message(op.id).payload,
              mimeType: "text/plain",
              body: { data: "aGVsbG8" },
            },
          }),
        );
      }
      return Effect.fail({ _tag: "transient_unavailable" });
    };
    const result = yield* makeGmailSync(get)(
      config,
      "fixture",
      { start: "100", page: null, partial: null },
      4,
    );
    expect(calls).toEqual(["message:large", "message_metadata:large", "message:normal"]);
    expect(result).toMatchObject({
      mode: "incremental",
      caughtUp: true,
      next: { start: "110" },
      changes: [
        {
          id: "large",
          kind: "matched",
          message: { contentCoverage: "metadata_only", text: "", attachments: [] },
        },
        {
          id: "normal",
          kind: "matched",
          message: { contentCoverage: "bounded_preview", text: "hello" },
        },
      ],
    });
  }),
);
