import { BackupError } from "@exodus/contracts/host";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { documentDirectory, validDocumentName } from "../../filesystem/documentPath.ts";

// @effect-diagnostics nodeBuiltinImport:off -- VACUUM INTO is a SQLite file snapshot.
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as Schema from "effect/Schema";

export class SnapshotError extends Schema.TaggedError<SnapshotError>()("SnapshotError", {
  message: Schema.String,
}) {}

const quotePath = (filePath: string) => {
  if (filePath.includes("\0") || filePath.includes("'")) {
    throw new SnapshotError({ message: "The snapshot path cannot be used in VACUUM INTO." });
  }
  return filePath;
};

export const vacuumInto = (databasePath: string, destination: string) => {
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec(`VACUUM INTO '${quotePath(destination)}'`);
  } catch (cause) {
    throw new SnapshotError({
      message: cause instanceof Error ? cause.message : "VACUUM INTO failed.",
    });
  } finally {
    db.close();
  }
};

export const integrityOk = (databasePath: string) => {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get() as
      | { integrity_check?: string }
      | undefined;
    return row?.integrity_check === "ok";
  } finally {
    db.close();
  }
};

export const readProjectPaths = (databasePath: string) => {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const table = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projection_projects'")
      .get();
    if (table === undefined) return [];
    return db
      .prepare(
        `SELECT project_id AS projectId, workspace_root AS workspaceRoot
         FROM projection_projects
         WHERE deleted_at IS NULL`,
      )
      .all() as Array<{ projectId: string; workspaceRoot: string }>;
  } finally {
    db.close();
  }
};

function archivedPathDialect(value: string) {
  if (value.includes("\0")) return undefined;
  if (
    /^[a-z]:[\\/]/i.test(value) ||
    /^\\\\(?![?.][\\/])[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/u.test(value)
  ) {
    return NodePath.win32;
  }
  return NodePath.posix.isAbsolute(value) ? NodePath.posix : undefined;
}

export const isAbsoluteArchivedPath = (value: string) => archivedPathDialect(value) !== undefined;

/** Canonicalize the longest existing directory; retain missing path components as names. */
export function canonicalArchiveDirectory(path: string): { path: string; present: boolean } | null {
  let ancestor = NodePath.resolve(path);
  const suffix: string[] = [];
  while (true) {
    try {
      const real = NodeFS.realpathSync.native(ancestor);
      if (!NodeFS.statSync(real).isDirectory()) return null;
      return { path: NodePath.join(real, ...suffix), present: suffix.length === 0 };
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code !== "ENOENT") return null;
      // A dangling symlink is not an ordinary missing component; its alias is unproven.
      if (NodeFS.lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
      const parent = NodePath.dirname(ancestor);
      if (parent === ancestor) return null;
      suffix.unshift(NodePath.basename(ancestor));
      ancestor = parent;
    }
  }
}

export function archivedDirectoryIdentity(path: string): string {
  const dialect = archivedPathDialect(path);
  if (dialect === NodePath.win32) return dialect.normalize(path).toLowerCase();
  return NodePath.posix.normalize(path);
}

const makeRemapper = (
  remaps: ReadonlyArray<{ readonly from: string; readonly to: string }>,
  assertDestination?: (value: string) => void,
) => {
  const entries = remaps
    .map(({ from, to }) => {
      const dialect = archivedPathDialect(from);
      if (!dialect || !NodePath.isAbsolute(to))
        throw new SnapshotError({ message: "Path remaps must be absolute." });
      return { dialect, from: dialect.resolve(from), to: NodePath.resolve(to) };
    })
    .sort((a, b) => b.from.length - a.from.length);

  return (value: string) => {
    const dialect = archivedPathDialect(value);
    for (const entry of entries) {
      if (entry.dialect !== dialect) continue;
      const relative = dialect.relative(entry.from, value);
      if (
        relative === ".." ||
        relative.startsWith(`..${dialect.sep}`) ||
        dialect.isAbsolute(relative)
      )
        continue;
      const parts = relative === "" ? [] : relative.split(dialect.sep);
      if (NodePath.sep === "\\" && parts.some((part) => /[\\/:*?"<>|]|[ .]$/u.test(part))) {
        throw new SnapshotError({
          message: "A remapped subdirectory name is not supported on Windows.",
        });
      }
      const next = NodePath.join(entry.to, ...parts);
      assertDestination?.(next);
      return next;
    }
    return value;
  };
};

type ReferenceKind = "tracked-folder" | "task-anchor" | "repository" | "worktree";

export const applyPathRemaps = (
  databasePath: string,
  remaps: ReadonlyArray<{ readonly from: string; readonly to: string }>,
  assertDestination?: (value: string) => void,
  noteReference?: (kind: ReferenceKind, originalPath: string, targetPath: string) => void,
) => {
  if (remaps.length === 0 && noteReference === undefined) return;
  const remapValue = makeRemapper(remaps, assertDestination);
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    const remapColumn = (
      table: string,
      column: string,
      canonical = false,
      reference?: ReferenceKind | Readonly<Record<string, ReferenceKind>>,
    ) => {
      const exists = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table);
      if (exists === undefined) return;
      const rows = db
        .prepare(`SELECT rowid AS rowid, ${column} AS value FROM ${table}`)
        .all() as Array<{
        rowid: number;
        value: string | null;
      }>;
      const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
      for (const row of rows) {
        if (typeof row.value !== "string") continue;
        const next =
          typeof reference !== "object"
            ? (() => {
                const target = remapValue(row.value);
                if (reference !== undefined) noteReference?.(reference, row.value, target);
                return target;
              })()
            : (() => {
                const items = JSON.parse(row.value) as unknown;
                if (!Array.isArray(items))
                  throw new SnapshotError({ message: "Invalid archived project paths." });
                return JSON.stringify(
                  items.map((item: unknown) => {
                    if (typeof item !== "object" || item === null || Array.isArray(item))
                      throw new SnapshotError({ message: "Invalid archived project paths." });
                    const updated: Record<string, unknown> = { ...item };
                    for (const [field, kind] of Object.entries(reference)) {
                      if (typeof updated[field] !== "string")
                        throw new SnapshotError({ message: "Invalid archived project paths." });
                      const original = updated[field];
                      const target = remapValue(original);
                      noteReference?.(kind, original, target);
                      updated[field] = target;
                    }
                    return updated;
                  }),
                );
              })();
        if (remaps.length === 0 || next === row.value) continue;
        const real = canonicalArchiveDirectory(next)?.path;
        if (real !== undefined && real !== next) assertDestination?.(real);
        const target = canonical && real !== undefined ? real : next;
        update.run(target, row.rowid);
      }
    };
    db.exec("BEGIN");
    remapColumn("projection_projects", "workspace_root");
    remapColumn("projection_projects", "tracked_folders_json", false, { path: "tracked-folder" });
    remapColumn("exodus_workbench_documents", "project_root", true);
    for (const column of ["root", "real_root", "project_root", "project_path"]) {
      remapColumn("task_folders", column);
    }
    remapColumn("task_folders", "anchor", false, "task-anchor");
    remapColumn("task_folders", "repositories_json", false, {
      repositoryPath: "repository",
      worktreePath: "worktree",
    });
    remapColumn("exodus_execution_bindings", "cwd");
    db.exec("COMMIT");
  } catch (cause) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may not have started.
    }
    throw new SnapshotError({
      message: cause instanceof Error ? cause.message : "Path remap failed.",
    });
  } finally {
    db.close();
  }
};

