import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
} from "@exodus/contracts/access";
import { MessageId, ThreadId, Revision, RequestId } from "@exodus/contracts/protocol/identity";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  mainMessageSourceId,
  publishMainUserMessage,
} from "../../../src/source/reader/mainMessageSources.ts";
import { renameBotInTx } from "../../../src/bot/identity/botStore.ts";
import {
  finalizeDeletionBotInTx,
  setDeletionBarrierInTx,
} from "../../../src/bot/lifecycle/lifecycleStore.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { type LaunchEditorInput } from "../../../src/platform/process/externalLauncher.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as WorkspaceFileSystem from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import { documentFiles } from "./documentFiles.testkit.ts";
import { workbenchDocuments } from "../../../src/work/document/workbenchDocuments.ts";
import { inspectFile } from "../../../src/work/document/workbenchDocumentCatalog.ts";
import { organizeDocuments } from "../../../src/work/document/documentOrganization.ts";
import { personalDocumentTitle } from "../../../src/access/disclosure/personalDocument.ts";
import { insertBot } from "../../access/session/Authorization.testkit.ts";

const owner = BotId.make("77d22955-b13b-4e84-874c-c0213904254d");
const peer = BotId.make("53889f1e-100a-4898-ac15-819eafe3ec13");
const at = "2026-12-01T00:00:00.000Z";
const fileManager = verifyHumanOperatePrincipal({
  sessionId: "user",
  subject: "user",
  scopes: [
    AuthFilesystemReadScope,
    AuthFilesystemWriteScope,
    AuthOrchestrationOperateScope,
    AuthOrchestrationReadScope,
  ],
});
const draft = { action: "create", botId: owner, name: "draft.md", contents: "first" } as const;

const runtime = (launches: LaunchEditorInput[] = [], projectRoot?: string) =>
  Layer.merge(documentFiles(launches, projectRoot), SourceAuthorization.layer).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "workbench-documents-" })),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const setup = Effect.fn("WorkbenchDocumentsTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir } = yield* ServerConfig;
  const root = path.join(baseDir, "documents");
  yield* insertBot(owner);
  yield* insertBot(peer);
  return { fs, path, root, file: path.join(root, owner, draft.name) };
});

it.effect(
  "creates ordinary files on first save without adding a workspace or using Bot names",
  () =>
    Effect.gen(function* () {
      const { fs, path, root, file } = yield* setup();
      expect(yield* workbenchDocuments({ action: "list", botId: owner })).toEqual({
        kind: "list",
        documents: [],
      });
      expect(yield* fs.exists(root)).toBe(false);
      const saved = yield* workbenchDocuments(draft);
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      expect(yield* fs.readFileString(file)).toBe(draft.contents);
      expect((yield* workbenchDocuments({ ...draft, contents: "overwrite" })).kind).toBe(
        "conflict",
      );
      expect((yield* workbenchDocuments({ ...draft, botId: peer, contents: "other" })).kind).toBe(
        "saved",
      );
      expect(yield* fs.readFileString(path.join(root, peer, draft.name))).toBe("other");
      yield* renameBotInTx({ botId: owner, name: "Renamed", expectedVersion: null });
      const { documentId } = saved.document;
      expect(yield* workbenchDocuments({ action: "read", documentId, botId: owner })).toMatchObject(
        {
          kind: "read",
          contents: "first",
          document: { documentId, title: draft.name, ownerBotId: owner },
        },
      );
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const ordinaryWrite = yield* files
        .writeFile({
          cwd: path.join(root, owner),
          relativePath: draft.name,
          contents: "unrelated",
        })
        .pipe(Effect.result);
      expect(ordinaryWrite._tag).toBe("Failure");
      expect(yield* fs.readFileString(file)).toBe("first");
    }).pipe(Effect.provide(runtime())),
);

it.effect("recovers an exact managed document revision without recreating a missing file", () =>
  Effect.gen(function* () {
    const { fs, file } = yield* setup();
    const saved = yield* workbenchDocuments(draft);
    if (saved.kind !== "saved") return yield* Effect.die(saved);
    const { documentId } = saved.document;
    yield* fs.remove(file);
    expect(yield* workbenchDocuments({ action: "read", documentId }, fileManager)).toEqual({
      kind: "missing",
    });
    const history = yield* workbenchDocuments({ action: "history", documentId }, fileManager);
    expect(history).toMatchObject({ kind: "history", versions: [{ digest: saved.digest }] });
    const version = { action: "version", documentId, digest: saved.digest } as const;
    expect(yield* workbenchDocuments(version, fileManager)).toEqual({
      kind: "version",
      digest: saved.digest,
      contents: draft.contents,
    });
    expect(yield* workbenchDocuments(version)).toEqual({ kind: "missing" });
    expect(yield* fs.exists(file)).toBe(false);
  }).pipe(Effect.provide(runtime())),
);

