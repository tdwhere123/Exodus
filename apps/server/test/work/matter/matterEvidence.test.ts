import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  MessageId,
  ObservationEventId,
  Revision,
  SourceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { MatterChange, MatterQuery } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { ObservationQuery } from "../../../src/observation/awareness/observationQuery.ts";
import { readExactObservationSummary } from "../../../src/observation/awareness/observationFocus.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import {
  mainMessageSourceId,
  publishMainUserMessage,
} from "../../../src/source/reader/mainMessageSources.ts";
import {
  createFormalSource,
  tombstoneFormalSource,
} from "../../../src/source/reader/sourceStore.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { sharedMatters } from "../../../src/work/matter/sharedMatters.ts";
import {
  at,
  database,
  draft,
  host,
  peer,
  principal,
  runtime,
  seedFeed,
  sideEffects,
  subscriptionId,
  text,
} from "./evidenceFeed.testkit.ts";

const decodeChange = Schema.decodeUnknownEffect(MatterChange);
const decodeQuery = Schema.decodeUnknownEffect(MatterQuery);
const change = Effect.fn("MatterEvidenceTest.change")(function* (input: unknown) {
  return yield* changeMatter(principal, yield* decodeChange(input));
});
const query = Effect.fn("MatterEvidenceTest.query")(function* (input: unknown) {
  return yield* queryMatters(principal, yield* decodeQuery(input));
});
const create = (
  requestId: string,
  title = text.title,
  sources: readonly SourceRevisionRef[] = [],
) =>
  change({ action: "organize", requestId, draft: { ...draft, text: { ...text, title }, sources } });
const evidenceQuery = (source: SourceRevisionRef) => query({ action: "evidenceMatters", source });

it.live("reopens the same database and reconciles a lost link receipt after unlinking", () =>
  Effect.gen(function* () {
    const saved = yield* Effect.gen(function* () {
      const feed = yield* seedFeed();
      const { source } = yield* feed.add("reopen");
      const a = yield* create("create-a", "A");
      const b = yield* create("create-b", "B");
      const request = {
        action: "linkEvidence",
        requestId: "link-a",
        matterId: a.matterId,
        expectedVersion: a.version,
        source,
      };
      const receipt = yield* change(request);
      const linkedB = yield* change({ ...request, requestId: "link-b", matterId: b.matterId });
      yield* change({
        ...request,
        action: "unlinkEvidence",
        requestId: "unlink-a",
        expectedVersion: receipt.version,
      });
      return { request, receipt, linkedB, counts: yield* sideEffects };
    }).pipe(Effect.provide(database));
    yield* Effect.gen(function* () {
      expect(yield* change(saved.request)).toEqual(saved.receipt);
      expect(yield* evidenceQuery(saved.request.source)).toEqual({
        kind: "evidenceMatters",
        items: [{ ...saved.linkedB, title: "B" }],
      });
      expect(yield* sideEffects).toEqual(saved.counts);
    }).pipe(Effect.provide(database));
  }).pipe(Effect.provide(host)),
);

