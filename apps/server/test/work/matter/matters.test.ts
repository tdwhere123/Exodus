import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  BindingId,
  BotId,
  ConversationId,
  MessageId,
  RequestId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import type { MatterDraft } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import {
  mainMessageSourceId,
  publishMainUserMessage,
} from "../../../src/source/reader/mainMessageSources.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { sharedMatters } from "../../../src/work/matter/sharedMatters.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import {
  insertBinding,
  insertBot,
  insertConversation,
} from "../../access/session/Authorization.testkit.ts";
import {
  admissionLayer,
  botId,
  messageId,
  threadId,
} from "../../execution/binding/Admission.testkit.ts";

const runtime = Layer.merge(admissionLayer, SourceAuthorization.layer).pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "matter-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const principal = verifyHumanOperatePrincipal({
  subject: "local-user",
  sessionId: "matter-session",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;
const peer = BotId.make("bot:peer");
const source = { sourceId: mainMessageSourceId(messageId), revision: Revision.make(1) };
const draft = {
  text: {
    title: "Private travel plans",
    goal: "Visit a relative",
    decisions: "Personal ceiling 8000",
    progress: "Hotel shortlisted",
    next: "Check trains",
    questions: ["Discuss the medical appointment?"],
  },
  sources: [source],
  documentIds: [],
} satisfies MatterDraft;
const organize = { action: "organize", requestId: RequestId.make("organize"), draft } as const;
const seed = Effect.fn("MatterTest.seed")(function* () {
  yield* insertBot(botId);
  yield* insertBot(peer);
  yield* publishMainUserMessage({
    botId,
    projectId: null,
    threadId,
    messageId,
    text: "Do not share my private travel notes.",
    createdAt: "2026-10-14T00:00:00.000Z",
  });
  return yield* SqlClient.SqlClient;
});

it.effect("previews without storage and admits a confirmed chat matter once without dispatch", () =>
  Effect.gen(function* () {
    const sql = yield* seed();
    expect(yield* queryMatters(principal, { action: "preview", draft })).toEqual({
      kind: "preview",
      draft,
    });
    expect(yield* sql`SELECT COUNT(*) AS n FROM exodus_matters`).toEqual([{ n: 0 }]);
    expect(
      yield* sql`SELECT COUNT(*) AS n FROM exodus_command_receipts WHERE request_id IS NOT NULL`,
    ).toEqual([{ n: 0 }]);
    const created = yield* changeMatter(principal, organize);
    expect(created.version).toBe(1);
    expect(yield* changeMatter(principal, organize)).toEqual(created);
    expect(
      yield* Effect.flip(
        changeMatter(principal, {
          ...organize,
          draft: { ...draft, text: { ...draft.text, title: "Different matter" } },
        }),
      ),
    ).toMatchObject({ _tag: "request_conflict" });
    expect(
      yield* queryMatters(principal, { action: "open", matterId: created.matterId }),
    ).toMatchObject({
      kind: "open",
      text: draft.text,
      sources: [source],
      shares: [],
    });
    expect(yield* sql`SELECT COUNT(*) AS n FROM exodus_matters`).toEqual([{ n: 1 }]);
    expect(yield* sql`SELECT COUNT(*) AS n FROM exodus_effect_outbox`).toEqual([{ n: 0 }]);
    expect(yield* sql`SELECT COUNT(*) AS n FROM exodus_runs`).toEqual([{ n: 0 }]);
  }).pipe(Effect.provide(runtime)),
);

