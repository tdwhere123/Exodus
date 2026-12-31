// @effect-diagnostics nodeBuiltinImport:off -- verify real SQLite and both archived path dialects.
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { expect, it } from "@effect/vitest";

import {
  applyPathRemaps,
  assertAttachmentMembers,
  pinSnapshotAttachments,
  vacuumInto,
} from "../../../src/platform/sqlite/backup/snapshot.ts";
import { hashFile } from "../../../src/platform/sqlite/backup/archive.ts";

function mappedBindings(
  paths: readonly string[],
  remaps: ReadonlyArray<{ readonly from: string; readonly to: string }>,
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-remap-test-"));
  const dbPath = NodePath.join(dir, "state.sqlite");
  try {
    const db = new NodeSqlite.DatabaseSync(dbPath);
    try {
      db.exec("CREATE TABLE exodus_execution_bindings (cwd TEXT)");
      const insert = db.prepare("INSERT INTO exodus_execution_bindings VALUES (?)");
      for (const item of paths) insert.run(item);
    } finally {
      db.close();
    }
    applyPathRemaps(dbPath, remaps);
    const restored = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      return restored
        .prepare("SELECT cwd FROM exodus_execution_bindings ORDER BY rowid")
        .all()
        .map((row) => row.cwd);
    } finally {
      restored.close();
    }
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

const native = (...parts: string[]) =>
  NodePath.join(NodePath.parse(NodeOS.tmpdir()).root, ...parts);

it("joins nested paths when an archived project root ends with a slash", () => {
  expect(
    mappedBindings(
      ["/old/app", "/old/app/docs/draft", "/old/app-2/docs"],
      [{ from: "/old/app/", to: native("restored", "app") }],
    ),
  ).toEqual([
    native("restored", "app"),
    native("restored", "app", "docs", "draft"),
    "/old/app-2/docs",
  ]);
});

it("remaps archived Windows directories, including case and separator variants", () => {
  expect(
    mappedBindings(
      ["C:\\Work\\App", "c:/work/app/docs/nested", "C:\\Work\\App-old\\docs"],
      [{ from: "C:\\Work\\App\\", to: native("restored", "app") }],
    ),
  ).toEqual([
    native("restored", "app"),
    native("restored", "app", "docs", "nested"),
    "C:\\Work\\App-old\\docs",
  ]);
});

it("uses the most specific original root without chaining two mappings", () => {
  expect(
    mappedBindings(
      ["/old/app/data", "/old/app/docs/draft"],
      [
        { from: "/old/app", to: native("restored", "app") },
        { from: native("restored", "app"), to: native("restored", "wrong") },
        { from: "/old/app/docs", to: native("restored", "docs") },
      ],
    ),
  ).toEqual([native("restored", "app", "data"), native("restored", "docs", "draft")]);
});

it("recognizes a UNC archive root without walking the source filesystem", () => {
  expect(
    mappedBindings(
      ["\\\\server\\share\\app\\docs", "\\\\server\\other\\app\\docs"],
      [{ from: "\\\\server\\share\\app\\", to: native("restored", "app") }],
    ),
  ).toEqual([native("restored", "app", "docs"), "\\\\server\\other\\app\\docs"]);
});

it("pins the actual document root when restoring through a directory alias", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "document-remap-"));
  const dbPath = NodePath.join(dir, "state.sqlite");
  const actual = NodePath.join(dir, "actual");
  const alias = NodePath.join(dir, "alias");
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    NodeFS.mkdirSync(actual);
    NodeFS.symlinkSync(actual, alias, "junction");
    db.exec(
      "CREATE TABLE exodus_workbench_documents (project_root TEXT); INSERT INTO exodus_workbench_documents VALUES ('/old')",
    );
    applyPathRemaps(dbPath, [{ from: "/old", to: alias }]);
    expect(
      db.prepare("SELECT project_root FROM exodus_workbench_documents").get()?.project_root,
    ).toBe(NodeFS.realpathSync.native(actual));
  } finally {
    db.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("retains formal attachment sources independently of history and rejects changed source bytes", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "source-attachment-cut-"));
  const database = NodePath.join(root, "state.sqlite");
  const base = NodePath.join(root, "home");
  const stage = NodePath.join(root, "stage");
  const relative = "files/userdata/attachments/retained.bin";
  const source = NodePath.join(base, "userdata", "attachments", "retained.bin");
  const db = new NodeSqlite.DatabaseSync(database);
  try {
    NodeFS.mkdirSync(NodePath.dirname(source), { recursive: true });
    NodeFS.writeFileSync(source, "retained version");
    const original = await hashFile(source);
    db.exec(
      "CREATE TABLE exodus_source_refs (source_id TEXT, digest TEXT, metadata_json TEXT, deleted_at TEXT)",
    );
    db.prepare("INSERT INTO exodus_source_refs VALUES ('attachment:retained', ?, ?, NULL)").run(
      original.sha256,
      JSON.stringify({ byteSize: original.bytes }),
    );
    expect(pinSnapshotAttachments(database, base, stage)).toEqual([relative]);
    const copied = await hashFile(NodePath.join(stage, relative));
    expect(() => assertAttachmentMembers(database, new Map([[relative, copied]]))).not.toThrow();
    NodeFS.writeFileSync(source, "replaced version");
    pinSnapshotAttachments(database, base, stage);
    const replaced = await hashFile(NodePath.join(stage, relative));
    expect(() => assertAttachmentMembers(database, new Map([[relative, replaced]]))).toThrow(
      /retained source version/,
    );
  } finally {
    db.close();
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("retains a formal text delivery in the SQLite snapshot without pinning its old external file", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "formal-text-cut-"));
  const database = NodePath.join(root, "source.sqlite");
  const snapshot = NodePath.join(root, "snapshot.sqlite");
  const text = "\uFEFF原始交付报告\n# Verified report\n";
  const digest = NodeCrypto.createHash("sha256").update(text).digest("hex");
  try {
    const db = new NodeSqlite.DatabaseSync(database);
    try {
      db.exec(
        "CREATE TABLE exodus_source_refs (source_id TEXT, digest TEXT, metadata_json TEXT, deleted_at TEXT, retained_text TEXT)",
      );
      db.prepare("INSERT INTO exodus_source_refs VALUES (?, ?, ?, NULL, ?)").run(
        "worker-artifact:fixture",
        digest,
        JSON.stringify({
          byteSize: Buffer.byteLength(text),
          location: {
            kind: "project_relative",
            projectId: "fixture-project",
            relativePath: "absent.md",
          },
        }),
        text,
      );
    } finally {
      db.close();
    }
    vacuumInto(database, snapshot);
    expect(
      pinSnapshotAttachments(
        snapshot,
        NodePath.join(root, "unused-home"),
        NodePath.join(root, "stage"),
      ),
    ).toEqual([]);
    expect(() => assertAttachmentMembers(snapshot, new Map())).not.toThrow();
    const archived = new NodeSqlite.DatabaseSync(snapshot, { readOnly: true });
    try {
      const row = archived
        .prepare(
          "SELECT retained_text AS text,digest FROM exodus_source_refs WHERE source_id = 'worker-artifact:fixture'",
        )
        .get();
      expect(row).toEqual({ text, digest });
      expect(NodeCrypto.createHash("sha256").update(String(row?.text)).digest("hex")).toBe(digest);
    } finally {
      archived.close();
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("remaps thread worktrees and detaches external checkouts even when the old name exists", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "thread-remap-"));
  const dbPath = NodePath.join(dir, "state.sqlite");
  const target = NodePath.join(dir, "new-project");
  const outside = NodePath.join(dir, "old-external-checkout");
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    NodeFS.mkdirSync(NodePath.join(target, "trees", "branch"), { recursive: true });
    NodeFS.mkdirSync(outside);
    db.exec(`
      CREATE TABLE exodus_projects (project_id TEXT, workspace_root TEXT, deleted_at TEXT, tracked_folders_json TEXT);
      CREATE TABLE exodus_threads (thread_id TEXT, payload_json TEXT);
      CREATE TABLE exodus_execution_bindings (thread_id TEXT, cwd TEXT);
      INSERT INTO exodus_projects VALUES ('p', '/old/project', NULL, '[]');
    `);
    for (const [id, worktreePath] of [
      ["nested", "/old/project/trees/branch"],
      ["external", outside],
      ["missing", "/missing/checkout"],
    ]) {
      db.prepare("INSERT INTO exodus_threads VALUES (?, ?)").run(
        id!,
        JSON.stringify({ id, projectId: "p", worktreePath }),
      );
      db.prepare("INSERT INTO exodus_execution_bindings VALUES (?, ?)").run(id!, worktreePath!);
    }
    const unresolved: string[] = [];
    applyPathRemaps(
      dbPath,
      [{ from: "/old/project", to: target }],
      undefined,
      (_kind, original, _next, missing) => {
        if (missing) unresolved.push(original);
      },
    );
    const rows = db
      .prepare("SELECT payload_json FROM exodus_threads ORDER BY thread_id")
      .all()
      .map((r) => JSON.parse(String(r.payload_json)));
    expect(rows.map((r) => r.worktreePath)).toEqual([
      null,
      null,
      NodePath.join(target, "trees", "branch"),
    ]);
    expect(unresolved).toEqual([outside, "/missing/checkout"]);
    expect(
      db.prepare("SELECT cwd FROM exodus_execution_bindings WHERE thread_id = 'external'").get()
        ?.cwd,
    ).toBe(target);
    expect(db.prepare("SELECT workspace_root FROM exodus_projects").get()?.workspace_root).toBe(
      target,
    );
  } finally {
    db.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
