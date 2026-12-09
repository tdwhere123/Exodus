// @effect-diagnostics nodeBuiltinImport:off -- Tests the standalone Node launcher against local SQLite.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as HostProcess from "@exodus/shared/HostProcess";
import { describe, expect, it } from "vite-plus/test";
import {
  backupDatabaseOnce,
  databaseBackupBlocker,
  restoreDatabaseBackup,
} from "../../../../src/host/connection/service/serviceLauncherBackup.ts";

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "service update with a symlinked database",
  () => {
    async function withDatabasePaths(
      run: (paths: { root: string; dbPath: string; target: string }) => Promise<void>,
    ) {
      const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-service-db-link-"));
      const dbPath = NodePath.join(root, "state.sqlite");
      const target = NodePath.join(root, "store", "live.sqlite");
      try {
        await NodeFSP.mkdir(NodePath.join(root, "store"));
        await NodeFSP.symlink(NodePath.join("store", "live.sqlite"), dbPath);
        await run({ root, dbPath, target });
      } finally {
        await NodeFSP.rm(root, { recursive: true, force: true });
      }
    }

    it("restores a committed row that only existed in the target WAL on offline backup", async () =>
      withDatabasePaths(async ({ root, dbPath, target }) => {
        const pending = {
          id: "trial",
          fromVersion: "1.0.0",
          targetVersion: "1.0.1",
          dbPath,
          status: "pending" as const,
        };
        await NodeFSP.copyFile(
          new URL(
            "../../../../../../scripts/fixtures/desktop-launch/statev2.sqlite",
            import.meta.url,
          ),
          target,
        );
        const writer = new NodeSqlite.DatabaseSync(target);
        try {
          writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE events (content TEXT)");
          writer.exec("PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO events VALUES ('committed')");
          expect(writer.prepare("SELECT content FROM events").all()).toEqual([
            { content: "committed" },
          ]);
          await backupDatabaseOnce(root, pending, new AbortController().signal);
          writer.exec("DELETE FROM events");
        } finally {
          writer.close();
        }
        await restoreDatabaseBackup(root, pending);
        expect(await NodeFSP.readlink(dbPath)).toBe(NodePath.join("store", "live.sqlite"));
        const restored = new NodeSqlite.DatabaseSync(dbPath);
        try {
          expect(restored.prepare("PRAGMA integrity_check").get()).toEqual({
            integrity_check: "ok",
          });
          expect(restored.prepare("SELECT content FROM events").all()).toEqual([
            { content: "committed" },
          ]);
        } finally {
          restored.close();
        }
      }));

    it("includes the target's WAL when checking free space and passes its path to the clone probe", async () =>
      withDatabasePaths(async ({ root, dbPath, target }) => {
        const wal = `${target}-wal`;
        await NodeFSP.writeFile(target, "database");
        await NodeFSP.writeFile(wal, "");
        await NodeFSP.truncate(wal, 128 * 1024 ** 2);
        const checked: string[] = [];
        const result = await databaseBackupBlocker(root, dbPath, {
          readFreeBytes: async () => 300 * 1024 ** 2,
          canClone: async (source) => {
            checked.push(source);
            return false;
          },
        });
        expect(result ?? "").toContain("Not enough free disk space");
        expect(checked).toEqual([await NodeFSP.realpath(target)]);
      }));
  },
);
