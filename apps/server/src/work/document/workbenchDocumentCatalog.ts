// @effect-diagnostics nodeBuiltinImport:off -- inspect ordinary files on the current Host.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type { WorkbenchDocument } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  hasActiveProjectGrantInTx,
  projectGrantAllows,
} from "../../access/project-grants/ProjectGrants.ts";
import { documentDirectory } from "../../platform/filesystem/documentPath.ts";
import { PROJECT_READ_FILE_MAX_BYTES } from "../../workspace/files/fs/io/WorkspaceFileReader.ts";

export const validWorkbenchContents = (contents: string) =>
  contents.isWellFormed() &&
  !contents.includes("\0") &&
  Buffer.byteLength(contents) <= PROJECT_READ_FILE_MAX_BYTES;

export type Receipt = Omit<WorkbenchDocument, "sharedWith"> & {
  projectRoot: string | null;
  trashIdentity?: string | null;
  trashTitle?: string | null;
  moveTo?: string | null;
  moveIdentity?: string | null;
  pendingDigest: string | null;
};
export const active = Effect.fn("Workbench.active")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  return (
    (yield* sql`SELECT 1 FROM exodus_bots WHERE bot_id=${botId} AND lifecycle='active' AND deletion_barrier_at IS NULL`)
      .length === 1
  );
});

export const rootFor = Effect.fn("Workbench.root")(function* (id: ProjectId) {
  const sql = yield* SqlClient.SqlClient;
  const [project] = yield* sql<{
    root: string;
  }>`SELECT workspace_root AS root FROM exodus_projects WHERE project_id=${id} AND deleted_at IS NULL`;
  if (!project) return null;
  return yield* Effect.promise(() => NodeFSP.realpath(project.root).catch(() => null));
});

export const audience = Effect.fn("Workbench.audience")(function* (row: Receipt, viewer?: BotId) {
  if (viewer && row.pendingDigest) return null;
  const sql = yield* SqlClient.SqlClient;
  if (row.projectId && (yield* rootFor(row.projectId)) !== row.projectRoot) return null;
  if (viewer && !(yield* active(viewer))) return null;
  if (viewer && row.projectId && !(yield* hasActiveProjectGrantInTx(viewer, row.projectId)))
    return null;
  const shares = yield* sql<{ botId: BotId }>`
    SELECT s.bot_id AS botId FROM exodus_workbench_shares s
    JOIN exodus_bots b ON s.bot_id=b.bot_id AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL
    WHERE s.document_id=${row.documentId}
    AND (s.project_revision IS NULL OR ${projectGrantAllows(sql, sql`s.bot_id`, sql`${row.projectId}`, "read", sql`s.project_revision`)})
    ORDER BY s.bot_id`;
  if (viewer && row.ownerBotId !== viewer && !shares.some((s) => s.botId === viewer)) return null;
  const { documentId, ownerBotId, title, projectId, updatedAt } = row;
  return {
    documentId,
    ownerBotId,
    title: row.trashTitle ?? title,
    projectId,
    updatedAt,
    ...(row.folder ? { folder: row.folder } : {}),
    ...(row.trashToken ? { trashToken: row.trashToken } : {}),
    ...(row.pendingMove ? { pendingMove: row.pendingMove } : {}),
    ...(row.pendingDigest ? { recoveryRequired: true as const } : {}),
    sharedWith: viewer ? [] : shares.map((s) => s.botId),
  };
});

export function location(baseDir: string, row: Receipt) {
  return {
    cwd: row.projectRoot ?? baseDir,
    relativePath: row.projectId ? row.title : documentDirectory(row.ownerBotId) + "/" + row.title,
  };
}

export const inspectFile = Effect.fn("Workbench.inspectFile")(function* (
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

export const existing = (target: ReturnType<typeof location>) =>
  inspectFile(target).pipe(Effect.map(Boolean));

export const capture = Effect.fn("Workbench.capture")(function* (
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

export const documentRows = Effect.fn("Workbench.documentRows")(function* (id?: string) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<Receipt>`SELECT folder,trash_token AS trashToken,trash_identity AS trashIdentity,
    trash_title AS trashTitle, move_to AS moveTo, move_identity AS moveIdentity, move_kind AS pendingMove,
    document_id AS documentId,owner_bot_id AS ownerBotId,title,project_id AS projectId,
    project_root AS projectRoot,pending_digest AS pendingDigest,updated_at AS updatedAt
    FROM exodus_workbench_documents ${id ? sql`WHERE document_id=${id}` : sql``}
    ORDER BY updated_at DESC,document_id`;
});
