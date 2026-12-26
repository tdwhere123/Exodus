// @effect-diagnostics nodeBuiltinImport:off -- crash a spawned installer against real isolated files and SQLite.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import {
  createInstallJournalRoot,
  hasPendingRestore,
  InstallJournal,
  installTree,
  recoverInterruptedRestore,
} from "../../../src/platform/sqlite/backup/restoreInstall.ts";

const nativePlatform = HostProcess.Platform.defaultValue();

it.each(["preparation", "commit-sync"] as const)(
  "recovers safely after %s failure and process termination",
  async (phase) => {
    const { root, base, stage } = fixture();
    try {
      const module = NodeURL.fileURLToPath(
        new URL("../../../src/platform/sqlite/backup/restoreInstall.ts", import.meta.url),
      );
      const code = `
      import fs from 'node:fs/promises'; import sync from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const rename = fs.rename;
      fs.rename = async (from, to) => {
        if (${JSON.stringify(phase)} === 'preparation' && String(from).includes('/.exodus-restore-recovery-')) process.kill(process.pid, 'SIGKILL');
        return rename(from, to);
      };
      let committed = false;
      const renameSync = sync.renameSync; const fsync = sync.fsyncSync;
      sync.renameSync = (from, to) => {
        renameSync(from, to);
        if (String(to).endsWith('/journal.json') && JSON.parse(sync.readFileSync(to, 'utf8')).state === 'committed') committed = true;
      };
      sync.fsyncSync = (fd) => { if (committed) throw new Error('injected commit directory sync failure'); return fsync(fd); };
      syncBuiltinESMExports();
      const {createInstallJournalRoot, InstallJournal, installTree} = await import(${JSON.stringify(module)});
      const journal = new InstallJournal(await createInstallJournalRoot(${JSON.stringify(base)}, ${JSON.stringify(nativePlatform)}), ${JSON.stringify(nativePlatform)});
      await installTree(${JSON.stringify(stage)}, ${JSON.stringify(base)}, () => {}, journal, undefined);
      try { journal.commit(); } catch {
        if (!journal.hasCommitted) throw new Error('lost published commit');
        try { await journal.rollback(); throw new Error('rollback was allowed'); }
        catch (cause) { if (!String(cause).includes('cannot be rolled back')) throw cause; }
        process.kill(process.pid, 'SIGKILL');
      }
    `;
      const child = NodeChildProcess.spawnSync(
        process.execPath,
        ["--input-type=module", "-e", code],
        { encoding: "utf8", timeout: 30_000 },
      );
      expect(child.stderr).not.toContain("Error:");
      expect(child.signal).toBe("SIGKILL");
      await recoverInterruptedRestore(base, nativePlatform);
      const db = new NodeSqlite.DatabaseSync(NodePath.join(base, "userdata", "statev2.sqlite"), {
        readOnly: true,
      });
      try {
        expect(db.prepare("SELECT value FROM marker").get()?.value).toBe(
          phase === "preparation" ? "old" : "new",
        );
      } finally {
        db.close();
      }
      expect(NodeFS.readFileSync(NodePath.join(base, "documents", "a.txt"), "utf8")).toBe(
        (phase === "preparation" ? "old" : "new") + " a.txt",
      );
      expect(await hasPendingRestore(base)).toBe(false);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);

function fixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "restore-crash-"));
  const base = NodePath.join(root, "home");
  const stage = NodePath.join(root, "stage");
  for (const [path, value] of [
    [NodePath.join(base, "userdata", "statev2.sqlite"), "old"],
    [NodePath.join(stage, "database", "statev2.sqlite"), "new"],
  ]) {
    NodeFS.mkdirSync(NodePath.dirname(path!), { recursive: true });
    const db = new NodeSqlite.DatabaseSync(path!);
    db.exec("CREATE TABLE marker (value TEXT)");
    db.prepare("INSERT INTO marker VALUES (?)").run(value!);
    db.close();
  }
  for (const name of ["a.txt", "b.txt"]) {
    const target = NodePath.join(base, "documents", name);
    const source = NodePath.join(stage, "files", "documents", name);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.mkdirSync(NodePath.dirname(source), { recursive: true });
    NodeFS.writeFileSync(target, "old " + name);
    NodeFS.writeFileSync(source, "new " + name);
  }
  return { root, base, stage };
}