it.live(
  "links one Feed revision to A and B and never revives A through a replayed link receipt",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const { source, eventId } = yield* feed.add("shared-evidence");
      const a = yield* create("create-a", "Route A");
      const b = yield* create("create-b", "Route B");
      const sql = yield* SqlClient.SqlClient;
      const before = yield* sideEffects;
      const receipts = yield* sql`SELECT * FROM exodus_matter_receipts`;
      const linkA = {
        action: "linkEvidence",
        requestId: "link-a",
        matterId: a.matterId,
        expectedVersion: a.version,
        source,
      };
      const linkedA = yield* change(linkA);
      expect(linkedA).toEqual({ matterId: a.matterId, version: a.version + 1 });
      // Discarding the first transport response must not execute the write again.
      expect(yield* change(linkA)).toEqual(linkedA);
      expect(
        yield* Effect.flip(
          change({ ...linkA, source: { ...source, revision: Revision.make(source.revision + 1) } }),
        ),
      ).toMatchObject({ _tag: "request_conflict" });
      const duplicate = yield* change({
        ...linkA,
        requestId: "duplicate-a",
        expectedVersion: linkedA.version,
      });
      expect(duplicate).toEqual(linkedA);
      const linkedB = yield* change({
        ...linkA,
        requestId: "link-b",
        matterId: b.matterId,
        expectedVersion: b.version,
      });
      const both = yield* evidenceQuery(source);
      expect(both).toEqual({
        kind: "evidenceMatters",
        items: expect.arrayContaining([
          { matterId: a.matterId, title: "Route A", version: linkedA.version },
          { matterId: b.matterId, title: "Route B", version: linkedB.version },
        ]),
      });
      expect("items" in both ? both.items : undefined).toHaveLength(2);
      for (const matter of [a, b]) {
        expect(yield* query({ action: "open", matterId: matter.matterId })).toMatchObject({
          kind: "open",
          sources: [],
          discussions: [],
          evidence: [{ source, subscriptionId, eventId }],
        });
      }
      const removed = yield* change({
        action: "unlinkEvidence",
        requestId: "unlink-a",
        matterId: a.matterId,
        expectedVersion: linkedA.version,
        source,
      });
      expect(yield* change(linkA)).toEqual(linkedA);
      expect(
        yield* Effect.flip(
          change({
            action: "edit",
            requestId: "old-editor-restore",
            matterId: a.matterId,
            expectedVersion: removed.version,
            draft: { ...draft, sources: [source] },
          }),
        ),
      ).toMatchObject({ _tag: "target_invalidated" });
      expect(yield* query({ action: "open", matterId: a.matterId })).toMatchObject({
        card: { version: removed.version },
        evidence: [],
        text: { ...text, title: "Route A" },
      });
      expect(yield* evidenceQuery(source)).toEqual({
        kind: "evidenceMatters",
        items: [{ matterId: b.matterId, title: "Route B", version: linkedB.version }],
      });
      expect(yield* query({ action: "receipts", sources: [source] })).toEqual({
        kind: "receipts",
        items: [],
      });
      expect(yield* sql`SELECT * FROM exodus_matter_receipts`).toEqual(receipts);
      expect(yield* sideEffects).toEqual(before);
      expect(feed.requests()).toBe(2);
    }).pipe(Effect.provide(runtime)),
);

it.live(
  "preserves evidence while editing text and rejects stale versions and new sources from old write paths",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const first = yield* feed.add("first");
      const second = yield* feed.add("second");
      const original = yield* create("create-edit");
      const linked = yield* change({
        action: "linkEvidence",
        requestId: "link-edit",
        matterId: original.matterId,
        expectedVersion: original.version,
        source: first.source,
      });
      const before = yield* sideEffects;
      const editedText = { ...text, progress: "Human edits must survive" };
      const edited = yield* change({
        action: "editText",
        requestId: "edit-text",
        matterId: original.matterId,
        expectedVersion: linked.version,
        text: editedText,
      });
      expect(
        yield* Effect.flip(
          change({
            action: "linkEvidence",
            requestId: "stale-link",
            matterId: original.matterId,
            expectedVersion: linked.version,
            source: second.source,
          }),
        ),
      ).toMatchObject({ _tag: "version_conflict" });
      const fullText = { ...editedText, next: "Old editor changes only the draft fields it knows" };
      const full = yield* change({
        action: "edit",
        requestId: "legacy-edit",
        matterId: original.matterId,
        expectedVersion: edited.version,
        draft: { ...draft, text: fullText },
      });
      const sql = yield* SqlClient.SqlClient;
      const stored = yield* sql`SELECT * FROM exodus_matters`;
      for (const input of [
        {
          action: "edit",
          requestId: "smuggle-full",
          matterId: original.matterId,
          expectedVersion: full.version,
          draft: { ...draft, text: fullText, sources: [first.source, second.source] },
        },
        {
          action: "editText",
          requestId: "smuggle-text",
          matterId: original.matterId,
          expectedVersion: full.version,
          text: fullText,
          source: second.source,
        },
      ]) {
        expect(yield* Effect.flip(change(input))).toMatchObject({ _tag: "target_invalidated" });
        expect(yield* sql`SELECT * FROM exodus_matters`).toEqual(stored);
      }
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        card: { version: full.version },
        text: fullText,
        sources: [],
        evidence: [{ source: first.source, subscriptionId, eventId: first.eventId }],
      });
      expect(yield* evidenceQuery(second.source)).toEqual({ kind: "evidenceMatters", items: [] });
      expect(yield* sideEffects).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);

