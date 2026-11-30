import { describe, expect, it, vi } from "vite-plus/test";

import { resolveDiffFileContent } from "~/domains/git/diff-surface/diffSurfaceTypes";

import {
  buildUnifiedConflictPatch,
  changeFileDraft,
  computeContentVersionToken,
  loadFileEditor,
  overwriteSave,
  reloadLatest,
  resolveEffectiveReadOnly,
  saveWithConflictCheck,
  toggleCompareDiff,
} from "~/domains/editing/editingController";
import { isEditableProjectFile, type ProjectFileEditorIo } from "~/domains/editing/editingTypes";

const location = { cwd: "/project", relativePath: "src/file.ts" };

function fixture() {
  const original = "const value = 1;\n";
  const local = "const value = 2;\n";
  const external = "const value = 3;\n";
  const readFile = vi.fn<ProjectFileEditorIo["readFile"]>(async () => file(original));
  const writeFile = vi.fn<ProjectFileEditorIo["writeFile"]>(async () => ({
    relativePath: location.relativePath,
  }));
  function file(
    contents: string,
    extra?: { readonly exists?: boolean; readonly truncated?: boolean },
  ) {
    return {
      relativePath: location.relativePath,
      contents,
      byteLength: new TextEncoder().encode(contents).length,
      truncated: false,
      ...extra,
    };
  }
  return { original, local, external, readFile, writeFile, file };
}

describe("editable project files", () => {
  it.each([
    "readme.MD",
    "guide.mdx",
    "src/file.ts",
    "src/file.tsx",
    "data.json",
    "style.css",
    ".gitignore",
    "Makefile",
  ])("admits %s", (path) => {
    expect(isEditableProjectFile(path)).toBe(true);
  });

  it.each([
    "/etc/config.json",
    "C:/tmp/config.json",
    "\\\\server\\file.ts",
    "../config.json",
    "src/../file.ts",
    "src//file.ts",
    "src/file.ts\n",
    "image.png",
    "document.pdf",
    "slides.pptx",
    "report.docx",
    "data.xlsx",
    "build.bin",
    "unknown",
  ])("rejects %s", (path) => {
    expect(isEditableProjectFile(path)).toBe(false);
  });
});

