import { expect, it } from "@effect/vitest";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { MatterChange, MatterQuery } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { authorizeHumanSourceRead } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { ObservationQuery } from "../../../src/observation/awareness/observationQuery.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import {
  draft,
  principal,
  runtime,
  seedFeed,
  sideEffects,
  subscriptionId,
} from "./evidenceFeed.testkit.ts";

const decodeQuery = Schema.decodeEffect(MatterQuery);
const decodeChange = Schema.decodeUnknownEffect(MatterChange);

it.live(
  "keeps the Feed baseline silent and locates its next fact through the human projection",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const query = yield* ObservationQuery;
      const initial = yield* query.snapshot({ subscriptionId });
      expect(initial.events.some((event) => event.eventId === feed.baseline.eventId)).toBe(true);
      expect(initial.deliveries).toEqual([]);
      const { source, eventId } = yield* feed.add("new-route");
      const before = yield* sideEffects;
      const formal = yield* lookupFormalSource(source.sourceId);
      expect(formal).toMatchObject({
        sourceId: source.sourceId,
        revision: source.revision,
        publicationStatus: "committed",
        deletedAt: null,
        locator: { kind: "environment_event", subscriptionId, eventId },
      });
      if (!formal) throw new Error("Committed Feed source missing");
      expect(yield* authorizeHumanSourceRead(principal, formal)).toMatchObject({
        decision: "allow",
      });
      const snapshot = yield* query.snapshot({ subscriptionId });
      expect(snapshot.events.find((event) => event.eventId === eventId)).toMatchObject({
        eventId,
        subscriptionId,
        sourceRef: source,
      });
      expect(JSON.stringify(snapshot.events)).not.toContain("New timetable");
      expect(JSON.stringify(snapshot.events)).not.toContain("Announcement body");
      expect(yield* sideEffects).toEqual(before);
      expect(feed.requests()).toBe(2);
    }).pipe(Effect.provide(runtime)),
);

it.live(
  "rejects Feed evidence in preview, organize, whole draft edits and text append without mutation",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const { source } = yield* feed.add("no-smuggling");
      const created = yield* changeMatter(principal, {
        action: "organize",
        requestId: RequestId.make("organize-empty"),
        draft,
      });
      const injected = { ...draft, sources: [source] };
      const preview = yield* decodeQuery({ action: "preview", draft: injected });
      const before = yield* sideEffects;
      const sql = yield* SqlClient.SqlClient;
      const original = yield* sql`SELECT * FROM exodus_matters`;
      const receipts = yield* sql`SELECT * FROM exodus_matter_receipts`;
      expect(yield* queryMatters(principal, preview)).toEqual({ kind: "unavailable" });
      for (const input of [
        { action: "organize", requestId: "organize-feed", draft: injected },
        {
          action: "edit",
          requestId: "edit-feed",
          matterId: created.matterId,
          expectedVersion: created.version,
          draft: injected,
        },
        {
          action: "editText",
          requestId: "append-feed",
          matterId: created.matterId,
          expectedVersion: created.version,
          source,
          text: { ...draft.text, title: "Must roll back" },
        },
      ]) {
        const decoded = yield* decodeChange(input);
        expect(yield* Effect.flip(changeMatter(principal, decoded))).toMatchObject({
          _tag: "target_invalidated",
        });
        expect(yield* sql`SELECT * FROM exodus_matters`).toEqual(original);
        expect(yield* sql`SELECT * FROM exodus_matter_receipts`).toEqual(receipts);
      }
      expect(yield* sideEffects).toEqual(before);
      expect(feed.requests()).toBe(2);
    }).pipe(Effect.provide(runtime)),
);
