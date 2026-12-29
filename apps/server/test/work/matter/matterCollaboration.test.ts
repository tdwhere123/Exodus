import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BotId, RequestId } from "@exodus/contracts/protocol/identity";
import type { MatterChangeResult } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { sharedMatters } from "../../../src/work/matter/sharedMatters.ts";
import { insertBot } from "../../access/session/Authorization.testkit.ts";
import { botId, draft, makeMatterRuntime, principal, runtime, seed } from "./matterWork.testkit.ts";

const empty = { snapshotId: null, progress: null, next: null };
const peer = BotId.make("bot:collaboration-peer");
const grant = Effect.fn("MatterCollaborationTest.grant")(function* (
  matter: MatterChangeResult,
  id = "grant",
  readFields: ("progress" | "next" | "goal")[] = ["progress", "next"],
  appendProgress = true,
  replaceNext = true,
) {
  const updated = yield* changeMatter(principal, {
    action: "collaborate",
    matterId: matter.matterId,
    expectedVersion: matter.version,
    requestId: RequestId.make(id),
    botId,
    readFields,
    appendProgress,
    replaceNext,
  });
  const opened = yield* queryMatters(principal, { action: "open", matterId: matter.matterId });
  if (opened.kind !== "open" || !opened.collaborations?.[0])
    return yield* Effect.die("Expected owner collaboration projection");
  return { ...updated, collaborationId: opened.collaborations[0].collaborationId };
});
const call = Effect.fn("MatterCollaborationTest.call")(function* (
  input: Parameters<typeof sharedMatters>[1],
  viewer = botId,
) {
  return yield* (yield* SqlClient.SqlClient).withTransaction(sharedMatters(viewer, input));
});

it.effect("returns only authorized current fields without a private matter identity or title", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    expect(yield* call(empty)).toEqual([]);
    const selected = yield* grant(matter, "read-goal", ["goal"], false, false);
    const expected = [
      {
        collaborationId: selected.collaborationId,
        version: selected.version,
        fields: { goal: draft.text.goal },
        permissions: { appendProgress: false, replaceNext: false },
      },
    ];
    expect(yield* call(empty)).toEqual(expected);
    expect(yield* call({ ...empty, collaborationId: selected.collaborationId })).toEqual(expected);
    for (const secret of [
      matter.matterId,
      draft.text.title,
      draft.text.decisions,
      draft.text.progress,
      draft.text.next,
    ])
      expect(JSON.stringify(expected)).not.toContain(secret);
    yield* insertBot(peer);
    expect(yield* call({ ...empty, collaborationId: selected.collaborationId }, peer)).toBeNull();
    const edited = yield* changeMatter(principal, {
      action: "editText",
      matterId: matter.matterId,
      expectedVersion: selected.version,
      requestId: RequestId.make("owner-goal"),
      text: { ...draft.text, goal: "New goal" },
    });
    expect(yield* call(empty)).toMatchObject([
      { version: edited.version, fields: { goal: "New goal" } },
    ]);
    expect(
      yield* queryMatters(principal, { action: "open", matterId: matter.matterId, botId }),
    ).toEqual({ kind: "unavailable" });
  }).pipe(Effect.provide(runtime)),
);