// Only staged copies are portable. Never mutate the running Host or the restore journal.
export function clearClientTrust(databasePath: string) {
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
    for (const table of ["auth_pairing_links", "auth_sessions", "auth_connect_devices"]) {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
        db.exec(`DELETE FROM ${table}`);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

export function readWorkbenchCut(database: string) {
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .all()
        .map(({ name }) => name),
    );
    if (!tables.has("exodus_workbench_documents")) return [];
    const hasRevisionIntent = tables.has("exodus_workbench_revision_intents");
    const haveTrash = db
      .prepare("PRAGMA table_info(exodus_workbench_documents)")
      .all()
      .some(({ name }) => name === "trash_token");
    const rows = db
      .prepare(`
      SELECT d.document_id AS id, d.owner_bot_id AS owner, d.title, d.updated_at AS updated,
        d.pending_digest AS pending${haveTrash ? ", d.trash_token AS trash" : ""}
        ${hasRevisionIntent ? ", r.after_digest AS revision, r.completed_mtime_ns AS mtime" : ""}
      FROM exodus_workbench_documents d
      ${hasRevisionIntent ? "LEFT JOIN exodus_workbench_revision_intents r USING (document_id)" : ""}
      WHERE d.project_id IS NULL ORDER BY d.document_id
    `)
      .all() as Array<{
      id: string;
      owner: BotId;
      title: string;
      updated: string;
      pending: string | null;
      trash?: string | null;
      revision?: string | null;
      mtime?: string | null;
    }>;
    return rows.map((row) => {
      if (row.pending !== null)
        throw new BackupError({
          code: "ARCHIVE_INVALID",
          detail:
            "A managed document has an unfinished write. Recover it before creating or restoring a full backup.",
        });
      if (!validDocumentName(row.title))
        throw new BackupError({
          code: "ARCHIVE_INVALID",
          detail: "A managed document has an invalid archive name.",
        });
      return { ...row, path: "files/" + documentDirectory(row.owner) + "/" + row.title };
    });
  } finally {
    db.close();
  }
}

export function assertWorkbenchMembers(
  cut: ReturnType<typeof readWorkbenchCut>,
  members: ReadonlySet<string>,
) {
  if (cut.some(({ path }) => !members.has(path)))
    throw new BackupError({
      code: "ARCHIVE_INVALID",
      detail:
        "The backup is missing a managed document. Its saved history may still be in the database. No files were restored.",
    });
}

export function readArchivedWorkbenchVersions(
  database: string,
  selection: { readonly documentId: string; readonly digest: string },
) {
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  try {
    if (
      !db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='exodus_workbench_versions'",
        )
        .get()
    )
      return { versions: [], contents: null };
    const join = `FROM exodus_workbench_versions v
      JOIN exodus_workbench_documents d USING (document_id)
      WHERE d.project_id IS NULL AND (? = '' OR d.document_id = ?)`;
    if (selection.digest === "") {
      const versions = db
        .prepare(
          "SELECT d.document_id AS documentId, d.title, v.digest, v.captured_at AS capturedAt " +
            join +
            " ORDER BY d.document_id, v.rowid DESC",
        )
        .all(selection.documentId, selection.documentId);
      return { versions, contents: null };
    }
    if (!selection.documentId || !/^[a-f0-9]{64}$/.test(selection.digest))
      throw new BackupError({
        code: "ARCHIVE_INVALID",
        detail: "Select an exact managed document ID and SHA-256.",
      });
    const row = db
      .prepare("SELECT v.contents " + join + " AND v.digest = ?")
      .get(selection.documentId, selection.documentId, selection.digest);
    const contents = row?.contents;
    if (
      typeof contents !== "string" ||
      NodeCrypto.createHash("sha256").update(contents).digest("hex") !== selection.digest
    )
      throw new BackupError({
        code: "ARCHIVE_INVALID",
        detail: "The selected captured document revision is unavailable.",
      });
    return { versions: [], contents };
  } finally {
    db.close();
  }
}
