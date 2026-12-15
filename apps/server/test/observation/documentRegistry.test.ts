import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { BotId } from "@exodus/contracts/protocol/identity";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../src/composition/startup/migrations/Migrations.ts";
import {
  changeDocumentExtension as change,
  documentPackageDigest,
  getAuthorizedDocumentPackage as authorized,
  getDocumentPackage,
  listDocumentExtensions,
} from "../../src/observation/documentRegistry.ts";
import * as Sqlite from "../../src/platform/sqlite/Sqlite.ts";
import { insertBot } from "../access/session/Authorization.testkit.ts";

const id = "local.headings";
const botId = BotId.make("bot:reader");
const other = BotId.make("bot:other");
const release = (version: string) => {
  const json =
    buildDocumentPackage({
      manifest: {
        apiVersion: 1,
        id,
        version,
        provides: { name: "document.extract", major: 1 },
        input: "document",
      },
      title: "标题",
      permissions: ["selection"],
      program: { apiVersion: 1, steps: [{ op: "stripMarkdownHeadings" }] },
      tests: [{ input: "# Hello", expected: "Hello" }],
    }) + "\n";
  return { json, digest: documentPackageDigest(json) };
};
const first = release("1.0.0");
const second = release("2.0.0");
const target = { id, botId, digest: first.digest };