it.effect.each(["progress", "next"] as const)(
  "requires read permission before granting %s writes",
  (field) =>
    Effect.gen(function* () {
      const matter = yield* seed();
      expect(
        yield* Effect.flip(
          grant(matter, "invalid-grant", ["goal"], field === "progress", field === "next"),
        ),
      ).toEqual({ _tag: "target_invalidated" });
      expect(yield* call(empty)).toEqual([]);
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "appends once, replaces only next, and exposes author and adopted revision to the owner",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const selected = yield* grant(matter);
      const input = {
        ...empty,
        collaborationId: selected.collaborationId,
        expectedVersion: selected.version,
        progress: "Verified the local calculation",
        next: "Review the calculation",
      };
      const receipt = yield* call(input);
      expect(receipt).toMatchObject([
        {
          version: selected.version + 1,
          fields: {
            progress: draft.text.progress + "\n" + input.progress,
            next: input.next,
          },
        },
      ]);
      expect(yield* call(input)).toEqual(receipt);
      expect(yield* call({ ...input, progress: "Overwrite from the same old version" })).toBeNull();
      expect(
        yield* call({ ...empty, collaborationId: selected.collaborationId, next: input.next }),
      ).toBeNull();
      const opened = yield* queryMatters(principal, { action: "open", matterId: matter.matterId });
      expect(opened).toMatchObject({
        kind: "open",
        text: { goal: draft.text.goal, decisions: draft.text.decisions },
        collaborationChanges: [
          {
            botId,
            basedOnVersion: selected.version,
            version: selected.version + 1,
            progress: input.progress,
            next: input.next,
            beforeProgress: draft.text.progress,
            beforeNext: draft.text.next,
          },
        ],
      });
      if (opened.kind !== "open") return yield* Effect.die("Expected owner draft");
      const corrected = yield* changeMatter(principal, {
        action: "editText",
        matterId: matter.matterId,
        expectedVersion: opened.card.version,
        requestId: RequestId.make("correct-bot-progress"),
        text: { ...opened.text, progress: "Human corrected the calculation", next: "Do not run" },
      });
      // Replaying an accepted write never undoes a later human correction.
      expect(yield* call(input)).toMatchObject([
        {
          version: corrected.version,
          fields: { progress: "Human corrected the calculation", next: "Do not run" },
        },
      ]);
      expect(yield* call({ ...input, expectedVersion: selected.version + 1 })).toBeNull();
      const sql = yield* SqlClient.SqlClient;
      expect(yield* sql`SELECT COUNT(*) AS count FROM exodus_matter_collaboration_changes`).toEqual(
        [{ count: 1 }],
      );
    }).pipe(Effect.provide(runtime)),
);

it.effect.each(["progress", "next"] as const)(
  "denies %s when only the other write is authorized",
  (field) =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const selected = yield* grant(
        matter,
        "one-write",
        ["progress", "next"],
        field !== "progress",
        field !== "next",
      );
      expect(
        yield* call({
          ...empty,
          collaborationId: selected.collaborationId,
          expectedVersion: selected.version,
          [field]: "Not authorized",
        }),
      ).toBeNull();
      expect(
        yield* queryMatters(principal, { action: "open", matterId: matter.matterId }),
      ).toMatchObject({ text: draft.text });
    }).pipe(Effect.provide(runtime)),
);

it.effect("rotates the grant ID and revokes collaboration without touching a frozen share", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const shared = yield* changeMatter(principal, {
      action: "share",
      matterId: matter.matterId,
      expectedVersion: matter.version,
      requestId: RequestId.make("frozen"),
      botId,
      text: draft.text,
    });
    const first = yield* grant(shared);
    const second = yield* grant(first, "changed-grant", ["goal"], false, false);
    expect(second.collaborationId).not.toBe(first.collaborationId);
    expect(yield* call({ ...empty, collaborationId: first.collaborationId })).toBeNull();
    yield* changeMatter(principal, {
      action: "revokeCollaboration",
      matterId: matter.matterId,
      expectedVersion: second.version,
      requestId: RequestId.make("revoke"),
      botId,
    });
    expect(yield* call({ ...empty, collaborationId: second.collaborationId })).toBeNull();
    expect(yield* call(empty)).toMatchObject([
      { title: draft.text.title, text: null, pending: false },
    ]);
  }).pipe(Effect.provide(runtime)),
);