it.effect(
  "discloses only approved text to one Bot and rechecks an old open target after revocation",
  () =>
    Effect.gen(function* () {
      yield* seed();
      const { matterId, version } = yield* changeMatter(principal, organize);
      const open = { action: "open", matterId, botId: peer } as const;
      const list = { action: "list", history: false, botId: peer } as const;
      expect(yield* queryMatters(principal, open)).toEqual({ kind: "unavailable" });
      const text = {
        title: "Train options",
        goal: "Compare travel times",
        decisions: "Rail only",
        progress: "",
        next: "Check schedules",
        questions: ["Morning or evening?"],
      };
      const shared = yield* changeMatter(principal, {
        action: "share",
        requestId: RequestId.make("share"),
        matterId,
        expectedVersion: version,
        botId: peer,
        text,
      });
      const view = yield* queryMatters(principal, open);
      expect(view).toMatchObject({ kind: "open", text, sources: [], shares: [] });
      const cards = yield* queryMatters(principal, list);
      expect(cards).toMatchObject({
        kind: "list",
        items: [{ matterId, title: text.title, questions: text.questions, outputs: [] }],
      });
      for (const privateValue of [
        draft.text.title,
        draft.text.decisions,
        draft.text.questions[0]!,
        source.sourceId,
      ]) {
        expect(JSON.stringify([view, cards])).not.toContain(privateValue);
      }
      expect(yield* queryMatters(principal, { ...open, botId })).toEqual({ kind: "unavailable" });
      yield* changeMatter(principal, {
        action: "revoke",
        requestId: RequestId.make("revoke"),
        matterId,
        botId: peer,
        expectedVersion: shared.version,
      });
      expect(yield* queryMatters(principal, open)).toEqual({ kind: "unavailable" });
      expect(yield* queryMatters(principal, list)).toEqual({ kind: "list", items: [] });
      expect(yield* queryMatters(principal, { action: "open", matterId })).toMatchObject({
        kind: "open",
        text: draft.text,
        sources: [source],
      });
    }).pipe(Effect.provide(runtime)),
);

it.effect("archives and resumes the same matter only at the current version", () =>
  Effect.gen(function* () {
    yield* seed();
    const { matterId, version } = yield* changeMatter(principal, organize);
    const completed = yield* changeMatter(principal, {
      action: "status",
      requestId: RequestId.make("complete"),
      matterId,
      expectedVersion: version,
      status: "completed",
    });
    expect(yield* queryMatters(principal, { action: "list", history: false })).toEqual({
      kind: "list",
      items: [],
    });
    expect(yield* queryMatters(principal, { action: "list", history: true })).toMatchObject({
      kind: "list",
      items: [{ matterId, status: "completed", version: completed.version }],
    });
    expect(
      yield* Effect.flip(
        changeMatter(principal, {
          action: "edit",
          requestId: RequestId.make("stale"),
          matterId,
          expectedVersion: version,
          draft,
        }),
      ),
    ).toMatchObject({ _tag: "version_conflict" });
    yield* Effect.flip(
      changeMatter(principal, {
        action: "undo",
        requestId: RequestId.make("late-undo"),
        matterId,
        expectedVersion: completed.version,
      }),
    );
    const resumed = yield* changeMatter(principal, {
      action: "status",
      requestId: RequestId.make("resume"),
      matterId,
      expectedVersion: completed.version,
      status: "active",
    });
    expect(resumed.matterId).toBe(matterId);
    expect(yield* queryMatters(principal, { action: "list", history: true })).toEqual({
      kind: "list",
      items: [],
    });
    expect(yield* queryMatters(principal, { action: "open", matterId })).toMatchObject({
      kind: "open",
      card: { matterId, status: "active", version: resumed.version },
      text: draft.text,
      sources: [source],
    });
  }).pipe(Effect.provide(runtime)),
);

it.effect("undoing the original organization leaves its Main source intact", () =>
  Effect.gen(function* () {
    const sql = yield* seed();
    const { matterId, version } = yield* changeMatter(principal, organize);
    yield* changeMatter(principal, {
      action: "undo",
      requestId: RequestId.make("undo"),
      matterId,
      expectedVersion: version,
    });
    expect(yield* queryMatters(principal, { action: "open", matterId })).toEqual({
      kind: "unavailable",
    });
    expect(
      yield* sql`SELECT native_id AS messageId, revision, deleted_at AS deletedAt
      FROM exodus_source_refs WHERE source_id=${source.sourceId}`,
    ).toEqual([{ messageId, revision: 1, deletedAt: null }]);
  }).pipe(Effect.provide(runtime)),
);

