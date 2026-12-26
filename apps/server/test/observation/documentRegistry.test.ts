import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type { DocumentExtensionRequest } from "@exodus/contracts/observation";
import { BotId, ConversationId, RunId } from "@exodus/contracts/protocol/identity";
import { extensionAssistant } from "../../src/observation/extensionRequests.ts";
import {
  buildDocumentPackage,
  parseDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanOperatePrincipal } from "../../src/access/session/HumanPrincipal.ts";
import { runMigrations } from "../../src/composition/startup/migrations/Migrations.ts";
import {
  makeDocumentExecutor,
  manageDocumentExtensions,
} from "../../src/observation/documentExtensions.ts";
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

it.live.each(["approve", "reject"] as const)(
  "keeps script approval pending on missing consent and replays %s after reopening SQLite",
  (decisionKind) =>
    Effect.gen(function* () {
      const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "extension-approval-",
      });
      const filename = (yield* Path.Path).join(directory, "host.sqlite");
      const caller = {
        botId,
        conversationId: ConversationId.make("original"),
        runId: RunId.make("draft-run"),
      };
      const owner = verifyHumanOperatePrincipal({
        sessionId: "owner",
        subject: "owner",
        scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      const json = buildDocumentPackage({
        ...parseDocumentPackage(first.json),
        program: { apiVersion: 1, javascript: "text => text.slice(2)" },
      });
      const accept = yield* Effect.gen(function* () {
        yield* insertBot(botId);
        const executor = yield* makeDocumentExecutor();
        const receipt = yield* extensionAssistant(
          { action: "draft", json },
          caller,
          executor,
          Effect.succeed(true),
        );
        if (receipt.kind !== "requested") throw new Error("Expected draft");
        const decision = {
          action: "decide",
          decision: "approve",
          requestId: receipt.requestId,
          digest: receipt.digest,
        } as const;
        expect(
          yield* Effect.flip(manageDocumentExtensions(owner, decision, executor)),
        ).toMatchObject({ reason: "confirmation_required" });
        expect(yield* listDocumentExtensions()).toEqual([]);
        return { ...decision, decision: decisionKind, acceptScript: true as const };
      }).pipe(Effect.provide(Sqlite.layerFromPath(filename)));
      const decidedStatus = decisionKind === "approve" ? "approved" : "rejected";
      for (const status of ["pending", decidedStatus]) {
        yield* Effect.gen(function* () {
          const executor = yield* makeDocumentExecutor();
          const lookup = {
            action: "requests",
            requestId: accept.requestId,
            conversationId: caller.conversationId,
            runId: caller.runId,
          } as const;
          const pending = yield* manageDocumentExtensions(
            owner,
            { action: "requests", pendingOnly: true },
            executor,
          );
          expect(pending).toMatchObject({
            kind: "pendingRequests",
            items: status === "pending" ? [{ ...caller, requestId: accept.requestId }] : [],
          });
          if (pending.kind === "pendingRequests" && status === "pending")
            expect(pending.items[0]).not.toHaveProperty("json");
          expect(yield* manageDocumentExtensions(owner, lookup, executor)).toMatchObject({
            kind: "requests",
            items: [{ status, runtime: "quickjs", json }],
          });
          const decisionExecutor =
            decisionKind === "reject"
              ? { execute: () => Effect.die("Rejection must never start a worker") }
              : executor;
          expect(yield* manageDocumentExtensions(owner, accept, decisionExecutor)).toMatchObject({
            kind: "decision",
            status: decidedStatus,
          });
          expect(
            yield* manageDocumentExtensions(
              owner,
              { ...accept, decision: decisionKind === "approve" ? "reject" : "approve" },
              decisionExecutor,
            ),
          ).toMatchObject({ kind: "rejected", reason: "conflict" });
          expect(yield* listDocumentExtensions()).toMatchObject(
            decisionKind === "approve"
              ? [{ revision: 1, installedDigest: accept.digest, enabled: false, botIds: [] }]
              : [],
          );
        }).pipe(Effect.provide(Sqlite.layerFromPath(filename)));
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "requires consent for each added capability on a Bot replacement and clears the old grants",
  () =>
    Effect.gen(function* () {
      yield* insertBot(botId);
      const owner = verifyHumanOperatePrincipal({
        sessionId: "owner",
        subject: "owner",
        scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      const executor = yield* makeDocumentExecutor();
      yield* change({ action: "installLocal", id, ...first, expectedRevision: 0 });
      yield* change({ action: "enable", id, expectedRevision: 1 });
      yield* change({ action: "grant", id, botId, expectedRevision: 2 });
      const json = buildDocumentPackage({
        ...parseDocumentPackage(second.json),
        permissions: ["selection", "manualInput", "observationSummary"],
      });
      const caller = {
        botId,
        conversationId: ConversationId.make("replacement"),
        runId: RunId.make("run"),
      };
      const receipt = yield* extensionAssistant(
        { action: "draft", json },
        caller,
        executor,
        Effect.succeed(true),
      );
      if (receipt.kind !== "requested") throw new Error("Expected draft");
      const { requestId, digest } = receipt;
      const lookup = { action: "requests", requestId } as const;
      const approve = {
        action: "decide",
        requestId,
        digest,
        decision: "approve",
        acceptPreview: true,
      } as const;
      expect(yield* Effect.flip(manageDocumentExtensions(owner, approve, executor))).toMatchObject({
        reason: "confirmation_required",
      });
      expect(yield* manageDocumentExtensions(owner, lookup, executor)).toMatchObject({
        kind: "requests",
        items: [{ status: "pending", expectedRevision: 3 }],
        current: { revision: 3, installedDigest: first.digest, botIds: [botId] },
      });
      expect(
        yield* manageDocumentExtensions(owner, { ...approve, acceptSummary: true }, executor),
      ).toMatchObject({ kind: "decision", status: "approved" });
      expect(yield* listDocumentExtensions(id)).toMatchObject([
        { revision: 4, installedDigest: digest, enabled: false, botIds: [] },
      ]);
      expect(yield* authorized({ ...target, revision: 3 })).toBeUndefined();
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.live("trials and runs the bundled releases with ordinary installation and Bot grants", () =>
  Effect.gen(function* () {
    const owner = verifyHumanOperatePrincipal({
      sessionId: "document-owner",
      subject: "owner",
      scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    });
    const executor = yield* makeDocumentExecutor();
    const manage = (request: DocumentExtensionRequest) =>
      manageDocumentExtensions(owner, request, executor);
    const catalog = yield* manage({ action: "list" });
    if (catalog.kind !== "catalog") throw new Error("Expected document catalog");
    const reference = catalog.extensions.find((entry) => entry.id === "exodus.markdown");
    const current = reference?.releases.find((release) => release.version === "1.1.0");
    const older = reference?.releases.find((release) => release.version === "1.0.0");
    if (!reference || !current || !older) throw new Error("Missing bundled versions");
    expect(reference).toMatchObject({
      revision: 0,
      installedDigest: null,
      enabled: false,
      botIds: [],
    });
    expect(current).toMatchObject({
      version: "1.1.0",
      source: "bundled",
      author: "Exodus",
      navigation: true,
    });
    const exported = yield* manage({ action: "export", digest: current.digest });
    if (exported.kind !== "package") throw new Error("Expected reference bytes");
    expect(documentPackageDigest(exported.json)).toBe(current.digest);
    expect(parseDocumentPackage(exported.json).permissions).toEqual(["selection"]);
    expect(yield* manage({ action: "inspect", json: exported.json })).toMatchObject({
      kind: "trial",
      passed: true,
      tests: 2,
    });
    expect(yield* listDocumentExtensions()).toEqual([]);
    yield* insertBot(botId);
    const id = reference.id;
    const install = {
      id,
      action: "install",
      digest: current.digest,
      expectedRevision: 0,
    } as const;
    expect(yield* manage(install)).toMatchObject({
      extensions: [{ enabled: false, botIds: [] }],
    });
    yield* manage({ action: "enable", id, expectedRevision: 1 });
    const selected = { id, digest: current.digest, botId };
    expect(yield* authorized({ ...selected, revision: 2 })).toBeUndefined();
    yield* manage({ action: "grant", id, botId, expectedRevision: 2 });
    const run = Effect.fn("Test.runAuthorizedSelection")(function* (
      digest: string,
      revision: number,
    ) {
      const json = yield* authorized({ id, botId, digest, revision });
      if (!json) throw new Error("Expected authorized document package");
      return yield* executor.execute({ operation: "run", json, text: "# **Hello**" });
    });
    expect(yield* run(current.digest, 3)).toMatchObject({ _tag: "run", text: "Hello" });
    expect(yield* manage({ ...install, digest: older.digest, expectedRevision: 3 })).toMatchObject({
      extensions: [{ revision: 4, installedDigest: older.digest, enabled: false, botIds: [] }],
    });
    expect(yield* authorized({ ...selected, revision: 3 })).toBeUndefined();
    yield* manage({ action: "enable", id, expectedRevision: 4 });
    yield* manage({ action: "grant", id, botId, expectedRevision: 5 });
    expect(yield* run(older.digest, 6)).toMatchObject({ _tag: "run", text: "**Hello**" });
    expect(yield* manage({ action: "uninstall", id, expectedRevision: 6 })).toMatchObject({
      extensions: [{ revision: 7, installedDigest: null, enabled: false, botIds: [] }],
    });
    expect(yield* authorized({ ...selected, digest: older.digest, revision: 6 })).toBeUndefined();
    const latest = reference.releases[0]!;
    expect(latest).toMatchObject({
      version: "1.3.0",
      view: "lines",
      component: "text",
      preview: true,
      summary: true,
    });
    yield* manage({
      ...install,
      digest: latest.digest,
      expectedRevision: 7,
      acceptPreview: true,
      acceptSummary: true,
    });
    yield* manage({ action: "enable", id, expectedRevision: 8 });
    const text = "Hello\nWorld";
    expect(
      yield* manage({
        action: "preview",
        id,
        expectedRevision: 9,
        digest: latest.digest,
        text: "# **Hello**\nWorld",
      }),
    ).toMatchObject({
      kind: "preview",
      text,
      component: ["text", { text, copyable: true }],
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps existing third-party reference IDs manageable alongside the bundled package", () =>
  Effect.gen(function* () {
    const pkg = parseDocumentPackage(first.json);
    const id = "reference.markdown";
    const json = buildDocumentPackage({ ...pkg, manifest: { ...pkg.manifest, id } });
    const digest = documentPackageDigest(json);
    yield* change({ action: "installLocal", id, json, digest, expectedRevision: 0 });
    const owner = verifyHumanOperatePrincipal({
      sessionId: "catalog",
      subject: "owner",
      scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    });
    const catalog = yield* manageDocumentExtensions(
      owner,
      { action: "list" },
      yield* makeDocumentExecutor(),
    );
    expect(catalog).toMatchObject({
      extensions: [
        { id: "exodus.markdown", installedDigest: null },
        { id, installedDigest: digest, releases: [{ source: "personal", digest }] },
      ],
    });
    expect(yield* change({ action: "uninstall", id, expectedRevision: 1 })).toMatchObject({
      installedDigest: null,
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.live("requires confirmation for manual input and discards results after disable", () =>
  Effect.gen(function* () {
    const owner = verifyHumanOperatePrincipal({
      sessionId: "preview-owner",
      subject: "owner",
      scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    });
    const executor = yield* makeDocumentExecutor();
    const json = buildDocumentPackage({
      ...parseDocumentPackage(second.json),
      permissions: ["selection", "manualInput"],
    });
    const digest = documentPackageDigest(json);
    yield* change({ action: "installLocal", id, ...first, expectedRevision: 0 });
    const upgrade = { action: "installLocal", id, json, digest, expectedRevision: 1 } as const;
    expect(yield* Effect.flip(change(upgrade))).toMatchObject({ reason: "confirmation_required" });
    expect(yield* listDocumentExtensions()).toMatchObject([
      { revision: 1, installedDigest: first.digest },
    ]);
    yield* change({ ...upgrade, acceptPreview: true });
    yield* change({ action: "enable", id, expectedRevision: 2 });
    const request = {
      action: "preview",
      id,
      digest,
      expectedRevision: 3,
      text: "# **Heading**",
    } as const;
    expect(yield* manageDocumentExtensions(undefined, request, executor)).toMatchObject({
      reason: "permission_denied",
    });
    expect(yield* manageDocumentExtensions(owner, request, executor)).toMatchObject({
      kind: "preview",
      text: "**Heading**",
    });
    const sql = yield* SqlClient.SqlClient;
    expect(
      yield* manageDocumentExtensions(owner, request, {
        execute: (input) =>
          executor
            .execute(input)
            .pipe(
              Effect.tap(() =>
                change({ action: "disable", id, expectedRevision: 3 }).pipe(
                  Effect.provideService(SqlClient.SqlClient, sql),
                  Effect.orDie,
                ),
              ),
            ),
      }),
    ).toMatchObject({ kind: "rejected", reason: "conflict" });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("never derives a bundled origin from a claimed author or a copied extension ID", () =>
  Effect.gen(function* () {
    const selfReported = {
      ...parseDocumentPackage(first.json),
      author: "Exodus",
      navigation: true,
    } as const;
    const json = buildDocumentPackage(selfReported);
    const local = yield* change({
      action: "installLocal",
      id,
      json,
      digest: documentPackageDigest(json),
      expectedRevision: 0,
    });
    expect(local.releases).toMatchObject([
      { source: "personal", author: "Exodus", navigation: true },
    ]);
    const reserved = "exodus.markdown";
    const fake = buildDocumentPackage({
      ...selfReported,
      manifest: { ...selfReported.manifest, id: reserved },
    });
    for (const action of ["installLocal", "publish"] as const) {
      expect(
        yield* Effect.flip(
          change({
            action,
            id: reserved,
            json: fake,
            digest: documentPackageDigest(fake),
            expectedRevision: 0,
          }),
        ),
      ).toMatchObject({
        reason: "invalid_package",
      });
    }
    expect(yield* listDocumentExtensions()).toEqual([local]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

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
        yield* runMigrations();
        yield* insertBot(botId);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO exodus_document_extensions(extension_id,revision) VALUES (${id},1)`;
        yield* sql`INSERT INTO exodus_document_packages(digest,extension_id,version,source,document) VALUES (${first.digest},${id},'1.0.0','personal',${json})`;
        yield* sql`UPDATE exodus_document_extensions SET installed_digest=${first.digest} WHERE extension_id=${id}`;
        yield* sql`INSERT INTO exodus_document_grants(extension_id,bot_id) VALUES (${id},${botId})`;
        yield* sql`UPDATE exodus_document_extensions SET enabled=1,revision=3 WHERE extension_id=${id}`;
        yield* sql`UPDATE exodus_document_grants SET valid_from=3 WHERE extension_id=${id}`;
        expect(yield* authorized({ ...target, revision: 2 })).toBeUndefined();
        return (yield* listDocumentExtensions())[0]!;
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
      expect(yield* authorized({ ...target, revision: 3 })).toBe(first.json);
      expect(yield* authorized({ ...target, botId: other, revision: 3 })).toBeUndefined();
      expect(yield* authorized({ ...target, revision: 4, digest: second.digest })).toBeUndefined();
      yield* change({ id, action: "revoke", botId, expectedRevision: 4 });
      expect(yield* authorized({ ...target, botId: other, revision: 4 })).toBe(first.json);
      expect(yield* authorized({ ...target, revision: 5 })).toBeUndefined();
      expect(yield* authorized({ ...target, botId: other, revision: 5 })).toBe(first.json);
      const disabled = yield* change({ id, action: "disable", expectedRevision: 5 });
      expect(disabled.botIds).toEqual([other]);
      expect(yield* authorized({ ...target, botId: other, revision: 6 })).toBeUndefined();
      const reenabled = yield* change({ id, action: "enable", expectedRevision: 6 });
      expect(reenabled.grantValidFrom).toEqual({ [other]: 7 });
      expect(yield* authorized({ ...target, botId: other, revision: 5 })).toBeUndefined();
      expect(yield* authorized({ ...target, botId: other, revision: 7 })).toBe(first.json);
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