it.live.each(["revoked", "deleted", "replaced"] as const)(
  "hides %s evidence without changing the matter version and allows cleanup by unavailable index",
  (status) =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const { source, eventId } = yield* feed.add(`hidden-${status}`);
      const original = yield* create("create-hidden");
      const linked = yield* change({
        action: "linkEvidence",
        requestId: "link-hidden",
        matterId: original.matterId,
        expectedVersion: original.version,
        source,
      });
      const sql = yield* SqlClient.SqlClient;
      const target = {
        kind: "observation",
        subscriptionId,
        eventId,
        sourceId: source.sourceId,
        sourceRevision: source.revision,
      } as const;
      expect(yield* readExactObservationSummary(sql, target)).toMatchObject({
        eventId,
        subscriptionVersion: 1,
      });
      if (status === "replaced")
        yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation=collection_generation+1, version=version+1 WHERE subscription_id=${subscriptionId}`;
      else
        yield* sql`UPDATE exodus_observation_subscriptions SET status=${status}, version=version+1 WHERE subscription_id=${subscriptionId}`;
      const before = yield* sideEffects;
      expect(yield* readExactObservationSummary(sql, target)).toBeUndefined();
      const hidden = yield* query({ action: "open", matterId: original.matterId });
      expect(hidden).toMatchObject({
        kind: "open",
        card: { version: linked.version },
        evidence: [{ unavailableIndex: 0 }],
        sources: [],
      });
      expect(JSON.stringify(hidden)).not.toContain(source.sourceId);
      expect(yield* evidenceQuery(source)).toEqual({ kind: "unavailable" });
      const editedText = { ...text, progress: "Edit after losing source access" };
      const edited = yield* change({
        action: "edit",
        requestId: "edit-hidden",
        matterId: original.matterId,
        expectedVersion: linked.version,
        draft: { ...draft, text: editedText },
      });
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        text: editedText,
        evidence: [{ unavailableIndex: 0 }],
      });
      for (const ref of [
        source,
        { sourceId: SourceId.make("source:unknown"), revision: Revision.make(1) },
      ]) {
        expect(
          yield* Effect.flip(
            change({
              action: "unlinkEvidence",
              requestId: `guess-${ref.sourceId}`,
              matterId: original.matterId,
              expectedVersion: edited.version,
              source: ref,
            }),
          ),
        ).toMatchObject({ _tag: "target_invalidated" });
      }
      expect(
        yield* Effect.flip(
          change({
            action: "unlinkEvidence",
            requestId: "wrong-index",
            matterId: original.matterId,
            expectedVersion: edited.version,
            unavailableIndex: 1,
          }),
        ),
      ).toMatchObject({ _tag: "target_invalidated" });
      const removed = yield* change({
        action: "unlinkEvidence",
        requestId: "clean-hidden",
        matterId: original.matterId,
        expectedVersion: edited.version,
        unavailableIndex: 0,
      });
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        card: { version: removed.version },
        evidence: [],
        text: editedText,
      });
      expect(yield* sideEffects).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);

it.live(
  "keeps paused Feed history readable and never treats a visible index as permission to remove evidence",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const { source, eventId } = yield* feed.add("paused");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_observation_subscriptions SET status='paused', version=version+1 WHERE subscription_id=${subscriptionId}`;
      const original = yield* create("create-paused");
      const before = yield* sideEffects;
      const linked = yield* change({
        action: "linkEvidence",
        requestId: "link-paused",
        matterId: original.matterId,
        expectedVersion: original.version,
        source,
      });
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        evidence: [{ source, subscriptionId, eventId }],
      });
      expect(yield* evidenceQuery(source)).toEqual({
        kind: "evidenceMatters",
        items: [{ matterId: original.matterId, title: text.title, version: linked.version }],
      });
      expect(
        yield* Effect.flip(
          change({
            action: "unlinkEvidence",
            requestId: "visible-index",
            matterId: original.matterId,
            expectedVersion: linked.version,
            unavailableIndex: 0,
          }),
        ),
      ).toMatchObject({ _tag: "target_invalidated" });
      yield* change({
        action: "unlinkEvidence",
        requestId: "remove-paused",
        matterId: original.matterId,
        expectedVersion: linked.version,
        source,
      });
      expect(yield* evidenceQuery(source)).toEqual({ kind: "evidenceMatters", items: [] });
      expect(yield* sideEffects).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);

