// @effect-diagnostics nodeBuiltinImport:off -- verify real SQLite and both archived path dialects.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { expect, it } from "@effect/vitest";

import { applyPathRemaps } from "../../../src/platform/sqlite/backup/snapshot.ts";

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
