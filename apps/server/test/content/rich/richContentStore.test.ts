import { RichComponentId, RichViewId } from "@exodus/contracts/content";
import { EntityVersion, IsoDateTime } from "@exodus/contracts/protocol/identity";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  findViewById,
  listViewsByConversation,
  updateViewRevision,
} from "../../../src/content/rich/richContentStore.ts";
import {
  botId,
  insertBot,
  insertConversation,
  layer as database,
  mainCaller,
} from "../../access/session/Authorization.testkit.ts";

const timestamp = IsoDateTime.make("2026-11-26T00:00:00.000Z");

const seedViews = Effect.gen(function* () {
  yield* runMigrations();
  yield* insertBot(botId);
  yield* insertConversation(mainCaller.conversationId, "main", botId, null);
  const sql = yield* SqlClient.SqlClient;
  for (const viewId of ["view-z-first", "view-a-second"]) {
    yield* sql`INSERT INTO exodus_ui_views
      (view_id, author_kind, conversation_id, source_version, title, nodes_json, status, created_at, updated_at)
      VALUES (${viewId}, 'system', ${mainCaller.conversationId}, 1, 'Original',
        ${JSON.stringify([["text", { id: "original", text: "Original" }]])}, 'active', ${timestamp}, ${timestamp})`;
  }
});

it.effect("keeps insertion order for views sharing a timestamp instead of sorting random IDs", () =>
  Effect.gen(function* () {
    yield* seedViews;
    const views = yield* listViewsByConversation(mainCaller.conversationId);
    expect(views.map((view) => view.viewId)).toEqual(["view-z-first", "view-a-second"]);
    expect(views[0]?.createdAt).toBe(views[1]?.createdAt);
  }).pipe(Effect.provide(database)),
);

it.effect(
  "rejects a stale revision in the SQL write even after an earlier version check succeeds",
  () =>
    Effect.gen(function* () {
      yield* seedViews;
      const viewId = RichViewId.make("view-z-first");
      const snapshot = yield* findViewById(viewId);
      expect(snapshot?.sourceVersion).toBe(1);
      const first = yield* updateViewRevision({
        viewId,
        expectedVersion: EntityVersion.make(1),
        title: "Winner",
        state: {},
        nodes: [["text", { id: RichComponentId.make("winner"), text: "Winner" }]],
        referencedSources: [],
        updatedAt: timestamp,
      });
      expect(first?.sourceVersion).toBe(2);
      const stale = yield* updateViewRevision({
        viewId,
        expectedVersion: snapshot!.sourceVersion,
        title: "Stale",
        state: {},
        nodes: [["text", { id: RichComponentId.make("stale"), text: "Stale" }]],
        referencedSources: [],
        updatedAt: timestamp,
      });
      expect(stale).toBeUndefined();
      const final = yield* findViewById(viewId);
      expect(final?.sourceVersion).toBe(2);
      expect(final?.title).toBe("Winner");
      expect(final?.nodes).toEqual(first?.nodes);
    }).pipe(Effect.provide(database)),
);