describe("file editor save", () => {
  it("hashes content synchronously with a UTF-8 byte length default", () => {
    expect(computeContentVersionToken("雪")).toBe(computeContentVersionToken("雪", 3));
    expect(computeContentVersionToken("雪")).not.toBe(computeContentVersionToken("雨", 3));
    expect(computeContentVersionToken("雪", 4)).not.toBe(computeContentVersionToken("雪", 3));
  });

  it("keeps a dirty draft read-only under an active writer until explicitly unlocked", async () => {
    const io = fixture();
    const draft = changeFileDraft(await loadFileEditor(location, io.readFile), io.local);
    const state = { ...draft, activeWriter: { kind: "worker", name: "Writer" } as const };
    expect(resolveEffectiveReadOnly(state)).toBe(true);
    expect(changeFileDraft(state, "ignored")).toBe(state);
    expect(await saveWithConflictCheck(state, location, io)).toBe(state);
    expect(io.readFile).toHaveBeenCalledTimes(1);
    expect(io.writeFile).not.toHaveBeenCalled();
    expect(resolveEffectiveReadOnly({ ...state, editingUnlocked: true })).toBe(false);
  });

  it("captures baseline, latest disk and local draft before any write", async () => {
    const io = fixture();
    const draft = changeFileDraft(await loadFileEditor(location, io.readFile), io.local);
    io.readFile.mockResolvedValueOnce(io.file(io.external));
    const state = await saveWithConflictCheck(draft, location, io);
    expect(io.readFile).toHaveBeenCalledTimes(2);
    expect(io.writeFile).not.toHaveBeenCalled();
    expect(state).toMatchObject({
      phase: "conflict",
      isDirty: true,
      conflict: {
        baselineContents: io.original,
        diskContents: io.external,
        diskVersionToken: computeContentVersionToken(io.external),
        localContents: io.local,
        summary: "changed",
        showDiff: false,
      },
    });
    const comparison = toggleCompareDiff(state);
    expect(comparison.conflict?.showDiff).toBe(true);
    expect(toggleCompareDiff(comparison).conflict?.showDiff).toBe(false);
    expect(reloadLatest(state)).toMatchObject({
      phase: "ready",
      baselineContents: io.external,
      baselineVersionToken: computeContentVersionToken(io.external),
      draftContents: io.external,
      isDirty: false,
      conflict: null,
    });
  });

  it("distinguishes external deletion from an empty file", async () => {
    const io = fixture();
    io.readFile.mockResolvedValueOnce(io.file(""));
    const draft = changeFileDraft(await loadFileEditor(location, io.readFile), io.local);
    io.readFile.mockResolvedValueOnce(io.file("", { exists: false }));
    const conflict = await saveWithConflictCheck(draft, location, io);
    expect(io.readFile).toHaveBeenLastCalledWith({ ...location, allowMissing: true }, undefined);
    expect(conflict.conflict).toMatchObject({ summary: "deleted", diskContents: "" });
    expect(io.writeFile).not.toHaveBeenCalled();
    const reloaded = reloadLatest(conflict);
    expect(reloaded.baselineVersionToken).not.toBe(draft.baselineVersionToken);
    expect(reloaded.isDirty).toBe(false);
  });

  it("keeps the conflict after a rejected overwrite and clears it after confirmation", async () => {
    const io = fixture();
    const draft = changeFileDraft(await loadFileEditor(location, io.readFile), io.local);
    io.readFile.mockResolvedValue(io.file(io.external));
    const conflict = await saveWithConflictCheck(draft, location, io);
    io.writeFile.mockRejectedValueOnce(new Error("Write failed"));
    const failed = await overwriteSave(conflict, location, io);
    expect(failed).toMatchObject({
      phase: "error",
      failure: "save",
      baselineContents: io.original,
      baselineVersionToken: draft.baselineVersionToken,
      draftContents: io.local,
      isDirty: true,
      conflict: conflict.conflict,
    });
    expect(io.writeFile).toHaveBeenLastCalledWith({ ...location, contents: io.local });
    const saved = await overwriteSave(failed, location, io);
    expect(saved).toMatchObject({
      phase: "ready",
      baselineContents: io.local,
      baselineVersionToken: computeContentVersionToken(io.local),
      isDirty: false,
      conflict: null,
    });
  });

  it("retains the original UTF-8 BOM and CRLF on a successful edit", async () => {
    const io = fixture();
    const contents = "first\r\nsecond\r\n";
    io.readFile.mockResolvedValue({ ...io.file(contents), byteLength: contents.length + 3 });
    const draft = changeFileDraft(
      await loadFileEditor(location, io.readFile),
      "\uFEFFfirst\nchanged\n",
    );
    const saved = await saveWithConflictCheck(draft, location, io);
    expect(io.writeFile).toHaveBeenCalledWith({
      ...location,
      contents: "\uFEFFfirst\r\nchanged\r\n",
    });
    expect(saved.baselineVersionToken).toBe(
      computeContentVersionToken("\uFEFFfirst\r\nchanged\r\n"),
    );
  });

  it("rejects a truncated preflight even when there is an overwrite request", async () => {
    const io = fixture();
    const draft = changeFileDraft(await loadFileEditor(location, io.readFile), io.local);
    io.readFile.mockResolvedValueOnce(io.file(io.external));
    const conflict = await saveWithConflictCheck(draft, location, io);
    io.readFile.mockResolvedValueOnce(io.file(io.external, { truncated: true }));
    expect(await overwriteSave(conflict, location, io)).toMatchObject({
      phase: "error",
      isDirty: true,
    });
    expect(io.writeFile).not.toHaveBeenCalled();
  });
});

describe("conflict patch", () => {
  it("renders disk deletions, local additions and unchanged context through the shared diff parser", () => {
    const path = "src/file with spaces.ts";
    const patch = buildUnifiedConflictPatch(path, "context\ndisk", "context\nlocal\n");
    expect(patch).toContain(
      "@@ -1,2 +1,2 @@\n context\n-disk\n\\ No newline at end of file\n+local\n",
    );
    const diff = resolveDiffFileContent({
      id: path,
      path,
      patch,
      status: "modified",
      additions: 1,
      deletions: 1,
    });
    expect(diff.kind).toBe("diff");
    if (diff.kind !== "diff") return;
    expect(diff.fileDiff.name).toBe(path);
    expect(diff.fileDiff.deletionLines).toEqual(["context\n", "disk"]);
    expect(diff.fileDiff.additionLines).toEqual(["context\n", "local\n"]);
  });

  it("uses a zero-length range for an empty side", () => {
    expect(buildUnifiedConflictPatch("file.ts", "", "local\n")).toContain(
      "@@ -0,0 +1,1 @@\n+local\n",
    );
    expect(buildUnifiedConflictPatch("file.ts", "disk\n", "")).toContain(
      "@@ -1,1 +0,0 @@\n-disk\n",
    );
  });
});