it.effect.each(["paused", "completed"] as const)(
  "does not revive collaboration after %s and reopen",
  (status) =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const selected = yield* grant(matter);
      const stopped = yield* changeMatter(principal, {
        action: "status",
        matterId: matter.matterId,
        expectedVersion: selected.version,
        requestId: RequestId.make("stop"),
        status,
      });
      const reopened = yield* changeMatter(principal, {
        action: "status",
        matterId: matter.matterId,
        expectedVersion: stopped.version,
        requestId: RequestId.make("reopen"),
        status: "active",
      });
      expect(yield* call({ ...empty, collaborationId: selected.collaborationId })).toBeNull();
      expect(yield* call(empty)).toEqual([]);
      expect(
        yield* changeMatter(principal, {
          action: "collaborate",
          matterId: matter.matterId,
          expectedVersion: matter.version,
          requestId: RequestId.make("grant"),
          botId,
          readFields: ["progress", "next"],
          appendProgress: true,
          replaceNext: true,
        }),
      ).toEqual({ matterId: matter.matterId, version: selected.version });
      expect(yield* call(empty)).toEqual([]);
      const fresh = yield* grant(reopened, "fresh-grant");
      expect(fresh.collaborationId).not.toBe(selected.collaborationId);
    }).pipe(Effect.provide(runtime)),
);

it.effect("terminates a Bot grant at its deletion barrier and preserves the owner's audit", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const selected = yield* grant(matter);
    const input = {
      ...empty,
      collaborationId: selected.collaborationId,
      expectedVersion: selected.version,
      progress: "Stored progress",
    };
    yield* call(input);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_bots SET lifecycle='deleting',deletion_barrier_at='2026-12-29' WHERE bot_id=${botId}`;
    expect(yield* sql`SELECT 1 FROM exodus_matter_collaborations WHERE bot_id=${botId}`).toEqual(
      [],
    );
    expect(yield* call(input)).toBeNull();
    expect(yield* call(empty)).toEqual([]);
    expect(
      yield* queryMatters(principal, { action: "open", matterId: matter.matterId }),
    ).toMatchObject({ collaborationChanges: [{ botId, progress: "Stored progress" }] });
  }).pipe(Effect.provide(runtime)),
);

it.effect("rolls back both progress and audit when a downstream transaction fails", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const selected = yield* grant(matter);
    const sql = yield* SqlClient.SqlClient;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sharedMatters(botId, {
            ...empty,
            collaborationId: selected.collaborationId,
            expectedVersion: selected.version,
            progress: "Not committed",
          });
          return yield* Effect.fail("abort");
        }),
      )
      .pipe(Effect.flip);
    expect(yield* sql`SELECT * FROM exodus_matter_collaboration_changes`).toEqual([]);
    expect(yield* call(empty)).toMatchObject([
      { version: selected.version, fields: { progress: draft.text.progress } },
    ]);
  }).pipe(Effect.provide(runtime)),
);

it.live("reopens the database without duplicating an accepted progress append", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "matter-collaboration-",
    });
    const path = (yield* Path.Path).join(root, "state.sqlite");
    const open = () =>
      makeMatterRuntime(Sqlite.layerFromPath(path).pipe(Layer.provide(NodeServices.layer)));
    const input = yield* Effect.gen(function* () {
      const selected = yield* grant(yield* seed());
      const request = {
        ...empty,
        collaborationId: selected.collaborationId,
        expectedVersion: selected.version,
        progress: "Recoverable append",
      };
      yield* call(request);
      return request;
    }).pipe(Effect.provide(open()));
    yield* Effect.gen(function* () {
      expect(yield* call(input)).toMatchObject([
        {
          version: input.expectedVersion + 1,
          fields: { progress: draft.text.progress + "\nRecoverable append" },
        },
      ]);
      expect(
        yield* (yield* SqlClient.SqlClient)`SELECT COUNT(*) AS count FROM exodus_matter_collaboration_changes`,
      ).toEqual([{ count: 1 }]);
    }).pipe(Effect.provide(open()));
  }).pipe(Effect.provide(NodeServices.layer)),
);
