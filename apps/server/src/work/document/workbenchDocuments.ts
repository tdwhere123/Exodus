// @effect-diagnostics nodeBuiltinImport:off -- verify ordinary files on the current Host.
import { planReplyEdit } from "./documentReply.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { BotId, ProjectId, RunId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { authorizeHumanSourceRead } from "../../access/disclosure/SourceAuthorization.ts";
import { AuthFilesystemWriteScope } from "@exodus/contracts/access";
import {
  isVerifiedHumanOperatePrincipal,
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { readUnifiedBodyPage } from "../../source/reader/UnifiedSourceReader.ts";
import type {
  WorkbenchDocument,
  WorkbenchDocumentCommand,
  WorkbenchDocumentResult,
} from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { readGrant } from "../../access/project-grants/ProjectGrants.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { ExternalLauncher } from "../../platform/process/externalLauncher.ts";
import { documentDirectory, validDocumentName } from "../../workspace/files/fs/documentPath.ts";
import { PROJECT_READ_FILE_MAX_BYTES } from "../../workspace/files/fs/io/WorkspaceFileReader.ts";
import { WorkspaceFileSystem } from "../../workspace/files/fs/WorkspaceFileSystem.ts";
import { planDocumentRevision } from "./documentRevision.ts";

type Receipt = Omit<WorkbenchDocument, "sharedWith"> & {
  projectRoot: string | null;
  trashIdentity?: string | null;
  pendingDigest: string | null;
};
const active = Effect.fn("Workbench.active")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  return (
    (yield* sql`SELECT 1 FROM exodus_bots WHERE bot_id=${botId} AND lifecycle='active' AND deletion_barrier_at IS NULL`)
      .length === 1
  );
});

const rootFor = Effect.fn("Workbench.root")(function* (id: ProjectId) {
  const sql = yield* SqlClient.SqlClient;
  const [project] = yield* sql<{
    root: string;
  }>`SELECT workspace_root AS root FROM projection_projects WHERE project_id=${id} AND deleted_at IS NULL`;
  if (!project) return null;
  return yield* Effect.promise(() => NodeFSP.realpath(project.root).catch(() => null));
});

const audience = Effect.fn("Workbench.audience")(function* (row: Receipt, viewer?: BotId) {
  if (viewer && row.pendingDigest) return null;
  const sql = yield* SqlClient.SqlClient;
  if (row.projectId && (yield* rootFor(row.projectId)) !== row.projectRoot) return null;
  if (viewer && !(yield* active(viewer))) return null;
  if (viewer && row.projectId && (yield* readGrant(viewer, row.projectId))?.status !== "active")
    return null;
  const shares = yield* sql<{ botId: BotId }>`
    SELECT s.bot_id AS botId FROM exodus_workbench_shares s
    JOIN exodus_bots b ON s.bot_id=b.bot_id AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL
    LEFT JOIN exodus_bot_project_grants g ON s.bot_id=g.bot_id AND g.project_id=${row.projectId}
    WHERE s.document_id=${row.documentId}
    AND (s.project_revision IS NULL OR (g.status='active' AND g.revision=s.project_revision))
    ORDER BY s.bot_id`;
  if (viewer && row.ownerBotId !== viewer && !shares.some((s) => s.botId === viewer)) return null;
  const { documentId, ownerBotId, title, projectId, updatedAt } = row;
  return {
    documentId,
    ownerBotId,
    title,
    projectId,
    updatedAt,
    ...(row.folder ? { folder: row.folder } : {}),
    ...(row.trashToken ? { trashToken: row.trashToken } : {}),
    ...(row.pendingDigest ? { recoveryRequired: true as const } : {}),
    sharedWith: viewer ? [] : shares.map((s) => s.botId),
  };
});

function location(baseDir: string, row: Receipt) {
  return {
    cwd: row.projectRoot ?? baseDir,
    relativePath: row.projectId ? row.title : documentDirectory(row.ownerBotId) + "/" + row.title,
  };
}