it.effect(
  "moves the exact package bytes to a clean host without publishing or transferring grants",
  () =>
    Effect.gen(function* () {
      const json = yield* Effect.gen(function* () {
        const local = yield* change({ id, action: "publish", ...first, expectedRevision: 0 });
        expect(local).toMatchObject({
          revision: 1,
          installedDigest: null,
          enabled: false,
          botIds: [],
          releases: [{ source: "local", title: "标题", version: "1.0.0", withdrawn: false }],
        });
        expect(JSON.stringify(local)).not.toContain("Hello");
        return yield* getDocumentPackage(first.digest);
      }).pipe(Effect.provide(Sqlite.layerMemory));
      expect(json).toBe(first.json);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "document-registry-" });
      const filename = path.join(dir, "clean.sqlite");
      const state = yield* Effect.gen(function* () {
        yield* runMigrations({ toMigrationInclusive: 6 });
        yield* insertBot(botId);
        yield* runMigrations();
        expect(yield* listDocumentExtensions()).toEqual([]);
        const installed = yield* change({
          id,
          action: "installLocal",
          json,
          digest: first.digest,
          expectedRevision: 0,
        });
        expect(installed).toMatchObject({
          installedDigest: first.digest,
          enabled: false,
          botIds: [],
          releases: [{ source: "personal" }],
        });
        expect(
          yield* Effect.flip(
            change({ id, action: "withdraw", digest: first.digest, expectedRevision: 1 }),
          ),
        ).toMatchObject({ reason: "missing" });
        yield* change({ id, action: "grant", botId, expectedRevision: 1 });
        return yield* change({ id, action: "enable", expectedRevision: 2 });
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));
      yield* Effect.gen(function* () {
        expect(yield* listDocumentExtensions()).toEqual([state]);
        expect(yield* authorized({ ...target, revision: 3 })).toBe(json);
        const published = yield* change({ id, action: "publish", ...first, expectedRevision: 3 });
        expect(published).toMatchObject({
          releases: [{ source: "local" }],
          botIds: [botId],
          enabled: true,
        });
      }).pipe(Effect.provide(Sqlite.layerFromPath(filename)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "binds reads to the current caller and revision and clears grants on upgrade, rollback and reinstall",
  () =>
    Effect.gen(function* () {
      yield* insertBot(botId);
      yield* insertBot(other);
      yield* change({ id, action: "installLocal", ...first, expectedRevision: 0 });
      yield* change({ id, action: "grant", botId, expectedRevision: 1 });
      expect(yield* authorized({ ...target, revision: 2 })).toBeUndefined();
      yield* change({ id, action: "enable", expectedRevision: 2 });
      expect(yield* authorized({ ...target, revision: 3 })).toBe(first.json);
      expect(yield* authorized({ ...target, botId: other, revision: 3 })).toBeUndefined();
      yield* change({ id, action: "grant", botId: other, expectedRevision: 3 });
      expect(yield* authorized({ ...target, revision: 3 })).toBeUndefined();
      expect(yield* authorized({ ...target, revision: 4, digest: second.digest })).toBeUndefined();
      yield* change({ id, action: "revoke", botId, expectedRevision: 4 });
      expect(yield* authorized({ ...target, revision: 5 })).toBeUndefined();
      expect(yield* authorized({ ...target, botId: other, revision: 5 })).toBe(first.json);
      const disabled = yield* change({ id, action: "disable", expectedRevision: 5 });
      expect(disabled.botIds).toEqual([other]);
      expect(yield* authorized({ ...target, botId: other, revision: 6 })).toBeUndefined();
      yield* change({ id, action: "enable", expectedRevision: 6 });
      yield* change({ id, action: "publish", ...second, expectedRevision: 7 });
      const upgraded = yield* change({
        id,
        action: "install",
        digest: second.digest,
        expectedRevision: 8,
      });
      expect(upgraded).toMatchObject({
        enabled: false,
        installedDigest: second.digest,
        botIds: [],
      });
      yield* change({ id, action: "grant", botId, expectedRevision: 9 });
      const rolledBack = yield* change({
        id,
        action: "install",
        digest: first.digest,
        expectedRevision: 10,
      });
      expect(rolledBack).toMatchObject({
        enabled: false,
        installedDigest: first.digest,
        botIds: [],
      });
      yield* change({ id, action: "grant", botId, expectedRevision: 11 });
      yield* change({ id, action: "uninstall", expectedRevision: 12 });
      const reinstalled = yield* change({
        id,
        action: "installLocal",
        ...first,
        expectedRevision: 13,
      });
      expect(reinstalled).toMatchObject({ revision: 14, enabled: false, botIds: [] });
      expect(yield* authorized({ ...target, revision: 3 })).toBeUndefined();
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "rejects digest and revision conflicts atomically and never revives a withdrawn release",
  () =>
    Effect.gen(function* () {
      yield* insertBot(botId);
      yield* insertBot(other, "archived");
      const publish = { id, action: "publish", ...first, expectedRevision: 0 } as const;
      expect(yield* Effect.flip(change({ ...publish, json: first.json.trim() }))).toMatchObject({
        reason: "digest_mismatch",
      });
      expect(yield* Effect.flip(change({ ...publish, id: "other.headings" }))).toMatchObject({
        reason: "invalid_package",
      });
      expect(yield* listDocumentExtensions()).toEqual([]);
      yield* change(publish);
      expect(yield* Effect.flip(change(publish))).toMatchObject({ reason: "conflict" });
      const json = first.json.trim();
      expect(
        yield* Effect.flip(
          change({ ...publish, expectedRevision: 1, json, digest: documentPackageDigest(json) }),
        ),
      ).toMatchObject({ reason: "version_conflict" });
      const install = { id, action: "install", digest: first.digest, expectedRevision: 1 } as const;
      yield* change(install);
      expect(
        yield* Effect.flip(change({ id, action: "grant", botId: other, expectedRevision: 2 })),
      ).toMatchObject({ reason: "bot_unavailable" });
      yield* change({ id, action: "grant", botId, expectedRevision: 2 });
      yield* change({ id, action: "enable", expectedRevision: 3 });
      const withdrawn = yield* change({
        id,
        action: "withdraw",
        digest: first.digest,
        expectedRevision: 4,
      });
      expect(withdrawn).toMatchObject({
        revision: 5,
        installedDigest: null,
        enabled: false,
        botIds: [],
        releases: [{ withdrawn: true }],
      });
      expect(yield* authorized({ ...target, revision: 5 })).toBeUndefined();
      expect(yield* Effect.flip(getDocumentPackage(first.digest))).toMatchObject({
        reason: "withdrawn",
      });
      for (const request of [publish, install, { ...publish, action: "installLocal" as const }]) {
        expect(yield* Effect.flip(change({ ...request, expectedRevision: 5 }))).toMatchObject({
          reason: "withdrawn",
        });
      }
      expect(yield* listDocumentExtensions()).toEqual([withdrawn]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("checks stored bytes on every export, installation and authorized execution", () =>
  Effect.gen(function* () {
    yield* insertBot(botId);
    yield* change({ id, action: "installLocal", ...first, expectedRevision: 0 });
    yield* change({ id, action: "grant", botId, expectedRevision: 1 });
    yield* change({ id, action: "enable", expectedRevision: 2 });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_document_packages SET document = ${first.json.trim()} WHERE digest = ${first.digest}`;
    expect(yield* Effect.flip(authorized({ ...target, revision: 3 }))).toMatchObject({
      reason: "digest_mismatch",
    });
    expect(yield* Effect.flip(getDocumentPackage(first.digest))).toMatchObject({
      reason: "digest_mismatch",
    });
    expect(
      yield* Effect.flip(change({ id, action: "publish", ...first, expectedRevision: 3 })),
    ).toMatchObject({ reason: "digest_mismatch" });
    expect(
      yield* Effect.flip(
        change({ id, action: "install", digest: first.digest, expectedRevision: 3 }),
      ),
    ).toMatchObject({ reason: "digest_mismatch" });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
