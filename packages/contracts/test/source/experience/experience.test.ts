import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  BotId,
  ConversationId,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  ExperienceQuery,
  ExperienceResult,
  FormalSourceCatalogEntry,
  FormalSourceCatalogPage,
} from "@exodus/contracts/source";
import { InternalFault } from "@exodus/contracts/protocol/command";
import * as Schema from "effect/Schema";

function expectRoundTrip<S extends Schema.Codec<unknown, unknown, never, never>>(
  schema: S,
  data: S["Type"],
) {
  const json = Schema.fromJsonString(schema);
  expect(Schema.decodeSync(json)(Schema.encodeSync(json)(data))).toEqual(data);
}

const source = { sourceId: SourceId.make("source:experience"), revision: Revision.make(2) };
const isExperienceQuery = Schema.is(ExperienceQuery);
const isExperienceResult = Schema.is(ExperienceResult);
const isCatalogEntry = Schema.is(FormalSourceCatalogEntry);

it("round-trips host-bound scopes and explicitly separates retrieval outcomes", () => {
  const query = {
    botId: BotId.make("bot:experience"),
    conversationId: ConversationId.make("conversation:experience"),
    query: "What happened?",
    maxFragments: 3,
    maxChars: 2_000,
  };
  expectRoundTrip(ExperienceQuery, { ...query, kind: "main" });
  expectRoundTrip(ExperienceQuery, {
    ...query,
    kind: "room",
    roomId: RoomId.make("room:experience"),
    projectId: ProjectId.make("project:experience"),
    triggerSourceRefs: [source],
    allowedOwners: [{ kind: "room", roomId: RoomId.make("room:experience") }],
  });
  expect(isExperienceQuery({ ...query, kind: "ephemeral_worker" })).toBe(false);
  expect(isExperienceQuery({ ...query, kind: "fork", maxChars: -1 })).toBe(false);

  expectRoundTrip(ExperienceResult, { kind: "disabled" });
  expectRoundTrip(ExperienceResult, { kind: "retrieved", fragments: [] });
  expectRoundTrip(ExperienceResult, {
    kind: "retrieved",
    fragments: [{ source, text: "A candidate" }],
  });
  expectRoundTrip(InternalFault, { _tag: "internal_fault" });
  expect(isExperienceResult({ _tag: "internal_fault" })).toBe(false);
});

it("round-trips catalog versions, tombstones and the owner-scoped capture checkpoint", () => {
  const upsert = {
    ...source,
    kind: "upsert",
    nativeKind: "environment_event",
    ownerKind: "user_private",
    ownerId: "user",
    digest: "digest",
    publicationStatus: "committed",
    author: { kind: "system" },
    locator: {
      kind: "environment_event",
      subscriptionId: "sub",
      eventId: "event",
    },
    updatedAt: "2026-11-24T00:00:00.000Z",
    deletedAt: null,
    changeSeq: 4,
  } satisfies FormalSourceCatalogEntry;
  const deletedAt = "2026-11-24T00:00:00.000Z";
  const tombstone = {
    ...upsert,
    kind: "tombstone",
    updatedAt: deletedAt,
    deletedAt,
    changeSeq: 5,
  } satisfies FormalSourceCatalogEntry;
  expectRoundTrip(FormalSourceCatalogEntry, upsert);
  expectRoundTrip(FormalSourceCatalogEntry, tombstone);
  expectRoundTrip(FormalSourceCatalogPage, {
    entries: [tombstone],
    hasMore: true,
    nextCursor: {
      scope: { kind: "user_private" },
      afterChangeSeq: tombstone.changeSeq,
    },
  });
  expectRoundTrip(FormalSourceCatalogPage, { entries: [], nextCursor: null, hasMore: false });
  expect(isCatalogEntry({ ...tombstone, deletedAt: null })).toBe(false);
});