const inspectFile = Effect.fn("Workbench.inspectFile")(function* (
  target: ReturnType<typeof location>,
) {
  return yield* Effect.tryPromise({
    try: async () => {
      const root = await NodeFSP.realpath(target.cwd);
      const full = NodePath.join(root, target.relativePath);
      const info = await NodeFSP.lstat(full);
      if (!info.isFile() || info.nlink !== 1 || (await NodeFSP.realpath(full)) !== full)
        return null;
      return {
        full,
        size: info.size,
        identity: [info.dev, info.ino, info.size, info.ctimeMs, info.mtimeMs].join("/"),
      };
    },
    catch: (cause) => ({
      _tag: "DocumentUnavailable" as const,
      code: (cause as NodeJS.ErrnoException)?.code,
    }),
  }).pipe(
    Effect.catchIf(
      (e) => e.code === "ENOENT",
      () => Effect.succeed(null),
    ),
  );
});

const existing = (target: ReturnType<typeof location>) =>
  inspectFile(target).pipe(Effect.map(Boolean));

const manageDocument = Effect.fn("Workbench.manageDocument")(function* (
  input: Extract<WorkbenchDocumentCommand, { action: "trash" | "restore" | "purge" }>,
  row: Receipt,
  baseDir: string,
  principal?: VerifiedHumanPrincipal,
) {
  if (
    !isVerifiedHumanOperatePrincipal(principal) ||
    !principal.scopes.includes(AuthFilesystemWriteScope) ||
    row.projectId !== null ||
    row.pendingDigest ||
    !validDocumentName(row.title)
  )
    return { kind: "denied" } as const;
  const sql = yield* SqlClient.SqlClient;
  const id = row.documentId;
  if (
    input.action === "trash"
      ? !!row.trashToken
      : !row.trashToken || input.trashToken !== row.trashToken
  )
    return { kind: "conflict" } as const;
  const file = yield* inspectFile(location(baseDir, row));
  if (!file) return { kind: "missing" } as const;
  if (input.action === "trash") {
    yield* sql`UPDATE exodus_workbench_documents SET trash_token=${NodeCrypto.randomUUID()}, trash_identity=${file.identity} WHERE document_id=${id}`;
  } else if (input.action === "restore") {
    yield* sql`UPDATE exodus_workbench_documents SET trash_token=NULL, trash_identity=NULL WHERE document_id=${id}`;
  } else {
    if (input.confirmed !== true) return { kind: "denied" } as const;
    if (file.identity !== row.trashIdentity) return { kind: "conflict" } as const;
    yield* sql`DELETE FROM exodus_document_reply_edits WHERE document_id=${id}`;
    yield* sql`DELETE FROM exodus_workbench_documents WHERE document_id=${id}`;
    yield* Effect.tryPromise({
      try: () => NodeFSP.unlink(file.full),
      catch: (cause) => ({
        _tag: "DocumentUnavailable" as const,
        code: (cause as NodeJS.ErrnoException)?.code,
      }),
    });
  }
  return { kind: "ok" } as const;
});

const delivery = Effect.fn("Workbench.delivery")(function* (
  ref: SourceRevisionRef,
  principal?: VerifiedHumanPrincipal,
) {
  if (!principal) return { kind: "denied" } as const;
  const source = yield* lookupFormalSource(ref.sourceId);
  if (!source || source.deletedAt || source.publicationStatus !== "committed")
    return { kind: "missing" } as const;
  if ((yield* authorizeHumanSourceRead(principal, source)).decision !== "allow")
    return { kind: "denied" } as const;
  if (source.revision !== ref.revision) return { kind: "conflict" } as const;
  if (!["thread_message", "room_message", "work_artifact"].includes(source.locator.kind))
    return { kind: "invalid" } as const;
  const page = yield* readUnifiedBodyPage(source, {
    offset: 0,
    limit: PROJECT_READ_FILE_MAX_BYTES,
  });
  if (page.kind !== "page")
    return { kind: page.kind === "not_found" ? "missing" : "conflict" } as const;
  if (
    page.hasMore ||
    Buffer.byteLength(page.text) > PROJECT_READ_FILE_MAX_BYTES ||
    page.text.includes("\0")
  )
    return { kind: "invalid" } as const;
  const sql = yield* SqlClient.SqlClient;
  const [link] = yield* sql<{
    id: string;
  }>`SELECT document_id AS id FROM exodus_workbench_origins WHERE source_id=${ref.sourceId} AND revision=${ref.revision} AND digest=${source.digest}`;
  return {
    kind: "delivery",
    source: ref,
    locator: source.locator,
    digest: source.digest,
    contents: page.text,
    documentId: link?.id ?? null,
  } as const;
});