it.live(
  "rejects snapshot facts, missing sources, wrong revisions and formal locators without the matching ledger event",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const observation = yield* ObservationQuery;
      const baseline = (yield* observation.snapshot({ subscriptionId })).events[0];
      if (!baseline) throw new Error("Silent baseline snapshot missing");
      const { source } = yield* feed.add("verified");
      const formal = yield* lookupFormalSource(source.sourceId);
      if (!formal || formal.locator.kind !== "environment_event")
        throw new Error("Feed source missing");
      const forged = { sourceId: SourceId.make("source:forged-feed"), revision: source.revision };
      yield* createFormalSource({
        ...formal,
        ...forged,
        locator: { ...formal.locator, eventId: ObservationEventId.make("event:missing") },
      });
      const original = yield* create("create-validation");
      const before = yield* sideEffects;
      const sql = yield* SqlClient.SqlClient;
      const stored = yield* sql`SELECT * FROM exodus_matters`;
      const invalid = [
        baseline.sourceRef,
        { sourceId: SourceId.make("source:missing"), revision: Revision.make(1) },
        { ...source, revision: Revision.make(source.revision + 1) },
        forged,
      ];
      for (const [index, ref] of invalid.entries()) {
        expect(yield* evidenceQuery(ref)).toEqual({ kind: "unavailable" });
        expect(
          yield* Effect.flip(
            change({
              action: "linkEvidence",
              requestId: `invalid-${index}`,
              matterId: original.matterId,
              expectedVersion: original.version,
              source: ref,
            }),
          ),
        ).toMatchObject({ _tag: "target_invalidated" });
        expect(yield* sql`SELECT * FROM exodus_matters`).toEqual(stored);
      }
      expect(yield* sideEffects).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);

it.live(
  "keeps revoked source identities hidden and cleans only the selected unavailable slot among message links",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const messageId = MessageId.make("message:matter-evidence");
      yield* publishMainUserMessage({
        botId: peer,
        projectId: null,
        threadId: ThreadId.make("thread:evidence"),
        messageId,
        text: "Original discussion",
        createdAt: at,
      });
      const message = { sourceId: mainMessageSourceId(messageId), revision: Revision.make(1) };
      const first = yield* feed.add("obsolete");
      const second = yield* feed.add("still-readable");
      const original = yield* create("create-mixed", text.title, [message]);
      const linked = yield* change({
        action: "linkEvidence",
        requestId: "link-first",
        matterId: original.matterId,
        expectedVersion: original.version,
        source: first.source,
      });
      const both = yield* change({
        action: "linkEvidence",
        requestId: "link-second",
        matterId: original.matterId,
        expectedVersion: linked.version,
        source: second.source,
      });
      yield* tombstoneFormalSource({ ...first.source, deletedAt: at });
      const before = yield* sideEffects;
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        sources: [message],
        evidence: [
          { unavailableIndex: 1 },
          { source: second.source, subscriptionId, eventId: second.eventId },
        ],
      });
      expect(yield* evidenceQuery(first.source)).toEqual({ kind: "unavailable" });
      expect(
        yield* Effect.flip(
          change({
            action: "unlinkEvidence",
            requestId: "stale-index",
            matterId: original.matterId,
            expectedVersion: linked.version,
            unavailableIndex: 1,
          }),
        ),
      ).toMatchObject({ _tag: "version_conflict" });
      yield* change({
        action: "unlinkEvidence",
        requestId: "remove-hidden-slot",
        matterId: original.matterId,
        expectedVersion: both.version,
        unavailableIndex: 1,
      });
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        text,
        sources: [message],
        evidence: [{ source: second.source, subscriptionId, eventId: second.eventId }],
      });
      expect(yield* query({ action: "receipts", sources: [message] })).toMatchObject({
        kind: "receipts",
        items: [{ source: message, version: original.version }],
      });
      yield* tombstoneFormalSource({ ...message, deletedAt: at });
      const hidden = yield* query({ action: "open", matterId: original.matterId });
      if (hidden.kind !== "open") return yield* Effect.die(hidden);
      expect(hidden.sources).toEqual([]);
      yield* change({
        action: "edit",
        requestId: "save-with-hidden-message",
        matterId: original.matterId,
        expectedVersion: hidden.card.version,
        draft: { ...draft, text: { ...text, progress: "Saved" }, sources: hidden.sources },
      });
      const sql = yield* SqlClient.SqlClient;
      const [stored] = yield* sql<{
        draft: string;
      }>`SELECT draft_json AS draft FROM exodus_matters WHERE matter_id=${original.matterId}`;
      expect(JSON.parse(stored!.draft)).toMatchObject({
        sources: [message, second.source],
        text: { progress: "Saved" },
      });
      expect(yield* sideEffects).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);

