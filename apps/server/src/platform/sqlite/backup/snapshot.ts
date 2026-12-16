// @effect-diagnostics nodeBuiltinImport:off -- VACUUM INTO is a SQLite file snapshot.
import * as NodeFS from "node:fs";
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

export const applyPathRemaps = (
  databasePath: string,
  remaps: ReadonlyArray<{ readonly from: string; readonly to: string }>,
  assertDestination?: (value: string) => void,
) => {
  if (remaps.length === 0) return;
  const remapValue = makeRemapper(remaps, assertDestination);
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    const remapColumn = (table: string, column: string, canonical = false) => {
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
        const next = remapValue(row.value);
        if (next === row.value) continue;
        const target =
          canonical && NodeFS.existsSync(next) ? NodeFS.realpathSync.native(next) : next;
        if (target !== next) assertDestination?.(target);
        update.run(target, row.rowid);
      }
    };
    db.exec("BEGIN");
    remapColumn("projection_projects", "workspace_root");
    remapColumn("exodus_workbench_documents", "project_root", true);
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