it.effect(
  "drops stale source links from the user record and refuses to organize a stale preview",
  () =>
    Effect.gen(function* () {
      const sql = yield* seed();
      const { matterId } = yield* changeMatter(principal, organize);
      yield* sql`UPDATE exodus_source_refs SET revision=revision+1 WHERE source_id=${source.sourceId}`;
      expect(yield* queryMatters(principal, { action: "open", matterId })).toMatchObject({
        kind: "open",
        text: draft.text,
        sources: [],
      });
      expect(yield* queryMatters(principal, { action: "preview", draft })).toEqual({
        kind: "unavailable",
      });
      expect(
        yield* Effect.flip(
          changeMatter(principal, { ...organize, requestId: RequestId.make("another") }),
        ),
      ).toMatchObject({ _tag: "target_invalidated" });
    }).pipe(Effect.provide(runtime)),
);

it.effect("keeps proposals separate until human review and retires stale share keys", () =>
  Effect.gen(function* () {
    const sql = yield* seed();
    const { matterId, version } = yield* changeMatter(principal, organize);
    const open = { action: "open", matterId } as const;
    const empty = { snapshotId: null, progress: null, next: null };
    const text = {
      title: "Schedules",
      goal: "",
      decisions: "",
      progress: "",
      next: "",
      questions: [],
    };
    const share = { action: "share", botId: peer, matterId, text } as const;
    expect(yield* sharedMatters(peer, empty)).toEqual([]);
    yield* changeMatter(principal, {
      ...share,
      expectedVersion: version,
      requestId: RequestId.make("share"),
    });
    const retrieve = Effect.gen(function* () {
      const list = yield* sharedMatters(peer, empty);
      if (!list?.[0] || !("snapshotId" in list[0])) throw new Error("Missing share");
      return list[0].snapshotId;
    });
    const snapshotId = yield* retrieve;
    const inspect = { ...empty, snapshotId };
    expect(yield* sharedMatters(botId, inspect)).toBeNull();
    expect(yield* sharedMatters(peer, inspect)).toEqual([
      { snapshotId, title: text.title, text, pending: false },
    ]);
    const suggestion = { snapshotId, progress: "Timetable ready", next: "Pick train" };
    for (let i = 0; i < 2; i++)
      expect(yield* sql.withTransaction(sharedMatters(peer, suggestion))).toMatchObject([
        { pending: true },
      ]);
    expect(yield* sharedMatters(peer, { ...suggestion, next: "Overwrite" })).toBeNull();
    expect(yield* queryMatters(principal, open)).toMatchObject({
      text: draft.text,
      card: { version: 3, pendingSuggestions: 1 },
      shares: [{ snapshotId, suggestion: { next: suggestion.next } }],
    });
    const review = {
      action: "review",
      decision: "accept",
      matterId,
      botId: peer,
      snapshotId,
      expectedVersion: 3,
      requestId: RequestId.make("accept"),
    } as const;
    expect(
      yield* Effect.flip(
        changeMatter(principal, {
          ...review,
          expectedVersion: 2,
          requestId: RequestId.make("stale"),
        }),
      ),
    ).toMatchObject({ _tag: "version_conflict" });
    const accepted = yield* changeMatter(principal, review);
    expect(yield* changeMatter(principal, review)).toEqual(accepted);
    const updated = {
      ...draft.text,
      next: suggestion.next,
      progress: draft.text.progress + "\n" + suggestion.progress,
    };
    expect(yield* queryMatters(principal, open)).toMatchObject({
      text: updated,
      sources: [source],
    });
    expect(yield* sharedMatters(peer, suggestion)).toBeNull();
    const second = yield* retrieve;
    expect(yield* sharedMatters(peer, { ...inspect, snapshotId: second })).toMatchObject([
      { text, pending: false },
    ]);
    yield* sharedMatters(peer, { ...suggestion, snapshotId: second });
    yield* changeMatter(principal, {
      ...review,
      decision: "dismiss",
      snapshotId: second,
      expectedVersion: 5,
      requestId: RequestId.make("dismiss"),
    });
    expect(yield* queryMatters(principal, open)).toMatchObject({
      text: updated,
      shares: [{ suggestion: null }],
    });
    const third = yield* retrieve;
    yield* sharedMatters(peer, { ...suggestion, snapshotId: third });
    yield* changeMatter(principal, {
      action: "revoke",
      botId: peer,
      matterId,
      expectedVersion: 7,
      requestId: RequestId.make("remove"),
    });
    expect(yield* sharedMatters(peer, empty)).toEqual([]);
    yield* changeMatter(principal, {
      ...share,
      expectedVersion: 8,
      requestId: RequestId.make("reshare"),
    });
    expect(yield* sharedMatters(peer, { ...suggestion, snapshotId: third })).toBeNull();
    expect(yield* queryMatters(principal, open)).toMatchObject({ shares: [{ suggestion: null }] });
  }).pipe(Effect.provide(runtime)),
);