it.live(
  "keeps disclosed Bot snapshots independent of private evidence and denies writes by a read-only human",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const { source } = yield* feed.add("private-evidence");
      const original = yield* create("create-share");
      const disclosed = { ...text, title: "Approved route summary", next: "Compare options" };
      const shared = yield* change({
        action: "share",
        requestId: "share",
        matterId: original.matterId,
        expectedVersion: original.version,
        botId: peer,
        text: disclosed,
      });
      const empty = { snapshotId: null, progress: null, next: null };
      let snapshots = yield* sharedMatters(peer, empty);
      const before = yield* sideEffects;
      const linked = yield* change({
        action: "linkEvidence",
        requestId: "link-private",
        matterId: original.matterId,
        expectedVersion: shared.version,
        source,
      });
      expect(yield* sharedMatters(peer, empty)).toEqual(snapshots);
      const snapshot = snapshots?.[0];
      const snapshotId = snapshot && "snapshotId" in snapshot ? snapshot.snapshotId : undefined;
      if (!snapshotId) throw new Error("Disclosed snapshot missing");
      yield* sharedMatters(peer, {
        snapshotId,
        progress: "New proposed progress",
        next: "Choose a train",
      });
      const accepted = yield* change({
        action: "review",
        requestId: "accept-progress",
        matterId: original.matterId,
        expectedVersion: linked.version + 1,
        botId: peer,
        snapshotId,
        decision: "accept",
      });
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        evidence: [{ source }],
        text: { ...text, progress: "New proposed progress", next: "Choose a train" },
      });
      snapshots = yield* sharedMatters(peer, empty);
      for (const status of ["active", "revoked"] as const) {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE exodus_observation_subscriptions SET status=${status}, version=version+1 WHERE subscription_id=${subscriptionId}`;
        const bot = yield* query({ action: "open", matterId: original.matterId, botId: peer });
        expect(bot).toMatchObject({
          kind: "open",
          text: disclosed,
          sources: [],
          evidence: [],
          discussions: [],
        });
        expect(JSON.stringify(bot)).not.toContain(source.sourceId);
        expect(yield* sharedMatters(peer, empty)).toEqual(snapshots);
      }
      const readOnly = verifyHumanReadPrincipal({
        subject: "local-user",
        sessionId: "reader",
        scopes: [AuthOrchestrationReadScope],
      })!;
      const denied = yield* decodeChange({
        action: "unlinkEvidence",
        requestId: "reader-cleanup",
        matterId: original.matterId,
        expectedVersion: accepted.version,
        unavailableIndex: 0,
      });
      expect(yield* Effect.flip(changeMatter(readOnly, denied))).toMatchObject({
        _tag: "permission_denied",
      });
      expect(yield* sideEffects).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);

it.live(
  "checks duplicate evidence before the 64 reference limit and preserves every existing reference on overflow",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const sources: SourceRevisionRef[] = [];
      for (let index = 0; index < 63; index += 1) {
        const messageId = MessageId.make(`message:capacity-${index}`);
        yield* publishMainUserMessage({
          botId: peer,
          projectId: null,
          threadId: ThreadId.make("thread:capacity"),
          messageId,
          text: `Message ${index}`,
          createdAt: at,
        });
        sources.push({ sourceId: mainMessageSourceId(messageId), revision: Revision.make(1) });
      }
      const first = yield* feed.add("capacity-first");
      const second = yield* feed.add("capacity-overflow");
      const original = yield* create("create-capacity", text.title, sources);
      const linked = yield* change({
        action: "linkEvidence",
        requestId: "link-64",
        matterId: original.matterId,
        expectedVersion: original.version,
        source: first.source,
      });
      const before = yield* sideEffects;
      expect(
        yield* change({
          action: "linkEvidence",
          requestId: "duplicate-64",
          matterId: original.matterId,
          expectedVersion: linked.version,
          source: first.source,
        }),
      ).toEqual(linked);
      expect(
        yield* Effect.flip(
          change({
            action: "linkEvidence",
            requestId: "overflow-65",
            matterId: original.matterId,
            expectedVersion: linked.version,
            source: second.source,
          }),
        ),
      ).toMatchObject({ _tag: "target_invalidated" });
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        card: { version: linked.version },
        sources,
        evidence: [{ source: first.source }],
        text,
      });
      expect(yield* evidenceQuery(second.source)).toEqual({ kind: "evidenceMatters", items: [] });
      yield* tombstoneFormalSource({ ...sources[0]!, deletedAt: at });
      const full = yield* query({ action: "open", matterId: original.matterId });
      expect(full).toMatchObject({
        sources: sources.slice(1),
        evidence: [{ unavailableIndex: 0 }, { source: first.source }],
      });
      const cleared = yield* change({
        action: "unlinkEvidence",
        requestId: "clear-obsolete-message",
        matterId: original.matterId,
        expectedVersion: linked.version,
        unavailableIndex: 0,
      });
      yield* change({
        action: "linkEvidence",
        requestId: "fill-free-slot",
        matterId: original.matterId,
        expectedVersion: cleared.version,
        source: second.source,
      });
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        sources: sources.slice(1),
        evidence: [{ source: first.source }, { source: second.source }],
      });
      expect(yield* sideEffects).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);

it.live(
  "rolls back the evidence write and invalidation when the receipt fails and retries the same request",
  () =>
    Effect.gen(function* () {
      const feed = yield* seedFeed();
      const { source } = yield* feed.add("rollback");
      const original = yield* create("create-rollback");
      const sql = yield* SqlClient.SqlClient;
      const stored = yield* sql`SELECT * FROM exodus_matters`;
      const events = yield* sql`SELECT COUNT(*) AS n FROM exodus_domain_events`;
      const before = yield* sideEffects;
      const receipts = yield* sql`SELECT * FROM exodus_command_receipts`;
      yield* sql`CREATE TRIGGER reject_receipt BEFORE INSERT ON exodus_command_receipts BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`;
      const request = {
        action: "linkEvidence",
        requestId: "rollback",
        matterId: original.matterId,
        expectedVersion: original.version,
        source,
      };
      expect(yield* Effect.flip(change(request))).toEqual({ _tag: "internal_fault" });
      expect(yield* sql`SELECT * FROM exodus_command_receipts`).toEqual(receipts);
      expect(yield* sql`SELECT * FROM exodus_matters`).toEqual(stored);
      expect(yield* sql`SELECT COUNT(*) AS n FROM exodus_domain_events`).toEqual(events);
      expect(yield* evidenceQuery(source)).toEqual({ kind: "evidenceMatters", items: [] });
      yield* sql`DROP TRIGGER reject_receipt`;
      const linked = yield* change(request);
      expect(yield* change(request)).toEqual(linked);
      expect(yield* query({ action: "open", matterId: original.matterId })).toMatchObject({
        card: { version: original.version + 1 },
        evidence: [{ source }],
      });
      expect(yield* sideEffects).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);
