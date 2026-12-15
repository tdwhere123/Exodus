// @effect-diagnostics nodeBuiltinImport:off -- verify ordinary files on the current Host.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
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
import { documentDirectory, validDocumentName } from "./fs/documentPath.ts";
import { PROJECT_READ_FILE_MAX_BYTES } from "./fs/io/WorkspaceFileReader.ts";
import { WorkspaceFileSystem } from "./fs/WorkspaceFileSystem.ts";

type Receipt = Omit<WorkbenchDocument, "sharedWith"> & {
  projectRoot: string | null;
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

const existing = Effect.fn("Workbench.existing")(function* (target: ReturnType<typeof location>) {
  return yield* Effect.tryPromise({
    try: async () => {
      const root = await NodeFSP.realpath(target.cwd);
      const full = NodePath.join(root, target.relativePath);
      const info = await NodeFSP.lstat(full);
      return info.isFile() && info.nlink === 1 && (await NodeFSP.realpath(full)) === full;
    },
    catch: (cause) => ({
      _tag: "DocumentUnavailable" as const,
      code: (cause as NodeJS.ErrnoException)?.code,
    }),
  }).pipe(
    Effect.catchIf(
      (e) => e.code === "ENOENT",
      () => Effect.succeed(false),
    ),
  );
});

const execute = Effect.fn("Workbench.execute")(function* (input: WorkbenchDocumentCommand) {
  const sql = yield* SqlClient.SqlClient;
  const files = yield* WorkspaceFileSystem;
  const { baseDir } = yield* ServerConfig;
  const now = DateTime.formatIso(yield* DateTime.now);
  if (
    "contents" in input &&
    (Buffer.byteLength(input.contents) > PROJECT_READ_FILE_MAX_BYTES ||
      input.contents.includes("\0"))
  )
    return { kind: "invalid" } as const;
  if (input.action === "create") {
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
        yield* sql`UPDATE exodus_workbench_documents SET pending_digest=NULL,updated_at=${now} WHERE document_id=${pending.id}`;
        return {
          kind: "saved",
          document: { ...document, documentId: pending.id },
          digest,
          mtimeNs,
        } as const;
      }),
    );
  }
  const rows =
    yield* sql<Receipt>`SELECT document_id AS documentId,owner_bot_id AS ownerBotId,title,project_id AS projectId,project_root AS projectRoot,pending_digest AS pendingDigest,updated_at AS updatedAt
    FROM exodus_workbench_documents ${input.action === "list" ? sql`` : sql`WHERE document_id=${input.documentId}`} ORDER BY updated_at DESC,document_id`;
  if (input.action === "list") {
    const documents: WorkbenchDocument[] = [];
    for (const row of rows) {
      const document = yield* audience(row, input.botId);
      if (document && (yield* existing(location(baseDir, row)))) documents.push(document);
      if (input.botId && documents.length === 12) break;
    }
    return { kind: "list", documents } as const;
  }
  const row = rows[0];
  if (!row) return { kind: "missing" } as const;
  if (input.action === "revoke") {
    yield* sql`DELETE FROM exodus_workbench_shares WHERE document_id=${input.documentId} AND bot_id=${input.botId}`;
    return { kind: "ok" } as const;
  }
  const viewer = input.action === "read" || input.action === "reveal" ? input.botId : undefined;
  const document = yield* audience(row, viewer);
  if (!document) return { kind: "denied" } as const;
  const target = location(baseDir, row);
  if (!(yield* existing(target))) return { kind: "missing" } as const;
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
  if (input.action === "edit") {
    const { digest, mtimeNs } = yield* files.writeFile(
      {
        ...target,
        contents: input.contents,
        expectedDigest: input.expectedDigest,
        expectedMtimeNs: input.expectedMtimeNs,
      },
      row.projectId ? undefined : row.ownerBotId,
    );
    if (!digest || !mtimeNs) return yield* Effect.fail({ _tag: "UnknownRevision" as const });
    yield* sql`UPDATE exodus_workbench_documents SET pending_digest=NULL,updated_at=${now} WHERE document_id=${row.documentId}`;
    const { recoveryRequired: _, ...ready } = document;
    return { kind: "saved", document: { ...ready, updatedAt: now }, digest, mtimeNs } as const;
  }
  const { digest, mtimeNs, contents, truncated } = yield* files.readFile(target);
  if (truncated || !digest || !mtimeNs) return { kind: "failed" } as const;
  return { kind: "read", document, digest, mtimeNs, contents } as const;
});

export const workbenchDocuments = Effect.fn("Workbench.documents")(function* (
  input: WorkbenchDocumentCommand,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* (
    input.action === "create" ? execute(input) : sql.withTransaction(execute(input))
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
    yield* sql<Receipt>`SELECT document_id AS documentId,owner_bot_id AS ownerBotId,title,project_id AS projectId,project_root AS projectRoot,pending_digest AS pendingDigest,updated_at AS updatedAt
    FROM exodus_workbench_documents WHERE pending_digest IS NULL AND document_id IN ${sql.in(ids)} ORDER BY updated_at DESC,document_id`;
  const refs = [];
  for (const row of rows) {
    if ((yield* audience(row, viewer)) && (yield* existing(location(baseDir, row))))
      refs.push({ documentId: row.documentId, title: row.title });
  }
  return refs;
});