it.effect("keeps the original receipt after edits and stops returning it for stale sources", () =>
  Effect.gen(function* () {
    const sql = yield* seed();
    const { matterId, version } = yield* changeMatter(principal, organize);
    const text = { ...draft.text, title: "Latest", next: "New plan" };
    const edit = {
      action: "editText",
      expectedVersion: version,
      requestId: RequestId.make("update-text"),
      matterId,
      text,
    } as const;
    yield* changeMatter(principal, edit);
    expect(yield* changeMatter(principal, edit)).toEqual({ matterId, version: 2 });
    const query = { action: "receipts", sources: [source] } as const;
    expect(yield* queryMatters(principal, query)).toEqual({
      kind: "receipts",
      items: [
        {
          matterId,
          source,
          version: 1,
          title: draft.text.title,
          goal: draft.text.goal,
          next: draft.text.next,
        },
      ],
    });
    expect(yield* queryMatters(principal, { action: "open", matterId })).toMatchObject({
      text,
      sources: [source],
    });
    expect(
      yield* Effect.flip(
        changeMatter(principal, { ...edit, requestId: RequestId.make("stale-edit") }),
      ),
    ).toMatchObject({ _tag: "version_conflict" });
    yield* sql`UPDATE exodus_source_refs SET revision=revision+1 WHERE source_id=${source.sourceId}`;
    expect(yield* queryMatters(principal, query)).toEqual({ kind: "receipts", items: [] });
    expect(
      yield* Effect.flip(
        changeMatter(principal, {
          ...edit,
          source,
          expectedVersion: 2,
          requestId: RequestId.make("bad-append"),
        }),
      ),
    ).toMatchObject({ _tag: "target_invalidated" });
  }).pipe(Effect.provide(runtime)),
);

