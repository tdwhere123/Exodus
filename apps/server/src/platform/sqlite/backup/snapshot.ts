// @effect-diagnostics nodeBuiltinImport:off -- VACUUM INTO is a SQLite file snapshot.
import * as NodeSqlite from "node:sqlite";

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotError";
  }
}

const quotePath = (filePath: string) => {
  if (filePath.includes("\0") || filePath.includes("'")) {
    throw new SnapshotError("The snapshot path cannot be used in VACUUM INTO.");
  }
  return filePath;
};

export const vacuumInto = (databasePath: string, destination: string) => {
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec(`VACUUM INTO '${quotePath(destination)}'`);
  } catch (cause) {
    throw new SnapshotError(cause instanceof Error ? cause.message : "VACUUM INTO failed.");
  } finally {
    db.close();
  }
};

export const integrityOk = (databasePath: string) => {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string } | undefined;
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

const prefixBoundary = (from: string, value: string) =>
  value === from || value.startsWith(from.endsWith("/") ? from : `${from}/`);

const remapValue = (value: string, from: string, to: string) => {
  if (value === from) return to;
  if (!prefixBoundary(from, value)) return value;
  const rest = value.slice(from.length);
  return `${to}${rest}`;
};

export const applyPathRemaps = (
  databasePath: string,
  remaps: ReadonlyArray<{ readonly from: string; readonly to: string }>,
) => {
  if (remaps.length === 0) return;
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    const remapColumn = (table: string, column: string) => {
      const exists = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table);
      if (exists === undefined) return;
      const rows = db.prepare(`SELECT rowid AS rowid, ${column} AS value FROM ${table}`).all() as Array<{
        rowid: number;
        value: string | null;
      }>;
      const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
      for (const row of rows) {
        if (typeof row.value !== "string") continue;
        let next = row.value;
        for (const remap of remaps) next = remapValue(next, remap.from, remap.to);
        if (next !== row.value) update.run(next, row.rowid);
      }
    };
    db.exec("BEGIN");
    remapColumn("projection_projects", "workspace_root");
    for (const column of ["root", "real_root", "project_root", "project_path"]) {
      remapColumn("task_folders", column);
    }
    remapColumn("exodus_execution_bindings", "cwd");
    db.exec("COMMIT");
  } catch (cause) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may not have started.
    }
    throw new SnapshotError(cause instanceof Error ? cause.message : "Path remap failed.");
  } finally {
    db.close();
  }
};
