// @effect-diagnostics nodeBuiltinImport:off -- verify ordinary files on the current Host.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import type { BotId, RunId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { authorizeHumanSourceRead } from "../../access/disclosure/SourceAuthorization.ts";
import { AuthFilesystemWriteScope } from "@exodus/contracts/access";
import {
  isVerifiedHumanOperatePrincipal,
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { confirmedMissing, manageDocument } from "./documentTrash.ts";
import { exportWorkbenchDocument } from "./exportWorkbenchDocument.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import { mainReplySourceId } from "../../source/reader/mainMessageSources.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { readUnifiedBodyPage } from "../../source/reader/UnifiedSourceReader.ts";
import type {
  WorkbenchDocument,
  WorkbenchDocumentCommand,
  WorkbenchDocumentResult,
} from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { hasActiveProjectGrantInTx, readGrant } from "../../access/project-grants/ProjectGrants.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { ExternalLauncher } from "../../platform/process/externalLauncher.ts";
import { validDocumentName } from "../../platform/filesystem/documentPath.ts";
import { PROJECT_READ_FILE_MAX_BYTES } from "../../workspace/files/fs/io/WorkspaceFileReader.ts";
import { WorkspaceFileSystem } from "../../workspace/files/fs/WorkspaceFileSystem.ts";
import { recoverRecordedRevision, saveRevision } from "./saveWorkbenchRevision.ts";
import {
  active,
  audience,
  capture,
  documentRows,
  existing,
  inspectFile,
  location,
  rootFor,
  validWorkbenchContents,
  type Receipt,
} from "./workbenchDocumentCatalog.ts";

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
  let reply: { documentId: string; runId: RunId } | undefined;
  if (
    source.locator.kind === "thread_message" &&
    source.author.kind === "bot" &&
    mainReplySourceId(source.locator.messageId) === ref.sourceId
  ) {
    const [message] = yield* sql<{ runId: RunId }>`SELECT run_id AS runId FROM exodus_messages
      WHERE thread_id=${source.locator.threadId} AND message_id=${source.locator.messageId}
      AND role='assistant' AND streaming=0 AND run_id IS NOT NULL`;
    if (message) {
      const pin = (yield* readExecutionSnapshot({ runId: message.runId }))?.editorDisclosure;
      if (
        pin &&
        "documentId" in pin.target &&
        pin.target.replaceSelection &&
        pin.botId === source.author.botId &&
        pin.target.ownerBotId === pin.botId
      )
        reply = { documentId: pin.target.documentId, runId: message.runId };
    }
  }
  const ownerBotId =
    source.owner.kind === "bot_private"
      ? source.owner.botId
      : source.author.kind === "bot"
        ? source.author.botId
        : undefined;
  return {
    kind: "delivery",
    ...(ownerBotId ? { ownerBotId } : {}),
    ...(reply ? { reply } : {}),
    source: ref,
    locator: source.locator,
    digest: source.digest,
    contents: page.text,
    documentId: link?.id ?? null,
  } as const;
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
  if (input.projectId && !(yield* hasActiveProjectGrantInTx(input.botId, input.projectId, "work")))
    return { kind: "denied" } as const;
  const projectRoot = input.projectId ? yield* rootFor(input.projectId) : null;
  if (input.projectId && !projectRoot) return { kind: "missing" } as const;
  if (!input.projectId) {
    const released = yield* manageDocument(
      { action: "releaseName", botId: input.botId, name: input.name },
      baseDir,
      principal,
    );
    if (released.kind !== "ok") return released;
  }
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
      if (
        !projectRoot &&
        (yield* sql`SELECT 1 FROM exodus_workbench_documents WHERE owner_bot_id=${input.botId}
        AND move_to=${input.name}`).length
      )
        return;
      yield* sql`INSERT INTO exodus_workbench_documents(document_id,owner_bot_id,title,project_id,project_root,updated_at,pending_digest)
        VALUES (${document.documentId},${input.botId},${input.name},${document.projectId},${projectRoot},${now},${pendingDigest})
        ON CONFLICT DO UPDATE SET pending_digest=excluded.pending_digest,updated_at=excluded.updated_at
        WHERE pending_digest IS NOT NULL AND move_kind IS NULL AND owner_bot_id=excluded.owner_bot_id AND project_id IS excluded.project_id
          AND NOT EXISTS (SELECT 1 FROM exodus_workbench_revision_intents i
            WHERE i.document_id=exodus_workbench_documents.document_id)`;
    }),
  );
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [pending] = yield* sql<{ id: string; digest: string }>`
        SELECT document_id AS id,pending_digest AS digest FROM exodus_workbench_documents
        WHERE owner_bot_id=${input.botId} AND title=${input.name} AND project_id IS ${document.projectId}
          AND project_root IS ${projectRoot} AND pending_digest IS NOT NULL AND move_kind IS NULL
          AND NOT EXISTS (SELECT 1 FROM exodus_workbench_revision_intents i
            WHERE i.document_id=exodus_workbench_documents.document_id)`;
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
            !(yield* hasActiveProjectGrantInTx(input.botId, input.projectId, "work"))))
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
const listDocuments = Effect.fn("Workbench.list")(function* (
  input: Extract<WorkbenchDocumentCommand, { action: "list" }>,
  baseDir: string,
  principal?: VerifiedHumanPrincipal,
) {
  const rows = yield* documentRows(undefined);
  const documents: WorkbenchDocument[] = [];
  const inventory = input.includeTrash && !input.botId && isVerifiedHumanPrincipal(principal);
  if (input.includeTrash && !inventory) return { kind: "denied" } as const;
  for (const row of rows) {
    if (row.trashToken && !inventory) continue;
    const document = yield* audience(row, input.botId);
    if (!document) continue;
    const file = yield* inspectFile(location(baseDir, row)).pipe(Effect.orElseSucceed(() => null));
    if (file || (inventory && !row.projectId)) {
      const ready =
        file && !input.botId
          ? yield* recoverRecordedRevision(row, document, location(baseDir, row))
          : document;
      const missing = !file && !row.pendingDigest && (yield* confirmedMissing(baseDir, row));
      documents.push({
        ...ready,
        byteSize: file?.size ?? null,
        ...(missing ? { missingFile: true } : {}),
      });
    }
    if (input.botId && documents.length === 12) break;
  }
  return { kind: "list", documents } as const;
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
  if ("contents" in input && !validWorkbenchContents(input.contents))
    return { kind: "invalid" } as const;
  if (input.action === "create") return yield* createDocument(input, principal);
  if (
    input.action === "trash" ||
    input.action === "restore" ||
    input.action === "purge" ||
    input.action === "forgetMissing" ||
    input.action === "resumeMove"
  )
    return yield* manageDocument(input, baseDir, principal);
  if (input.action === "list") return yield* listDocuments(input, baseDir, principal);
  const [row] = yield* documentRows(input.documentId);
  if (!row) return { kind: "missing" } as const;
  if (row.pendingMove) return { kind: "conflict" } as const;
  if (input.action === "revoke") {
    yield* sql`DELETE FROM exodus_workbench_shares WHERE document_id=${input.documentId} AND bot_id=${input.botId}`;
    return { kind: "ok" } as const;
  }
  if (row.trashToken) return { kind: "missing" } as const;
  const viewer = input.action === "read" || input.action === "reveal" ? input.botId : undefined;
  const document = yield* audience(row, viewer);
  if (!document) return { kind: "denied" } as const;
  const history = input.action === "history" || input.action === "version";
  const target = location(baseDir, row);
  // The authorized owner can read captured managed versions without the ordinary file.
  const captured = history && !row.projectId && isVerifiedHumanPrincipal(principal);
  if (!captured && !(yield* existing(target))) return { kind: "missing" } as const;
  if (history) return yield* readHistory(input);
  if (input.action === "link") {
    if (row.pendingDigest) return { kind: "conflict" } as const;
    const original = yield* delivery(input.source, principal);
    if (original.kind !== "delivery") return original;
    if (original.documentId && original.documentId !== row.documentId)
      return { kind: "conflict" } as const;
    const current = yield* files.readFile(target);
    if (current.digest !== original.digest || current.truncated)
      return { kind: "conflict" } as const;
    yield* capture(row.documentId, original.digest, original.contents, now, input.source);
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
  const ready =
    input.action === "read" && !input.botId
      ? yield* recoverRecordedRevision(row, document, target, { contents, digest, mtimeNs })
      : document;
  return { kind: "read", document: ready, digest, mtimeNs, contents, byteSize } as const;
});

export const workbenchDocuments = Effect.fn("Workbench.documents")(function* (
  input: WorkbenchDocumentCommand,
  principal?: VerifiedHumanPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  const operation = Effect.gen(function* () {
    if (input.action === "exportDocument") {
      if (
        !isVerifiedHumanOperatePrincipal(principal) ||
        !principal.scopes.includes(AuthFilesystemWriteScope)
      )
        return { kind: "denied" } as const;
      const read = yield* sql.withTransaction(
        execute({ action: "read", documentId: input.documentId }, principal),
      );
      return yield* exportWorkbenchDocument(input, read);
    }
    if ("expectedDigest" in input) return yield* saveRevision(input, principal);
    if (
      input.action === "create" ||
      input.action === "trash" ||
      input.action === "restore" ||
      input.action === "purge" ||
      input.action === "forgetMissing" ||
      input.action === "resumeMove"
    )
      return yield* execute(input, principal);
    return yield* sql.withTransaction(execute(input, principal));
  });
  return yield* operation.pipe(
    Effect.catch((error) =>
      Effect.succeed<WorkbenchDocumentResult>({
        kind: error._tag === "WorkspaceFileConflictError" ? "conflict" : "failed",
      }),
    ),
  );
});

const encodeDocumentIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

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
    FROM exodus_workbench_documents WHERE pending_digest IS NULL AND trash_token IS NULL AND move_kind IS NULL AND document_id IN (SELECT value FROM json_each(${yield* encodeDocumentIds(ids)})) ORDER BY updated_at DESC,document_id`;
  const refs = [];
  for (const row of rows) {
    if ((yield* audience(row, viewer)) && (yield* existing(location(baseDir, row))))
      refs.push({ documentId: row.documentId, title: row.title });
  }
  return refs;
});