const capture = Effect.fn("Workbench.capture")(function* (
  id: string,
  digest: string,
  contents: string,
  now: string,
  source?: SourceRevisionRef,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_workbench_versions(document_id,digest,contents,captured_at) VALUES(${id},${digest},${contents},${now}) ON CONFLICT DO NOTHING`;
  if (source)
    yield* sql`INSERT INTO exodus_workbench_origins(document_id,source_id,revision,digest) VALUES(${id},${source.sourceId},${source.revision},${digest}) ON CONFLICT DO NOTHING`;
});

const createDocument = Effect.fn("Workbench.create")(function* (
  input: Extract<WorkbenchDocumentCommand, { action: "create" }>,
  principal?: VerifiedHumanPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  const files = yield* WorkspaceFileSystem;
  const { baseDir } = yield* ServerConfig;
  const now = DateTime.formatIso(yield* DateTime.now);
  if (input.source) {
    const original = yield* delivery(input.source, principal);
    if (original.kind !== "delivery") return original;
    if (original.documentId || original.contents !== input.contents)
      return { kind: "conflict" } as const;
  }
  if (!validDocumentName(input.name)) return { kind: "invalid" } as const;
  if (!(yield* active(input.botId))) return { kind: "denied" } as const;
  if (input.projectId && (yield* readGrant(input.botId, input.projectId))?.status !== "active")
    return { kind: "denied" } as const;
  const projectRoot = input.projectId ? yield* rootFor(input.projectId) : null;
  if (input.projectId && !projectRoot) return { kind: "missing" } as const;
  const document = {
    documentId: NodeCrypto.randomUUID(),
    ownerBotId: input.botId,
    title: input.name,
    projectId: input.projectId ?? null,
    updatedAt: now,
    sharedWith: [],
  };
  const pendingDigest = NodeCrypto.createHash("sha256").update(input.contents).digest("hex");
  const target = location(baseDir, { ...document, projectRoot, pendingDigest });
  // Persist intent before touching the file. A retry may adopt only the exact interrupted save.
  yield* sql.withTransaction(
    Effect.gen(function* () {
      if (yield* existing(target)) return;
      yield* sql`INSERT INTO exodus_workbench_documents(document_id,owner_bot_id,title,project_id,project_root,updated_at,pending_digest)
        VALUES (${document.documentId},${input.botId},${input.name},${document.projectId},${projectRoot},${now},${pendingDigest})
        ON CONFLICT DO UPDATE SET pending_digest=excluded.pending_digest,updated_at=excluded.updated_at
        WHERE pending_digest IS NOT NULL AND owner_bot_id=excluded.owner_bot_id AND project_id IS excluded.project_id`;
    }),
  );
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [pending] = yield* sql<{ id: string; digest: string }>`
        SELECT document_id AS id,pending_digest AS digest FROM exodus_workbench_documents
        WHERE owner_bot_id=${input.botId} AND title=${input.name} AND project_id IS ${document.projectId}
          AND project_root IS ${projectRoot} AND pending_digest IS NOT NULL`;
      if (!pending) return { kind: "conflict" } as const;
      if (input.source) {
        const original = yield* delivery(input.source, principal);
        if (original.kind !== "delivery") return original;
        if (original.documentId || original.contents !== input.contents)
          return { kind: "conflict" } as const;
      }
      if (
        !(yield* active(input.botId)) ||
        (input.projectId &&
          ((yield* rootFor(input.projectId)) !== projectRoot ||
            (yield* readGrant(input.botId, input.projectId))?.status !== "active"))
      )
        return { kind: "denied" } as const;
      const present = yield* existing(target);
      if (pending.digest !== pendingDigest || (present && pending.id === document.documentId))
        return { kind: "conflict" } as const;
      const { digest, mtimeNs } = present
        ? yield* files.readFile(target)
        : yield* files.writeFile(
            { ...target, contents: input.contents, expectedAbsent: true },
            projectRoot ? undefined : input.botId,
          );
      if (digest !== pendingDigest || !mtimeNs) return { kind: "conflict" } as const;
      yield* capture(pending.id, digest, input.contents, now, input.source);
      yield* sql`UPDATE exodus_workbench_documents SET pending_digest=NULL,updated_at=${now} WHERE document_id=${pending.id}`;
      return {
        kind: "saved",
        document: { ...document, documentId: pending.id },
        digest,
        mtimeNs,
      } as const;
    }),
  );
});
const saveRevision = Effect.fn("Workbench.saveRevision")(function* (
  input: Extract<WorkbenchDocumentCommand, { expectedDigest: string }>,
  row: Receipt,
  document: WorkbenchDocument,
  target: ReturnType<typeof location>,
  principal?: VerifiedHumanPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  const files = yield* WorkspaceFileSystem;
  const now = DateTime.formatIso(yield* DateTime.now);
  if (input.action !== "edit" && input.mode.kind === "commit" && input.mode.editor !== "clean")
    return { kind: "paused" } as const;
  const before = yield* files.readFile(target);
  if (
    before.truncated ||
    before.contents === undefined ||
    NodeCrypto.createHash("sha256").update(before.contents).digest("hex") !== before.digest ||
    before.digest !== input.expectedDigest ||
    before.mtimeNs !== input.expectedMtimeNs
  )
    return { kind: "conflict" } as const;
  let contents: string;
  let conflicts: readonly number[] | undefined;
  if (input.action === "edit") contents = input.contents;
  else {
    if (row.pendingDigest) return { kind: "conflict" } as const;
    const plan = yield* input.action === "applyReply"
      ? planReplyEdit(input, row.ownerBotId, before.contents, principal)
      : planDocumentRevision(input, before.contents);
    if (plan.kind !== "preview") return plan;
    contents = plan.contents;
    if (
      !contents.isWellFormed() ||
      Buffer.byteLength(contents) > PROJECT_READ_FILE_MAX_BYTES ||
      contents.includes("\0")
    )
      return { kind: "invalid" } as const;
    if (input.mode.kind === "preview") return plan;
    if (contents === before.contents) return { kind: "conflict" } as const;
    conflicts = plan.conflicts;
  }
  const { digest, mtimeNs } = yield* files.writeFile(
    {
      ...target,
      contents,
      expectedDigest: input.expectedDigest,
      expectedMtimeNs: input.expectedMtimeNs,
    },
    row.projectId ? undefined : row.ownerBotId,
  );
  if (!digest || !mtimeNs) return yield* Effect.fail({ _tag: "UnknownRevision" as const });
  yield* capture(row.documentId, before.digest, before.contents, now);
  yield* capture(row.documentId, digest, contents, now);
  if (input.action === "applyReply")
    yield* sql`INSERT INTO exodus_document_reply_edits(run_id,document_id,before_digest,after_digest) VALUES(${input.runId},${row.documentId},${before.digest},${digest})`;
  yield* sql`UPDATE exodus_workbench_documents SET pending_digest=NULL,updated_at=${now} WHERE document_id=${row.documentId}`;
  const { recoveryRequired: _, ...ready } = document;
  if (conflicts)
    return { kind: "revised", beforeDigest: before.digest, digest, mtimeNs, conflicts } as const;
  return { kind: "saved", document: { ...ready, updatedAt: now }, digest, mtimeNs } as const;
});
const readHistory = Effect.fn("Workbench.readHistory")(function* (
  input: Extract<WorkbenchDocumentCommand, { action: "history" | "version" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const id = input.documentId;
  if (input.action === "history") {
    const versions = yield* sql<{
      digest: string;
      capturedAt: string;
    }>`SELECT digest,captured_at AS capturedAt FROM exodus_workbench_versions WHERE document_id=${id} ORDER BY rowid DESC`;
    const origins = yield* sql<
      SourceRevisionRef & { digest: string }
    >`SELECT source_id AS sourceId,revision,digest FROM exodus_workbench_origins WHERE document_id=${id}`;
    const edits = yield* sql<{
      runId: RunId;
      beforeDigest: string;
      afterDigest: string;
    }>`SELECT run_id AS runId,before_digest AS beforeDigest,after_digest AS afterDigest FROM exodus_document_reply_edits WHERE document_id=${id} ORDER BY rowid DESC`;
    return { kind: "history", versions, origins, edits } as const;
  }
  const [version] = yield* sql<{
    contents: string;
  }>`SELECT contents FROM exodus_workbench_versions WHERE document_id=${id} AND digest=${input.digest}`;
  return version
    ? ({ kind: "version", digest: input.digest, contents: version.contents } as const)
    : ({ kind: "missing" } as const);
});
const execute = Effect.fn("Workbench.execute")(function* (
  input: WorkbenchDocumentCommand,
  principal?: VerifiedHumanPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  const files = yield* WorkspaceFileSystem;
  const { baseDir } = yield* ServerConfig;
  const now = DateTime.formatIso(yield* DateTime.now);
  if (input.action === "delivery") return yield* delivery(input.source, principal);
  if (
    "contents" in input &&
    (!input.contents.isWellFormed() ||
      Buffer.byteLength(input.contents) > PROJECT_READ_FILE_MAX_BYTES ||
      input.contents.includes("\0"))
  )
    return { kind: "invalid" } as const;
  if (input.action === "create") return yield* createDocument(input, principal);
  const rows =
    yield* sql<Receipt>`SELECT folder,trash_token AS trashToken,trash_identity AS trashIdentity,document_id AS documentId,owner_bot_id AS ownerBotId,title,project_id AS projectId,project_root AS projectRoot,pending_digest AS pendingDigest,updated_at AS updatedAt
    FROM exodus_workbench_documents ${input.action === "list" ? sql`` : sql`WHERE document_id=${input.documentId}`} ORDER BY updated_at DESC,document_id`;
  if (input.action === "list") {
    const documents: WorkbenchDocument[] = [];
    const inventory = input.includeTrash && !input.botId && isVerifiedHumanPrincipal(principal);
    if (input.includeTrash && !inventory) return { kind: "denied" } as const;
    for (const row of rows) {
      if (row.trashToken && !inventory) continue;
      const document = yield* audience(row, input.botId);
      if (!document) continue;
      const file = yield* inspectFile(location(baseDir, row)).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (file || (inventory && !row.projectId))
        documents.push({ ...document, byteSize: file?.size ?? null });
      if (input.botId && documents.length === 12) break;
    }
    return { kind: "list", documents } as const;
  }
  const row = rows[0];
  if (!row) return { kind: "missing" } as const;
  if (input.action === "trash" || input.action === "restore" || input.action === "purge")
    return yield* manageDocument(input, row, baseDir, principal);
  if (input.action === "revoke") {
    yield* sql`DELETE FROM exodus_workbench_shares WHERE document_id=${input.documentId} AND bot_id=${input.botId}`;
    return { kind: "ok" } as const;
  }
  if (row.trashToken) return { kind: "missing" } as const;
  const viewer = input.action === "read" || input.action === "reveal" ? input.botId : undefined;
  const document = yield* audience(row, viewer);
  if (!document) return { kind: "denied" } as const;
  const target = location(baseDir, row);
  if (!(yield* existing(target))) return { kind: "missing" } as const;
  if (input.action === "history" || input.action === "version" || input.action === "link") {
    if (row.pendingDigest) return { kind: "conflict" } as const;
    const id = row.documentId;
    if (input.action !== "link") return yield* readHistory(input);
    const original = yield* delivery(input.source, principal);
    if (original.kind !== "delivery") return original;
    if (original.documentId && original.documentId !== id) return { kind: "conflict" } as const;
    const current = yield* files.readFile(target);
    if (current.digest !== original.digest || current.truncated)
      return { kind: "conflict" } as const;
    yield* capture(id, original.digest, original.contents, now, input.source);
    return { kind: "ok" } as const;
  }
  if (input.action === "share") {
    if (row.pendingDigest) return { kind: "conflict" } as const;
    if (input.botId === row.ownerBotId || !(yield* active(input.botId)))
      return { kind: "denied" } as const;
    const grant = row.projectId ? yield* readGrant(input.botId, row.projectId) : null;
    if (row.projectId && grant?.status !== "active") return { kind: "denied" } as const;
    yield* sql`INSERT INTO exodus_workbench_shares(document_id,bot_id,project_revision)
      VALUES(${row.documentId},${input.botId},${grant?.revision ?? null})
      ON CONFLICT(document_id,bot_id) DO UPDATE SET project_revision=excluded.project_revision`;
    return { kind: "ok" } as const;
  }
  if (input.action === "reveal") {
    yield* (yield* ExternalLauncher).launchEditor({
      cwd: NodePath.join(target.cwd, target.relativePath),
      editor: "file-manager",
      reveal: true,
      position: {},
    });
    return { kind: "ok" } as const;
  }
  if ("expectedDigest" in input)
    return yield* saveRevision(input, row, document, target, principal);
  const { digest, mtimeNs, contents, truncated, byteSize } = yield* files.readFile(target);
  if (truncated || !digest || !mtimeNs) return { kind: "failed" } as const;
  if (
    byteSize === undefined ||
    NodeCrypto.createHash("sha256").update(contents).digest("hex") !== digest
  )
    return { kind: "conflict" } as const;
  if (input.action === "locate") {
    const { revision, from, to } = input;
    if (
      revision.digest !== digest ||
      revision.mtimeNs !== mtimeNs ||
      revision.byteSize !== byteSize
    )
      return { kind: "conflict" } as const;
    const text = contents.replace(/\r\n?/gu, "\n");
    if (from >= to || to > text.length || to - from > 4096) return { kind: "invalid" } as const;
    const lineAt = (offset: number) => text.slice(0, offset).split("\n").length;
    return {
      kind: "location",
      documentId: row.documentId,
      revision,
      startLine: lineAt(from),
      endLine: lineAt(to - 1),
    } as const;
  }
  return { kind: "read", document, digest, mtimeNs, contents, byteSize } as const;
});

export const workbenchDocuments = Effect.fn("Workbench.documents")(function* (
  input: WorkbenchDocumentCommand,
  principal?: VerifiedHumanPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* (
    input.action === "create"
      ? execute(input, principal)
      : sql.withTransaction(execute(input, principal))
  ).pipe(
    Effect.catch((error) =>
      Effect.succeed<WorkbenchDocumentResult>({
        kind: error._tag === "WorkspaceFileConflictError" ? "conflict" : "failed",
      }),
    ),
  );
});

// Link projections reuse the exact audience and target checks without reading file bodies.
export const workbenchReferences = Effect.fn("Workbench.references")(function* (
  baseDir: string,
  ids: readonly string[],
  viewer?: BotId,
) {
  if (!ids.length) return [];
  const sql = yield* SqlClient.SqlClient;
  const rows =
    yield* sql<Receipt>`SELECT folder,trash_token AS trashToken,trash_identity AS trashIdentity,document_id AS documentId,owner_bot_id AS ownerBotId,title,project_id AS projectId,project_root AS projectRoot,pending_digest AS pendingDigest,updated_at AS updatedAt
    FROM exodus_workbench_documents WHERE pending_digest IS NULL AND trash_token IS NULL AND document_id IN ${sql.in(ids)} ORDER BY updated_at DESC,document_id`;
  const refs = [];
  for (const row of rows) {
    if ((yield* audience(row, viewer)) && (yield* existing(location(baseDir, row))))
      refs.push({ documentId: row.documentId, title: row.title });
  }
  return refs;
});
