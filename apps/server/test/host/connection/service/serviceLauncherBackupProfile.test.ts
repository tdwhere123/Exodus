// @effect-diagnostics nodeBuiltinImport:off -- Exercises the standalone Node service launcher.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";
import {
  databaseRestorePending,
  restoreDatabaseBackup,
} from "../../../../src/host/connection/service/serviceLauncherBackup.ts";
import {
  RELEASE_APPLICATION_ID,
  releaseMigrationManifest,
} from "../../../../src/platform/sqlite/releaseDatabaseFormat.ts";

const stampCurrentRelease = (path: string) => {
  using db = new NodeSqlite.DatabaseSync(path);
  db.exec(`PRAGMA application_id=${RELEASE_APPLICATION_ID}`);
  db.prepare("UPDATE effect_sql_migrations SET name = ? WHERE migration_id = 1").run(
    releaseMigrationManifest[0][1],
  );
};

const seed = new URL(
  "../../../../../../scripts/fixtures/desktop-launch/statev2.sqlite",
  import.meta.url,
);

async function digest(path: string) {
  return Promise.all(
    ["", "-shm", "-wal", "-journal"].map(async (suffix) => {
      try {
        return [
          (await NodeFSP.stat(path + suffix)).ino,
          NodeCrypto.createHash("sha256")
            .update(await NodeFSP.readFile(path + suffix))
            .digest("hex"),
        ];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    }),
  );
}
async function withPaths(run: (root: string, backup: string, target: string) => Promise<void>) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-restore-probe-"));
  try {
    const backup = NodePath.join(root, "runtime", "db-backup", "trial", "database");
    await NodeFSP.mkdir(NodePath.dirname(backup), { recursive: true });
    await run(root, backup, NodePath.join(root, "actual.sqlite"));
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
}
const pending = (dbPath: string) => ({
  id: "trial",
  dbPath,
  status: "pending" as const,
  fromVersion: "0.1.0",
  targetVersion: "0.1.1",
});

describe("release profile database recovery", () => {
  for (const side of ["source", "target"] as const) {
    it.each(["old", "no-ledger", "WAL-missing-ledger", "orphan"] as const)(
      `rejects %s ${side} before changing either database or the pending marker`,
      (kind) =>
        withPaths(async (root, backup, target) => {
          const [invalid, valid] = side === "source" ? [backup, target] : [target, backup];
          await NodeFSP.copyFile(seed, valid);
          stampCurrentRelease(valid);
          let writer: NodeSqlite.DatabaseSync | undefined;
          try {
            if (kind === "orphan") await NodeFSP.writeFile(invalid + "-wal", "");
            else {
              writer = new NodeSqlite.DatabaseSync(invalid);
              if (kind !== "old") writer.exec(`PRAGMA application_id=${RELEASE_APPLICATION_ID}`);
              writer.exec("CREATE TABLE notes(text TEXT)");
              if (kind === "WAL-missing-ledger")
                writer.exec(
                  "PRAGMA journal_mode=WAL; PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO notes VALUES('draft')",
                );
              else {
                writer.close();
                writer = undefined;
              }
            }
            const before = [await digest(backup), await digest(target)];
            await expect(restoreDatabaseBackup(root, pending(target))).rejects.toThrow(
              side === "source" ? "snapshot" : "destination",
            );
            expect([await digest(backup), await digest(target)]).toEqual(before);
            expect(await databaseRestorePending(root, pending(target))).toBe(false);
          } finally {
            writer?.close();
          }
        }),
    );
  }
  it("a previous restore marker is not permission to replace a different profile", () =>
    withPaths(async (root, backup, target) => {
      await NodeFSP.copyFile(seed, backup);
      stampCurrentRelease(backup);
      await NodeFSP.writeFile(target, "unrelated local database");
      await NodeFSP.writeFile(NodePath.join(NodePath.dirname(backup), ".restore-pending"), "");
      const before = await digest(target);
      await expect(restoreDatabaseBackup(root, pending(target))).rejects.toThrow("destination");
      expect(await digest(target)).toEqual(before);
      expect(await databaseRestorePending(root, pending(target))).toBe(true);
    }));
  it.each([false, true])(
    "restores ledger and contents committed only in WAL, resuming=%s",
    (resume) =>
      withPaths(async (root, backup, target) => {
        if (resume) {
          await NodeFSP.copyFile(seed, target);
          stampCurrentRelease(target);
          await NodeFSP.writeFile(NodePath.join(NodePath.dirname(backup), ".restore-pending"), "");
        }
        const original = NodePath.join(root, "before.sqlite");
        await NodeFSP.copyFile(seed, original);
        stampCurrentRelease(original);
        {
          using db = new NodeSqlite.DatabaseSync(original);
          db.exec(
            "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE launcher_probe (value TEXT); DELETE FROM effect_sql_migrations; PRAGMA wal_checkpoint(TRUNCATE)",
          );
          db.exec(
            `BEGIN; INSERT INTO effect_sql_migrations (migration_id,name) VALUES(1,'${releaseMigrationManifest[0][1]}'); INSERT INTO launcher_probe VALUES('committed'); COMMIT`,
          );
          await NodeFSP.copyFile(original, backup);
          await NodeFSP.copyFile(original + "-wal", backup + "-wal");
        }
        {
          const uri = NodeURL.pathToFileURL(backup);
          uri.search = "?mode=ro&immutable=1";
          using mainOnly = new NodeSqlite.DatabaseSync(uri.href, { readOnly: true });
          expect(mainOnly.prepare("SELECT count(*) AS n FROM effect_sql_migrations").get()?.n).toBe(
            0,
          );
        }
        const before = await digest(backup);
        await restoreDatabaseBackup(root, pending(target));
        expect(await digest(backup)).toEqual(before);
        using restored = new NodeSqlite.DatabaseSync(target);
        expect(restored.prepare("SELECT value FROM launcher_probe").get()?.value).toBe("committed");
        expect(restored.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      }),
  );
});
