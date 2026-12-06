// @effect-diagnostics nodeBuiltinImport:off -- verify real SQLite and both archived path dialects.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "@effect/vitest";

import { applyPathRemaps } from "../../../src/platform/sqlite/backup/snapshot.ts";

function mappedBindings(
  paths: readonly string[],
  remaps: ReadonlyArray<{ readonly from: string; readonly to: string }>,
) {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "exodus-remap-test-"));
  const dbPath = Path.join(dir, "state.sqlite");
  try {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("CREATE TABLE exodus_execution_bindings (cwd TEXT)");
      const insert = db.prepare("INSERT INTO exodus_execution_bindings VALUES (?)");
      for (const item of paths) insert.run(item);
    } finally {
      db.close();
    }
    applyPathRemaps(dbPath, remaps);
    const restored = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return restored
        .prepare("SELECT cwd FROM exodus_execution_bindings ORDER BY rowid")
        .all()
        .map((row) => row.cwd);
    } finally {
      restored.close();
    }
  } finally {
    Fs.rmSync(dir, { recursive: true, force: true });
  }
}

const native = (...parts: string[]) => Path.join(Path.parse(Os.tmpdir()).root, ...parts);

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