it.effect("checks the saved revision against both concurrent and external edits", () =>
  Effect.gen(function* () {
    const { fs, file } = yield* setup();
    const saved = yield* workbenchDocuments(draft);
    if (saved.kind !== "saved") return yield* Effect.die(saved);
    const { documentId } = saved.document;
    const edit = {
      action: "edit",
      documentId,
      contents: "edited",
      expectedDigest: saved.digest,
      expectedMtimeNs: saved.mtimeNs,
    } as const;
    const edited = yield* workbenchDocuments(edit);
    if (edited.kind !== "saved") return yield* Effect.die(edited);
    expect(yield* fs.readFileString(file)).toBe("edited");
    expect((yield* workbenchDocuments({ ...edit, contents: "stale" })).kind).toBe("conflict");
    yield* fs.writeFileString(file, "external");
    expect(
      (yield* workbenchDocuments({
        ...edit,
        expectedDigest: edited.digest,
        expectedMtimeNs: edited.mtimeNs,
      })).kind,
    ).toBe("conflict");
    expect(yield* workbenchDocuments({ action: "read", documentId })).toMatchObject({
      kind: "read",
      contents: "external",
    });
  }).pipe(Effect.provide(runtime())),
);

it.effect(
  "rechecks a shared reference before opening and keeps the user file after Bot deletion",
  () => {
    const launches: LaunchEditorInput[] = [];
    return Effect.gen(function* () {
      const { file } = yield* setup();
      const saved = yield* workbenchDocuments(draft);
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      const { documentId } = saved.document;
      const ref = { documentId, botId: peer };
      const list = { action: "list", botId: peer } as const;
      expect((yield* workbenchDocuments({ action: "read", ...ref })).kind).toBe("denied");
      expect((yield* workbenchDocuments({ action: "share", ...ref })).kind).toBe("ok");
      expect(yield* workbenchDocuments(list)).toMatchObject({
        kind: "list",
        documents: [{ documentId, title: draft.name }],
      });
      expect(yield* workbenchDocuments({ action: "read", ...ref })).toMatchObject({
        kind: "read",
        contents: "first",
      });
      expect((yield* workbenchDocuments({ action: "reveal", ...ref })).kind).toBe("ok");
      expect(launches).toMatchObject([{ cwd: file, editor: "file-manager", reveal: true }]);
      expect((yield* workbenchDocuments({ action: "revoke", ...ref })).kind).toBe("ok");
      expect(yield* workbenchDocuments(list)).toEqual({ kind: "list", documents: [] });
      expect((yield* workbenchDocuments({ action: "read", ...ref })).kind).toBe("denied");
      expect((yield* workbenchDocuments({ action: "reveal", ...ref })).kind).toBe("denied");
      expect(launches).toHaveLength(1);
      yield* setDeletionBarrierInTx(owner, at);
      yield* finalizeDeletionBotInTx(owner, at);
      expect((yield* workbenchDocuments({ action: "read", documentId, botId: owner })).kind).toBe(
        "denied",
      );
      expect(yield* workbenchDocuments({ action: "read", documentId })).toMatchObject({
        kind: "read",
        contents: "first",
      });
    }).pipe(Effect.provide(runtime(launches)));
  },
);

it.effect.skipIf(!symlinksSupported)(
  "refuses a linked documents root without writing outside",
  () =>
    Effect.gen(function* () {
      const { fs, root } = yield* setup();
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "outside-documents-" });
      yield* fs.symlink(outside, root);
      expect(["invalid", "denied", "failed"]).toContain((yield* workbenchDocuments(draft)).kind);
      expect(yield* fs.readDirectory(outside)).toEqual([]);
    }).pipe(Effect.provide(runtime())),
);