it.effect(
  "anchors one card and links only the selected nonadjacent messages without sharing them",
  () =>
    Effect.gen(function* () {
      const sql = yield* seed();
      const conversationId = ConversationId.make("conversation:options");
      const bindingId = BindingId.make("binding:options");
      yield* insertConversation(conversationId, "main", botId, null);
      yield* insertBinding({
        conversationId,
        bindingId,
        botId,
        threadId,
        kind: "bot_main",
        projectId: null,
      });
      const publish = Effect.fn("MatterTest.option")(function* (ordinal: number, text: string) {
        const id = MessageId.make(`message:option-${ordinal}`);
        const at = `2026-10-14T00:0${ordinal}:00.000Z`;
        yield* publishMainUserMessage({
          botId,
          projectId: null,
          threadId,
          messageId: id,
          text,
          createdAt: at,
        });
        const item = `option-${ordinal}`;
        yield* sql`INSERT INTO exodus_timeline_items (turn_item_id, thread_id, payload_json)
        VALUES (${item}, ${threadId}, json_object(
          'id', ${item}, 'ordinal', ${ordinal}, 'type', 'user_message', 'status', 'completed',
          'updatedAt', ${at}, 'messageId', ${id}, 'text', ${text}))`;
        return { sourceId: mainMessageSourceId(id), revision: Revision.make(1) };
      });
      const options = yield* publish(1, "Option one: fly. Option two: take the train.");
      const privateNote = yield* publish(2, "Unrelated private appointment");
      const choice = yield* publish(3, "Take the second option, but do not book.");
      const selection = {
        ...draft,
        text: { ...draft.text, decisions: "Train only. Do not book.", next: "Compare fares" },
        sources: [choice, options],
      };
      const saved = yield* changeMatter(principal, { ...organize, draft: selection });
      const opened = yield* queryMatters(principal, { action: "open", matterId: saved.matterId });
      expect(opened).toMatchObject({
        kind: "open",
        text: selection.text,
        sources: selection.sources,
        shares: [],
        discussions: [
          { source: choice, conversationId, bindingId, turnItemId: "option-3" },
          { source: options, conversationId, bindingId, turnItemId: "option-1" },
        ],
      });
      expect(JSON.stringify(opened)).not.toContain(privateNote.sourceId);
      expect(
        yield* queryMatters(principal, {
          action: "receipts",
          sources: [options, privateNote, choice],
        }),
      ).toMatchObject({ kind: "receipts", items: [{ ...saved, source: choice }] });
      expect(yield* sharedMatters(botId, { snapshotId: null, progress: null, next: null })).toEqual(
        [],
      );
      yield* changeMatter(principal, {
        action: "undo",
        requestId: RequestId.make("undo-options"),
        matterId: saved.matterId,
        expectedVersion: saved.version,
      });
      expect(
        yield* queryMatters(principal, { action: "receipts", sources: selection.sources }),
      ).toEqual({ kind: "receipts", items: [] });
      expect(
        yield* sql`SELECT COUNT(*) AS n FROM exodus_timeline_items WHERE thread_id=${threadId}`,
      ).toEqual([{ n: 3 }]);
    }).pipe(Effect.provide(runtime)),
);

it.effect("links a confirmed follow-up once and leaves the first card intact", () =>
  Effect.gen(function* () {
    const sql = yield* seed();
    const conversationId = ConversationId.make("conversation:trip");
    const bindingId = BindingId.make("binding:trip");
    yield* insertConversation(conversationId, "main", botId, null);
    yield* insertBinding({
      conversationId,
      bindingId,
      botId,
      threadId,
      kind: "bot_main",
      projectId: null,
    });
    yield* sql`INSERT INTO exodus_timeline_items (turn_item_id, thread_id, payload_json)
      VALUES ('trip-origin', ${threadId}, json_object(
        'id', 'trip-origin', 'ordinal', 1, 'type', 'user_message', 'status', 'completed',
        'updatedAt', '2026-10-14T00:00:00.000Z', 'messageId', ${messageId}))`;
    const replyId = MessageId.make("message:reply");
    yield* publishMainUserMessage({
      botId,
      projectId: null,
      threadId,
      messageId: replyId,
      text: "Book the train",
      createdAt: "2026-10-15T00:00:00.000Z",
    });
    const reply = { sourceId: mainMessageSourceId(replyId), revision: Revision.make(1) };
    const { matterId, version } = yield* changeMatter(principal, organize);
    const update = {
      action: "editText",
      requestId: RequestId.make("add-reply"),
      matterId,
      expectedVersion: version,
      source: reply,
      text: { ...draft.text, progress: "Book the train" },
    } as const;
    yield* changeMatter(principal, update);
    expect(yield* changeMatter(principal, update)).toEqual({ matterId, version: 2 });
    expect(
      yield* queryMatters(principal, { action: "receipts", sources: [source, reply] }),
    ).toMatchObject({
      kind: "receipts",
      items: [
        { matterId, version: 1, source },
        { matterId, version: 2, source: reply },
      ],
    });
    expect(yield* queryMatters(principal, { action: "open", matterId })).toMatchObject({
      kind: "open",
      text: update.text,
      sources: [source, reply],
      discussions: [{ source, conversationId, bindingId, turnItemId: "trip-origin", messageId }],
    });
  }).pipe(Effect.provide(runtime)),
);
