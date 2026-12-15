import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { BotId, RequestId, Revision } from "@exodus/contracts/protocol/identity";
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
import { insertBot } from "../../access/session/Authorization.testkit.ts";
import {
  admissionLayer,
  botId,
  messageId,
  threadId,
} from "../../execution/binding/Admission.testkit.ts";

const runtime = admissionLayer.pipe(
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
    expect(yield* sql`SELECT COUNT(*) AS n FROM exodus_command_receipts`).toEqual([{ n: 0 }]);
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
      sharedWith: [],
    });
    expect(yield* sql`SELECT COUNT(*) AS n FROM exodus_matters`).toEqual([{ n: 1 }]);
    expect(yield* sql`SELECT COUNT(*) AS n FROM orchestration_v2_effect_outbox`).toEqual([
      { n: 0 },
    ]);
    expect(yield* sql`SELECT COUNT(*) AS n FROM orchestration_v2_projection_runs`).toEqual([
      { n: 0 },
    ]);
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
      expect(view).toMatchObject({ kind: "open", text, sources: [], sharedWith: [] });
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