it.each(["userdata/statev2.sqlite", "documents/a.txt"])(
  "recovers the complete old set after installer process dies replacing %s",
  async (checkpoint) => {
    const { root, base, stage } = fixture();
    try {
      const module = NodeURL.fileURLToPath(
        new URL("../../../src/platform/sqlite/backup/restoreInstall.ts", import.meta.url),
      );
      const code = `
        import fs from 'node:fs/promises';
        import { syncBuiltinESMExports } from 'node:module';
        const rename = fs.rename;
        fs.rename = async (from, to) => {
          await rename(from, to);
          if (to === ${JSON.stringify(NodePath.join(base, checkpoint))}) process.kill(process.pid, 'SIGKILL');
        };
        syncBuiltinESMExports();
        const {createInstallJournalRoot, InstallJournal, installTree} = await import(${JSON.stringify(module)});
        const journal = new InstallJournal(await createInstallJournalRoot(${JSON.stringify(base)}, ${JSON.stringify(nativePlatform)}), ${JSON.stringify(nativePlatform)});
        await installTree(${JSON.stringify(stage)}, ${JSON.stringify(base)}, () => {}, journal, undefined);
      `;
      const child = NodeChildProcess.spawnSync(
        process.execPath,
        ["--input-type=module", "-e", code],
        {
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      expect(child.stderr, child.stderr).not.toContain("Error:");
      expect(child.signal).toBe("SIGKILL");
      expect(await hasPendingRestore(base)).toBe(true);
      await recoverInterruptedRestore(base, nativePlatform);
      expect(await hasPendingRestore(base)).toBe(false);
      const db = new NodeSqlite.DatabaseSync(NodePath.join(base, "userdata", "statev2.sqlite"), {
        readOnly: true,
      });
      try {
        expect(db.prepare("SELECT value FROM marker").get()?.value).toBe("old");
      } finally {
        db.close();
      }
      for (const name of ["a.txt", "b.txt"])
        expect(NodeFS.readFileSync(NodePath.join(base, "documents", name), "utf8")).toBe(
          "old " + name,
        );
      await recoverInterruptedRestore(base, nativePlatform);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);

it("replays a rollback over an already read-only file without modifying other links", async () => {
  const { root, base, stage } = fixture();
  try {
    const file = NodePath.join(base, "documents", "a.txt");
    const link = NodePath.join(root, "retained.txt");
    await NodeFSP.chmod(file, 0o444);
    const journal = new InstallJournal(
      await createInstallJournalRoot(base, nativePlatform),
      nativePlatform,
    );
    await installTree(stage, base, () => {}, journal, undefined);
    await NodeFSP.chmod(file, 0o444);
    await NodeFSP.link(file, link);
    await recoverInterruptedRestore(base, nativePlatform);
    expect(await NodeFSP.readFile(file, "utf8")).toBe("old a.txt");
    expect((await NodeFSP.stat(file)).mode & 0o222).toBe(0);
    expect(await NodeFSP.readFile(link, "utf8")).toBe("new a.txt");
    expect(await hasPendingRestore(base)).toBe(false);
    const db = new NodeSqlite.DatabaseSync(NodePath.join(base, "userdata", "statev2.sqlite"), {
      readOnly: true,
    });
    try {
      expect(db.prepare("SELECT value FROM marker").get()?.value).toBe("old");
    } finally {
      db.close();
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("retains a fully committed installation when cleanup is interrupted", async () => {
  const { root, base, stage } = fixture();
  try {
    const recovery = await createInstallJournalRoot(base, nativePlatform);
    const journal = new InstallJournal(recovery, nativePlatform);
    await installTree(stage, base, () => {}, journal, undefined);
    journal.commit();
    const complete = recovery.replace("exodus-restore-recovery-", "exodus-restore-complete-");
    await NodeFSP.rename(recovery, complete);
    await NodeFSP.rm(NodePath.join(complete, "journal.json"));
    await recoverInterruptedRestore(base, nativePlatform);
    expect(NodeFS.readFileSync(NodePath.join(base, "documents", "a.txt"), "utf8")).toBe(
      "new a.txt",
    );
    expect(await hasPendingRestore(base)).toBe(false);
    expect(NodeFS.existsSync(complete)).toBe(false);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("blocks on an unreadable journal and preserves recovery evidence for retry", async () => {
  const { root, base } = fixture();
  try {
    const recovery = await createInstallJournalRoot(base, nativePlatform);
    const journal = new InstallJournal(recovery, nativePlatform);
    const file = NodePath.join(base, "documents", "a.txt");
    await journal.rememberFile(file);
    await NodeFSP.writeFile(file, "partial");
    const saved = NodePath.join(recovery, "0");
    await NodeFSP.rename(saved, saved + ".held");
    await expect(recoverInterruptedRestore(base, nativePlatform)).rejects.toThrow();
    expect(await hasPendingRestore(base)).toBe(true);
    await NodeFSP.rename(saved + ".held", saved);
    await recoverInterruptedRestore(base, nativePlatform);
    expect(NodeFS.readFileSync(file, "utf8")).toBe("old a.txt");
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it.each(["json", "missing", "kind", "target", "saved", "mode"] as const)(
  "blocks a corrupt %s journal before replaying any target",
  async (fault) => {
    const { root, base } = fixture();
    try {
      const recovery = await createInstallJournalRoot(base, nativePlatform);
      const journal = new InstallJournal(recovery, nativePlatform);
      const target = NodePath.join(base, "documents", "a.txt");
      const outside = NodePath.join(root, "outside.txt");
      await journal.rememberFile(target);
      await NodeFSP.writeFile(target, "partial installation");
      await NodeFSP.writeFile(outside, "unrelated");
      const log = NodePath.join(recovery, "journal.json");
      const data = JSON.parse(await NodeFSP.readFile(log, "utf8"));
      if (fault === "kind") data.records[0].kind = "replace-everything";
      if (fault === "target") data.records[0].path = outside;
      if (fault === "saved") data.records[0].savedPath = outside;
      if (fault === "mode") data.records[0].mode = -1;
      if (fault === "missing") await NodeFSP.rm(log);
      else await NodeFSP.writeFile(log, fault === "json" ? "{" : JSON.stringify(data));
      await expect(recoverInterruptedRestore(base, nativePlatform)).rejects.toThrow();
      expect(await hasPendingRestore(base)).toBe(true);
      expect(NodeFS.readFileSync(target, "utf8")).toBe("partial installation");
      expect(NodeFS.readFileSync(outside, "utf8")).toBe("unrelated");
      expect(NodeFS.existsSync(recovery)).toBe(true);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);

it("blocks a moved profile journal instead of overwriting the original home", async () => {
  const { root, base } = fixture();
  try {
    const recovery = await createInstallJournalRoot(base, nativePlatform);
    const journal = new InstallJournal(recovery, nativePlatform);
    const target = NodePath.join(base, "documents", "a.txt");
    await journal.rememberFile(target);
    await NodeFSP.writeFile(target, "partial moved installation");
    const moved = NodePath.join(root, "moved");
    await NodeFSP.rename(base, moved);
    await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
    await NodeFSP.writeFile(target, "different home");
    await expect(recoverInterruptedRestore(moved, nativePlatform)).rejects.toThrow(
      /different home/,
    );
    expect(NodeFS.readFileSync(target, "utf8")).toBe("different home");
    expect(NodeFS.readFileSync(NodePath.join(moved, "documents", "a.txt"), "utf8")).toBe(
      "partial moved installation",
    );
    expect(await hasPendingRestore(moved)).toBe(true);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
