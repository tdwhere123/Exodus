// @effect-diagnostics nodeBuiltinImport:off -- Uses only disposable local Git fixtures.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { addedHanSourceDebtKeys } from "./hanSourceDebt.ts";
import { createHanDebtBaseReader, createOptionalHanDebtBaseReader } from "./hanSourceDebtBase.ts";

it("requires an explicit validated base in hosted CI but preserves local catalog checks", () => {
  expect(createOptionalHanDebtBaseReader(".", undefined, false)).toBeUndefined();
  expect(() => createOptionalHanDebtBaseReader(".", undefined, true)).toThrow(
    "Hosted i18n check requires the validated EXODUS_I18N_BASE_SHA",
  );
  expect(() => createOptionalHanDebtBaseReader(".", "", true)).toThrow("exact Git base commit SHA");
});

it("checks the exact committed catalog for a first baseline and a prior manifest thereafter", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-han-source-base-"));
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const catalogPath = "apps/web/src/i18n/translations/en.json";
  const write = (file: string, value: unknown) => {
    const absolute = NodePath.join(root, file);
    NodeFS.mkdirSync(NodePath.dirname(absolute), { recursive: true });
    NodeFS.writeFileSync(absolute, JSON.stringify(value));
  };
  const commit = (message: string) => {
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "-q", "--initial-branch=main");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    git("config", "commit.gpgsign", "false");
    write(catalogPath, { legacy: "旧文", english: "English" });
    const firstBase = commit("initial English catalog");

    write("scripts/ci/i18n/hanSourceDebt.json", { "apps/web": ["legacy"] });
    const manifestBase = commit("first exact manifest");
    write(catalogPath, { newer: "新文" });
    const head = commit("new text");

    const initial = createHanDebtBaseReader(root, firstBase)("apps/web", catalogPath);
    const prior = createHanDebtBaseReader(root, manifestBase)("apps/web", catalogPath);
    expect(initial).toEqual(["legacy"]);
    expect(prior).toEqual(initial);
    expect(addedHanSourceDebtKeys(prior, ["newer"])).toEqual(["newer"]);
    expect(addedHanSourceDebtKeys(initial, [])).toEqual([]);
    expect(() => createHanDebtBaseReader(root, head)).toThrow("distinct from HEAD");
    expect(() => createHanDebtBaseReader(root, "main")).toThrow("exact Git base commit SHA");
    expect(() => createHanDebtBaseReader(root, firstBase)("apps/web", "missing.json")).toThrow(
      "Invalid or missing base JSON object",
    );
    git("checkout", "-qb", "other", firstBase);
    write("other.json", {});
    const unrelated = commit("unrelated branch");
    git("checkout", "-q", "main");
    expect(() => createHanDebtBaseReader(root, unrelated)).toThrow("merge-base");
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