it.effect("requires current project access for a custom destination and its Bot projection", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const projectRoot = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "document-project-" }),
    );
    yield* Effect.gen(function* () {
      const { root, path } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("document-project");
      yield* sql`
        INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectId}, 'Documents', ${projectRoot}, '[]', ${at}, ${at})
      `;
      expect((yield* workbenchDocuments({ ...draft, projectId })).kind).toBe("denied");
      expect(yield* fs.readDirectory(projectRoot)).toEqual([]);
      yield* sql`
        INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, access, revision, created_at, updated_at)
        VALUES (${owner}, ${projectId}, 'active', 'work', 1, ${at}, ${at})
      `;
      const saved = yield* workbenchDocuments({ ...draft, projectId });
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      expect(
        yield* workbenchDocuments(
          { action: "trash", documentId: saved.document.documentId },
          fileManager,
        ),
      ).toEqual({ kind: "denied" });
      expect(
        yield* organizeDocuments(owner, { documentId: saved.document.documentId, folder: "Mine" }),
      ).toBeNull();
      expect(yield* fs.readFileString(path.join(projectRoot, draft.name))).toBe("first");
      expect(yield* fs.exists(root)).toBe(false);
      yield* sql`
        UPDATE exodus_bot_project_grants SET status = 'revoked', revision = revision + 1
        WHERE bot_id = ${owner} AND project_id = ${projectId}
      `;
      expect(yield* workbenchDocuments({ action: "list", botId: owner })).toEqual({
        kind: "list",
        documents: [],
      });
      expect(
        (yield* workbenchDocuments({
          action: "read",
          botId: owner,
          documentId: saved.document.documentId,
        })).kind,
      ).toBe("denied");
    }).pipe(Effect.provide(runtime([], projectRoot)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("recovers only exact interrupted saves and leaves partial files for human review", () =>
  Effect.gen(function* () {
    const { file, fs } = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TRIGGER interrupt_document_receipt BEFORE UPDATE ON exodus_workbench_documents
      WHEN NEW.pending_digest IS NULL BEGIN SELECT RAISE(ABORT,'interrupted'); END`;
    expect((yield* workbenchDocuments(draft)).kind).toBe("failed");
    expect(yield* fs.readFileString(file)).toBe(draft.contents);
    yield* sql`DROP TRIGGER interrupt_document_receipt`;
    const listing = yield* workbenchDocuments({ action: "list" });
    if (listing.kind !== "list") return yield* Effect.die(listing);
    expect(listing.documents).toMatchObject([{ recoveryRequired: true }]);
    const documentId = listing.documents[0]!.documentId;
    expect(yield* workbenchDocuments({ action: "list", botId: owner })).toEqual({
      kind: "list",
      documents: [],
    });
    expect((yield* workbenchDocuments({ action: "share", documentId, botId: peer })).kind).toBe(
      "conflict",
    );
    yield* fs.writeFileString(file, "partial");
    expect((yield* workbenchDocuments(draft)).kind).toBe("conflict");
    expect(yield* fs.readFileString(file)).toBe("partial");
    yield* fs.writeFileString(file, draft.contents);
    expect(yield* workbenchDocuments(draft)).toMatchObject({
      kind: "saved",
      document: { documentId },
    });
    expect(yield* workbenchDocuments({ action: "read", botId: owner, documentId })).toMatchObject({
      kind: "read",
      contents: draft.contents,
    });
  }).pipe(Effect.provide(runtime())),
);

it.effect(
  "rechecks linked output access without giving a matter participant the document or conversation",
  () =>
    Effect.gen(function* () {
      yield* setup();
      const principal = verifyHumanOperatePrincipal({
        sessionId: "human",
        subject: "local",
        scopes: [
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
          AuthFilesystemReadScope,
        ],
      })!;
      const saved = yield* workbenchDocuments(draft);
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      const { documentId } = saved.document;
      const text = {
        title: "Travel plan",
        goal: "Visit",
        decisions: "",
        progress: "",
        questions: [],
        next: "",
      };
      const { matterId, version } = yield* changeMatter(principal, {
        action: "organize",
        requestId: RequestId.make("travel"),
        draft: { text, sources: [], documentIds: [documentId] },
      });
      const editor = verifyHumanOperatePrincipal({
        sessionId: "limited",
        subject: "local",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      })!;
      expect(yield* queryMatters(editor, { action: "open", matterId })).toMatchObject({
        card: { outputs: [] },
      });
      const edited = yield* changeMatter(editor, {
        action: "edit",
        matterId,
        expectedVersion: version,
        requestId: RequestId.make("limited-edit"),
        draft: { text: { ...text, progress: "Booked" }, sources: [], documentIds: [] },
      });
      expect(yield* queryMatters(principal, { action: "open", matterId })).toMatchObject({
        card: { outputs: [{ documentId }] },
        text: { progress: "Booked" },
      });
      expect(yield* workbenchDocuments({ action: "trash", documentId }, fileManager)).toEqual({
        kind: "ok",
      });
      const trash = yield* workbenchDocuments({ action: "list", includeTrash: true }, fileManager);
      if (trash.kind !== "list" || !trash.documents[0]?.trashToken) return yield* Effect.die(trash);
      const hidden = yield* queryMatters(principal, { action: "open", matterId });
      if (hidden.kind !== "open") return yield* Effect.die(hidden);
      expect(hidden.card.outputs).toEqual([]);
      expect(
        yield* workbenchDocuments(
          { action: "restore", documentId, trashToken: trash.documents[0].trashToken },
          fileManager,
        ),
      ).toEqual({ kind: "ok" });
      const staleProjection = yield* changeMatter(principal, {
        action: "edit",
        matterId,
        expectedVersion: edited.version,
        requestId: RequestId.make("edit-after-restore"),
        draft: { text, sources: [], documentIds: hidden.card.outputs.map((doc) => doc.documentId) },
      });
      expect(yield* queryMatters(principal, { action: "open", matterId })).toMatchObject({
        card: { outputs: [{ documentId }] },
      });
      const share = {
        action: "share",
        text,
        matterId,
        expectedVersion: staleProjection.version,
        botId: peer,
        documentIds: [documentId],
      } as const;
      expect(
        yield* Effect.flip(
          changeMatter(principal, { ...share, requestId: RequestId.make("without-doc") }),
        ),
      ).toMatchObject({ _tag: "target_invalidated" });
      expect((yield* workbenchDocuments({ action: "share", documentId, botId: peer })).kind).toBe(
        "ok",
      );
      yield* changeMatter(principal, { ...share, requestId: RequestId.make("with-doc") });
      const view = () => queryMatters(principal, { action: "open", matterId, botId: peer });
      const visible = yield* view();
      expect(visible).toMatchObject({
        kind: "open",
        card: { outputs: [{ documentId, title: draft.name }] },
      });
      if (visible.kind === "open")
        expect(visible.card.outputs).toEqual([{ documentId, title: draft.name }]);
      yield* workbenchDocuments({ action: "revoke", documentId, botId: peer });
      expect(yield* view()).toMatchObject({ kind: "open", card: { outputs: [] } });
    }).pipe(Effect.provide(admissionLayer.pipe(Layer.provideMerge(runtime())))),
);

it.effect(
  "opens a committed message without saving and pins its version across edits and source loss",
  () =>
    Effect.gen(function* () {
      const { fs, root } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      const principal = verifyHumanOperatePrincipal({
        sessionId: "human",
        subject: "local",
        scopes: [
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
          AuthFilesystemReadScope,
        ],
      })!;
      const threadId = ThreadId.make("draft-thread");
      const messageId = MessageId.make("draft-message");
      const source = { sourceId: mainMessageSourceId(messageId), revision: Revision.make(1) };
      yield* publishMainUserMessage({
        botId: owner,
        projectId: null,
        threadId,
        messageId,
        text: draft.contents,
        createdAt: at,
      });
      yield* sql`INSERT INTO exodus_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
      VALUES(${messageId},${threadId},'user',0,${at},${at},${JSON.stringify({ text: draft.contents })})`;
      const open = { action: "delivery", source } as const;
      expect(yield* workbenchDocuments(open)).toEqual({ kind: "denied" });
      expect(yield* workbenchDocuments(open, principal)).toMatchObject({
        kind: "delivery",
        contents: "first",
        documentId: null,
      });
      expect(
        yield* workbenchDocuments({ ...draft, source, contents: "forged" }, principal),
      ).toEqual({ kind: "conflict" });
      expect(yield* fs.exists(root)).toBe(false);
      const saved = yield* workbenchDocuments({ ...draft, source }, principal);
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      const { documentId } = saved.document;
      expect(
        yield* workbenchDocuments({ ...draft, name: "duplicate.md", source }, principal),
      ).toEqual({ kind: "conflict" });
      expect(
        (yield* workbenchDocuments({
          action: "edit",
          documentId,
          expectedDigest: saved.digest,
          expectedMtimeNs: saved.mtimeNs,
          contents: "second",
        })).kind,
      ).toBe("saved");
      expect(yield* workbenchDocuments(open, principal)).toMatchObject({
        documentId,
        digest: saved.digest,
        contents: "first",
      });
      expect(yield* workbenchDocuments({ action: "history", documentId })).toMatchObject({
        origins: [{ ...source, digest: saved.digest }],
        versions: [{}, { digest: saved.digest }],
      });
      yield* sql`DELETE FROM exodus_messages WHERE message_id=${messageId}`;
      expect(yield* workbenchDocuments(open, principal)).toEqual({ kind: "missing" });
      expect(
        yield* workbenchDocuments({ action: "version", documentId, digest: saved.digest }),
      ).toMatchObject({ kind: "version", contents: "first" });
      expect(yield* workbenchDocuments({ action: "read", documentId })).toMatchObject({
        contents: "second",
      });
    }).pipe(Effect.provide(runtime())),
);

it.effect(
  "previews against a dirty editor, pauses on takeover and undoes only unchanged lines",
  () =>
    Effect.gen(function* () {
      const { fs, file } = yield* setup();
      const saved = yield* workbenchDocuments({ ...draft, contents: "one\r\ntwo\r\nthree" });
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      const { documentId } = saved.document;
      const locate = {
        action: "locate",
        documentId,
        revision: { digest: saved.digest, mtimeNs: saved.mtimeNs, byteSize: 15 },
        from: 4,
        to: 7,
      } as const;
      expect(yield* workbenchDocuments(locate)).toMatchObject({
        kind: "location",
        startLine: 2,
        endLine: 2,
      });
      const mode = { kind: "commit", editor: "clean" } as const;
      const command = {
        action: "revise",
        documentId,
        baseDigest: saved.digest,
        expectedDigest: saved.digest,
        expectedMtimeNs: saved.mtimeNs,
        changes: [
          { line: 1, text: "A" },
          { line: 2, text: "B" },
          { line: 3, text: "C" },
        ],
        protectedLines: [],
        mode,
      } as const;
      expect(
        yield* workbenchDocuments({
          ...command,
          mode: { kind: "preview", draft: "mine\r\ntwo\r\nthree" },
          protectedLines: [3],
        }),
      ).toEqual({ kind: "preview", contents: "mine\r\nB\r\nthree", conflicts: [1, 3] });
      for (const editor of ["dirty", "taken_over"] as const)
        expect(yield* workbenchDocuments({ ...command, mode: { kind: "commit", editor } })).toEqual(
          { kind: "paused" },
        );
      expect(yield* fs.readFileString(file)).toBe("one\r\ntwo\r\nthree");
      const result = yield* workbenchDocuments(command);
      if (result.kind !== "revised") return yield* Effect.die(result);
      expect(yield* workbenchDocuments(locate)).toEqual({ kind: "conflict" });
      expect(yield* workbenchDocuments(command)).toEqual(result);
      const undo = {
        action: "undo",
        documentId,
        mode,
        beforeDigest: result.beforeDigest,
        afterDigest: result.digest,
        expectedDigest: result.digest,
        expectedMtimeNs: result.mtimeNs,
        protectedLines: [],
      } as const;
      const single = yield* workbenchDocuments({ ...undo, line: 1 });
      if (single.kind !== "revised") return yield* Effect.die(single);
      expect(yield* fs.readFileString(file)).toBe("one\r\nB\r\nC");
      yield* fs.writeFileString(file, "one\r\nmine\r\nC");
      expect(
        yield* workbenchDocuments({
          ...undo,
          expectedDigest: single.digest,
          expectedMtimeNs: single.mtimeNs,
        }),
      ).toEqual({ kind: "conflict" });
      const current = yield* workbenchDocuments({ action: "read", documentId });
      if (current.kind !== "read") return yield* Effect.die(current);
      expect(
        yield* workbenchDocuments({
          ...undo,
          expectedDigest: current.digest,
          expectedMtimeNs: current.mtimeNs,
        }),
      ).toMatchObject({ kind: "revised", conflicts: [1, 2] });
      expect(yield* fs.readFileString(file)).toBe("one\r\nmine\r\nthree");
    }).pipe(Effect.provide(runtime())),
);

it.effect(
  "preserves shared references through organization and restore, and binds deletion to the trashed file",
  () =>
    Effect.gen(function* () {
      const { fs, file } = yield* setup();
      const human = fileManager;
      const saved = yield* workbenchDocuments(draft);
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      const { documentId } = saved.document;
      yield* workbenchDocuments({ action: "share", documentId, botId: peer });
      const organize = { documentId, folder: "Ideas" };
      expect(yield* organizeDocuments(peer, organize)).toBeNull();
      expect(yield* organizeDocuments(owner, organize)).toMatchObject([organize]);
      const read = { action: "read", documentId, botId: peer } as const;
      expect(yield* workbenchDocuments(read)).toMatchObject({ kind: "read", document: organize });
      const trash = { action: "trash", documentId } as const;
      expect(yield* workbenchDocuments(trash)).toEqual({ kind: "denied" });
      const move = Effect.fn("test.trash")(function* () {
        expect(yield* workbenchDocuments(trash, human)).toEqual({ kind: "ok" });
        const result = yield* workbenchDocuments({ action: "list", includeTrash: true }, human);
        if (result.kind !== "list" || !result.documents[0]?.trashToken)
          return yield* Effect.die(result);
        return result.documents[0].trashToken;
      });
      const trashToken = yield* move();
      expect(yield* personalDocumentTitle(documentId, owner)).toBeUndefined();
      expect(yield* workbenchDocuments(read)).toEqual({ kind: "missing" });
      expect(
        yield* workbenchDocuments({ action: "restore", documentId, trashToken }, human),
      ).toEqual({ kind: "ok" });
      expect(yield* workbenchDocuments(read)).toMatchObject({ kind: "read", document: organize });
      const purge = { action: "purge", documentId, trashToken, confirmed: true } as const;
      const current = { ...purge, trashToken: yield* move() };
      expect(yield* workbenchDocuments(purge, human)).toEqual({ kind: "conflict" });
      expect(yield* workbenchDocuments(current)).toEqual({ kind: "denied" });
      const sql = yield* SqlClient.SqlClient;
      const [stored] = yield* sql<{
        title: string;
      }>`SELECT title FROM exodus_workbench_documents WHERE document_id=${documentId}`;
      const path = yield* Path.Path;
      const bin = path.join(path.dirname(file), stored!.title);
      yield* fs.writeFileString(bin, "changed");
      expect(yield* workbenchDocuments(current, human)).toEqual({ kind: "conflict" });
      expect(yield* fs.readFileString(bin)).toBe("changed");
      yield* fs.writeFileString(bin, draft.contents);
      expect(
        yield* workbenchDocuments(
          { action: "restore", documentId, trashToken: current.trashToken },
          human,
        ),
      ).toEqual({ kind: "ok" });
      expect(yield* workbenchDocuments({ ...purge, trashToken: yield* move() }, human)).toEqual({
        kind: "ok",
      });
      expect(yield* fs.exists(file)).toBe(false);
      expect(
        yield* sql`SELECT * FROM exodus_workbench_versions WHERE document_id=${documentId}`,
      ).toHaveLength(0);
    }).pipe(Effect.provide(runtime())),
);

it.effect(
  "reports live file bytes and retains missing receipts as unknown in human inventory",
  () =>
    Effect.gen(function* () {
      const { file, fs } = yield* setup();
      yield* workbenchDocuments(draft);
      const inventory = { action: "list", includeTrash: true } as const;
      yield* fs.writeFileString(file, "湖畔");
      expect(yield* workbenchDocuments(inventory, fileManager)).toMatchObject({
        kind: "list",
        documents: [{ byteSize: 6 }],
      });
      yield* fs.remove(file);
      expect(yield* workbenchDocuments(inventory, fileManager)).toMatchObject({
        kind: "list",
        documents: [{ byteSize: null, missingFile: true }],
      });
      expect(yield* workbenchDocuments({ ...inventory, botId: owner }, fileManager)).toEqual({
        kind: "denied",
      });
    }).pipe(Effect.provide(runtime())),
);

it.effect("reopens an interrupted edit and protects external changes from stale writes", () =>
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig;
    const open = () => documentFiles().pipe(Layer.provideMerge(Sqlite.layerFromPath(dbPath)));
    const { saved, edit, file } = yield* Effect.gen(function* () {
      const { fs, file } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      const saved = yield* workbenchDocuments(draft);
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      const edit = {
        action: "edit",
        documentId: saved.document.documentId,
        contents: "second",
        expectedDigest: saved.digest,
        expectedMtimeNs: saved.mtimeNs,
      } as const;
      // The trigger disappears with this connection, leaving only the committed intent.
      yield* sql`CREATE TEMP TRIGGER interrupt_receipt
        BEFORE UPDATE ON main.exodus_workbench_documents
        WHEN NEW.pending_digest IS NULL BEGIN SELECT RAISE(ABORT,'interrupted'); END`;
      expect(yield* workbenchDocuments(edit)).toEqual({ kind: "failed" });
      expect(yield* fs.readFileString(file)).toBe(edit.contents);
      return { saved, edit, file };
    }).pipe(Effect.provide(open()));

    yield* TestClock.adjust("1 second");
    const { documentId } = edit;
    const read = { action: "read", documentId } as const;
    const recovered = yield* Effect.gen(function* () {
      expect(yield* workbenchDocuments({ ...read, botId: owner })).toEqual({ kind: "denied" });
      expect(yield* workbenchDocuments({ action: "history", documentId })).toMatchObject({
        versions: [{ digest: saved.digest }],
      });
      const current = yield* workbenchDocuments(read);
      if (current.kind !== "read") return yield* Effect.die(current);
      expect(current.contents).toBe(edit.contents);
      expect(current.document).not.toHaveProperty("recoveryRequired");
      expect(current.document.updatedAt).not.toBe(saved.document.updatedAt);
      expect(yield* workbenchDocuments({ ...edit, contents: "stale" })).toEqual({
        kind: "conflict",
      });
      return current;
    }).pipe(Effect.provide(open()));

    yield* Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      expect(yield* workbenchDocuments(read)).toEqual(recovered);
      expect(yield* workbenchDocuments(edit)).toEqual({
        kind: "saved",
        document: recovered.document,
        digest: recovered.digest,
        mtimeNs: recovered.mtimeNs,
      });
      expect(yield* workbenchDocuments({ action: "list" })).toMatchObject({
        documents: [{ documentId }],
      });
      expect(yield* workbenchDocuments({ action: "history", documentId })).toMatchObject({
        versions: [{ digest: recovered.digest }, { digest: saved.digest }],
      });
      yield* fs.writeFileString(file, "external");
      expect(yield* workbenchDocuments(edit)).toEqual({ kind: "conflict" });
      expect(yield* fs.readFileString(file)).toBe("external");
    }).pipe(Effect.provide(open()));
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "workbench-reopen-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("recovers a whole-version undo without letting an older editor overwrite it", () =>
  Effect.gen(function* () {
    const { fs, file } = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    const contents = "first\r\nsecond\r\n";
    const saved = yield* workbenchDocuments({ ...draft, contents });
    if (saved.kind !== "saved") return yield* Effect.die(saved);
    const { documentId } = saved.document;
    // Ensure distinct generations even on filesystems with coarse timestamps.
    yield* fs.utimes(file, 1, 1);
    const original = yield* workbenchDocuments({ action: "read", documentId });
    if (original.kind !== "read") return yield* Effect.die(original);
    const edit = {
      action: "edit",
      documentId,
      contents: "first\nsecond\n",
      expectedDigest: original.digest,
      expectedMtimeNs: original.mtimeNs,
    } as const;
    const changed = yield* workbenchDocuments(edit);
    if (changed.kind !== "saved") return yield* Effect.die(changed);
    const undo = {
      action: "undo",
      documentId,
      beforeDigest: original.digest,
      afterDigest: changed.digest,
      expectedDigest: changed.digest,
      expectedMtimeNs: changed.mtimeNs,
      protectedLines: [],
      mode: { kind: "commit", editor: "clean" },
    } as const;
    expect(
      yield* workbenchDocuments({ ...undo, mode: { kind: "preview", draft: edit.contents } }),
    ).toEqual({ kind: "preview", contents, conflicts: [] });
    yield* sql`CREATE TEMP TRIGGER interrupt_undo BEFORE UPDATE ON main.exodus_workbench_documents
      WHEN NEW.pending_digest IS NULL BEGIN SELECT RAISE(ABORT,'interrupted'); END`;
    expect(yield* workbenchDocuments(undo)).toEqual({ kind: "failed" });
    expect(yield* fs.readFileString(file)).toBe(contents);
    yield* sql`DROP TRIGGER interrupt_undo`;
    const restored = yield* workbenchDocuments({ action: "read", documentId });
    if (restored.kind !== "read") return yield* Effect.die(restored);
    expect(restored.digest).toBe(original.digest);
    expect(restored.document).not.toHaveProperty("recoveryRequired");
    expect(yield* workbenchDocuments(undo)).toEqual({
      kind: "revised",
      beforeDigest: changed.digest,
      digest: original.digest,
      mtimeNs: restored.mtimeNs,
      conflicts: [],
    });
    expect(yield* workbenchDocuments(edit)).toEqual({ kind: "conflict" });
    expect(
      yield* workbenchDocuments({ action: "version", documentId, digest: changed.digest }),
    ).toEqual({ kind: "version", digest: changed.digest, contents: edit.contents });
    expect(yield* fs.readFileString(file)).toBe(contents);
  }).pipe(Effect.provide(runtime())),
);

it.effect("keeps a durable revision intent and reconciles the exact on-disk revision", () =>
  Effect.gen(function* () {
    const { fs, file } = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    const saved = yield* workbenchDocuments(draft);
    if (saved.kind !== "saved") return yield* Effect.die(saved);
    const { documentId } = saved.document;
    const edit = {
      action: "edit",
      documentId,
      contents: "second",
      expectedDigest: saved.digest,
      expectedMtimeNs: saved.mtimeNs,
    } as const;
    yield* sql`CREATE TRIGGER interrupt_intent BEFORE INSERT ON exodus_workbench_revision_intents
      BEGIN SELECT RAISE(ABORT,'cannot stage'); END`;
    expect(yield* workbenchDocuments(edit)).toEqual({ kind: "failed" });
    expect(yield* fs.readFileString(file)).toBe(draft.contents);
    yield* sql`DROP TRIGGER interrupt_intent`;
    yield* sql`CREATE TRIGGER interrupt_revision_receipt BEFORE UPDATE ON exodus_workbench_documents
      WHEN NEW.pending_digest IS NULL BEGIN SELECT RAISE(ABORT,'cannot settle'); END`;
    expect(yield* workbenchDocuments(edit)).toEqual({ kind: "failed" });
    expect(yield* fs.readFileString(file)).toBe(edit.contents);
    expect(yield* workbenchDocuments({ action: "read", documentId, botId: owner })).toEqual({
      kind: "denied",
    });
    expect(yield* workbenchDocuments({ action: "list" })).toMatchObject({
      kind: "list",
      documents: [{ documentId, recoveryRequired: true }],
    });
    yield* sql`DROP TRIGGER interrupt_revision_receipt`;
    yield* fs.writeFileString(file, "a separate external edit");
    expect(yield* workbenchDocuments(edit)).toEqual({ kind: "conflict" });
    expect(yield* fs.readFileString(file)).toBe("a separate external edit");
    // Repair to the recorded write result. Replaying must not write the file again.
    yield* fs.writeFileString(file, edit.contents);
    const disk = yield* workbenchDocuments({ action: "read", documentId });
    const recovered = yield* workbenchDocuments(edit);
    expect(disk.kind).toBe("read");
    expect(recovered.kind).toBe("saved");
    if (disk.kind !== "read" || recovered.kind !== "saved") return yield* Effect.die(recovered);
    expect(recovered.mtimeNs).toEqual(disk.mtimeNs);
    expect(recovered.document).not.toHaveProperty("recoveryRequired");
    expect(yield* workbenchDocuments(edit)).toEqual(recovered);
    expect(yield* workbenchDocuments({ action: "history", documentId })).toMatchObject({
      kind: "history",
      versions: [{ digest: recovered.digest }, { digest: saved.digest }],
    });
  }).pipe(Effect.provide(runtime())),
);

it.effect(
  "reuses active names and restores old and new trash without overwriting files or history",
  () =>
    Effect.gen(function* () {
      const { fs, file, path } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      const original = yield* workbenchDocuments(draft);
      if (original.kind !== "saved") return yield* Effect.die(original);
      const { documentId } = original.document;
      const fileInfo = yield* inspectFile({ cwd: path.dirname(file), relativePath: draft.name });
      yield* sql`UPDATE exodus_workbench_documents SET trash_token='old', trash_identity=${fileInfo!.identity} WHERE document_id=${documentId}`;
      const replacement = yield* workbenchDocuments({ ...draft, contents: "new" }, fileManager);
      if (replacement.kind !== "saved") return yield* Effect.die(replacement);
      const list = yield* workbenchDocuments({ action: "list", includeTrash: true }, fileManager);
      if (list.kind !== "list") return yield* Effect.die(list);
      expect(list.documents.map((d) => d.title)).toEqual([draft.name, draft.name]);
      const trashToken = list.documents.find((d) => d.documentId === documentId)!.trashToken!;
      const restore = { action: "restore", documentId, trashToken } as const;
      expect(yield* workbenchDocuments(restore, fileManager)).toEqual({ kind: "conflict" });
      expect(yield* workbenchDocuments({ ...restore, name: "../escape" }, fileManager)).toEqual({
        kind: "invalid",
      });
      const other = path.join(path.dirname(file), "another.md");
      yield* fs.writeFileString(other, "external");
      expect(yield* workbenchDocuments({ ...restore, name: "another.md" }, fileManager)).toEqual({
        kind: "conflict",
      });
      expect(yield* fs.readFileString(other)).toBe("external");
      expect(yield* workbenchDocuments({ ...restore, name: "saved.md" }, fileManager)).toEqual({
        kind: "ok",
      });
      expect(yield* fs.readFileString(file)).toBe("new");
      expect(yield* workbenchDocuments({ action: "read", documentId })).toMatchObject({
        kind: "read",
        contents: "first",
        document: { title: "saved.md", documentId },
      });
      expect(
        yield* workbenchDocuments({ action: "version", documentId, digest: original.digest }),
      ).toMatchObject({ contents: "first" });
      expect(yield* workbenchDocuments({ action: "trash", documentId }, fileManager)).toEqual({
        kind: "ok",
      });
      expect(
        (yield* workbenchDocuments({ ...draft, name: "saved.md", contents: "third" })).kind,
      ).toBe("saved");
    }).pipe(Effect.provide(runtime())),
);

it.effect("only forgets a confirmed missing receipt and never deletes a replacement", () =>
  Effect.gen(function* () {
    const { fs, file } = yield* setup();
    const saved = yield* workbenchDocuments(draft);
    if (saved.kind !== "saved") return yield* Effect.die(saved);
    const documentId = saved.document.documentId;
    const forget = {
      action: "forgetMissing",
      documentId,
      title: draft.name,
      trashToken: null,
      confirmed: true,
    } as const;
    yield* fs.remove(file);
    expect(yield* workbenchDocuments(forget)).toEqual({ kind: "denied" });
    yield* fs.writeFileString(file, "replacement");
    expect(yield* workbenchDocuments(forget, fileManager)).toEqual({ kind: "conflict" });
    expect(yield* fs.readFileString(file)).toBe("replacement");
    yield* fs.remove(file);
    expect(yield* workbenchDocuments(forget, fileManager)).toEqual({ kind: "ok" });
    expect(yield* workbenchDocuments({ action: "history", documentId }, fileManager)).toEqual({
      kind: "missing",
    });
  }).pipe(Effect.provide(runtime())),
);

it.effect("resumes the exact trash move after a failed receipt transaction", () =>
  Effect.gen(function* () {
    const { fs, file } = yield* setup();
    const saved = yield* workbenchDocuments(draft);
    if (saved.kind !== "saved") return yield* Effect.die(saved);
    const documentId = saved.document.documentId;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TRIGGER fail_move BEFORE UPDATE OF title ON exodus_workbench_documents BEGIN SELECT RAISE(ABORT,'interrupted'); END`;
    expect(yield* workbenchDocuments({ action: "trash", documentId }, fileManager)).toEqual({
      kind: "failed",
    });
    expect(yield* fs.exists(file)).toBe(false);
    expect(
      yield* workbenchDocuments({ action: "list", includeTrash: true }, fileManager),
    ).toMatchObject({ documents: [{ pendingMove: "trash" }] });
    expect((yield* workbenchDocuments(draft)).kind).toBe("conflict");
    yield* sql`DROP TRIGGER fail_move`;
    expect(yield* workbenchDocuments({ action: "resumeMove", documentId }, fileManager)).toEqual({
      kind: "ok",
    });
    const list = yield* workbenchDocuments({ action: "list", includeTrash: true }, fileManager);
    if (list.kind !== "list") return yield* Effect.die(list);
    expect(
      yield* workbenchDocuments(
        { action: "restore", documentId, trashToken: list.documents[0]!.trashToken! },
        fileManager,
      ),
    ).toEqual({ kind: "ok" });
    expect(yield* fs.readFileString(file)).toBe(draft.contents);
  }).pipe(Effect.provide(runtime())),
);

it.effect(
  "exports pinned managed bytes and reports portable dependencies and table losses without a project",
  () =>
    Effect.gen(function* () {
      const { fs, file } = yield* setup();
      const saved = yield* workbenchDocuments(draft);
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      const input = {
        action: "exportDocument",
        documentId: saved.document.documentId,
        digest: saved.digest,
        mtimeNs: saved.mtimeNs,
        format: "package",
      } as const;
      expect(yield* workbenchDocuments(input)).toEqual({ kind: "denied" });
      expect(yield* workbenchDocuments({ ...input, mtimeNs: "1" }, fileManager)).toEqual({
        kind: "conflict",
      });
      const exported = yield* workbenchDocuments(input, fileManager);
      if (exported.kind !== "transfer" || exported.result.kind !== "exported")
        return yield* Effect.die(exported);
      expect(
        JSON.parse(Buffer.from(exported.result.files[0]!.base64, "base64").toString()),
      ).toEqual({
        version: 1,
        markdown: "first",
        resources: [],
        views: [],
      });
      expect(yield* fs.readFileString(file)).toBe("first");
      const withImage = yield* workbenchDocuments({
        ...draft,
        name: "image.md",
        contents: "![ref](assets/a.png)",
      });
      if (withImage.kind !== "saved") return yield* Effect.die(withImage);
      expect(
        yield* workbenchDocuments(
          {
            ...input,
            documentId: withImage.document.documentId,
            digest: withImage.digest,
            mtimeNs: withImage.mtimeNs,
          },
          fileManager,
        ),
      ).toMatchObject({
        kind: "transfer",
        result: { kind: "preflight", missing: ["assets/a.png"] },
      });
      const table = yield* workbenchDocuments({
        ...draft,
        name: "table.json",
        contents: '[{"amount":1}]',
      });
      if (table.kind !== "saved") return yield* Effect.die(table);
      const convert = {
        ...input,
        format: "csv",
        documentId: table.document.documentId,
        digest: table.digest,
        mtimeNs: table.mtimeNs,
      } as const;
      const review = yield* workbenchDocuments(convert, fileManager);
      if (review.kind !== "losses") return yield* Effect.die(review);
      expect(
        yield* workbenchDocuments({ ...convert, acceptedLosses: review.losses }, fileManager),
      ).toMatchObject({ kind: "transfer", result: { kind: "exported" } });
    }).pipe(Effect.provide(runtime())),
);
