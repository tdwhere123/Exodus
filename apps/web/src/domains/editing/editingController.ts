import type { ProjectReadFileResult } from "@exodus/contracts/workspace";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { parseDiffFromFile } from "@pierre/diffs";

import {
  isEditableProjectFile,
  type FileEditorState,
  type ProjectFileEditorIo,
} from "./editingTypes";

type ProjectFileLocation = { readonly cwd: string; readonly relativePath: string };
const missingFileVersion = "missing";
const encoder = new TextEncoder();

export function computeContentVersionToken(contents: string, byteLength?: number): string {
  const bytes = encoder.encode(contents);
  return `${byteLength ?? bytes.length}:${bytesToHex(sha256(bytes))}`;
}

function diskSnapshot(file: ProjectReadFileResult) {
  if (file.exists === false) return { contents: "", version: missingFileVersion };
  if (file.truncated || file.contents.includes("\0")) return null;

  // The workspace RPC decodes UTF-8 with the BOM stripped but reports the original byte length.
  const hasBom = file.byteLength === encoder.encode(file.contents).length + 3;
  const contents = hasBom ? `\uFEFF${file.contents}` : file.contents;
  return { contents, version: computeContentVersionToken(contents, file.byteLength) };
}

export function createFileEditorState(editable: boolean): FileEditorState {
  return {
    phase: editable ? "loading" : "unsupported",
    baselineContents: "",
    baselineVersionToken: null,
    draftContents: "",
    isDirty: false,
    activeWriter: null,
    editingUnlocked: false,
    conflict: null,
  };
}

function acceptBaseline(
  state: FileEditorState,
  contents: string,
  version: string,
): FileEditorState {
  return {
    ...state,
    phase: "ready",
    baselineContents: contents,
    baselineVersionToken: version,
    draftContents: contents,
    isDirty: false,
    conflict: null,
  };
}

export async function loadFileEditor(
  location: ProjectFileLocation,
  readFile: ProjectFileEditorIo["readFile"],
  signal?: AbortSignal,
): Promise<FileEditorState> {
  const initial = createFileEditorState(isEditableProjectFile(location.relativePath));
  if (initial.phase === "unsupported") return initial;
  try {
    const disk = diskSnapshot(await readFile({ ...location, allowMissing: true }, signal));
    if (disk === null) return { ...initial, phase: "unsupported", conflict: null };
    if (disk.version !== missingFileVersion)
      return acceptBaseline(initial, disk.contents, disk.version);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "failure" in error &&
      (error.failure === "binary_file" ||
        error.failure === "workspace_path_outside_root" ||
        error.failure === "resolved_path_outside_root" ||
        error.failure === "path_not_file")
    )
      return { ...initial, phase: "unsupported", conflict: null };
  }
  return { ...initial, phase: "error", failure: "read" };
}

export function resolveEffectiveReadOnly(state: FileEditorState): boolean {
  return (
    state.phase === "saving" ||
    state.phase === "loading" ||
    state.phase === "unsupported" ||
    (state.activeWriter !== null && !state.editingUnlocked)
  );
}

export function changeFileDraft(state: FileEditorState, contents: string): FileEditorState {
  if (resolveEffectiveReadOnly(state) || state.baselineVersionToken === null) return state;
  const baselineLineEndings = state.baselineContents.replace(/[^\r\n]/gu, "");
  const draftContents = /^(?:\r\n)+$/u.test(baselineLineEndings)
    ? contents.replace(/\r?\n/gu, "\r\n")
    : contents;
  const changed = { ...state, draftContents, isDirty: draftContents !== state.baselineContents };
  if (state.conflict !== null) {
    return {
      ...changed,
      phase: "conflict",
      conflict: { ...state.conflict, localContents: draftContents },
    };
  }
  return { ...changed, phase: "ready", conflict: null };
}

export function discardFileDraft(state: FileEditorState): FileEditorState {
  if (state.baselineVersionToken === null || state.phase === "saving" || state.conflict !== null) {
    return state;
  }
  return acceptBaseline(state, state.baselineContents, state.baselineVersionToken);
}

export function toggleCompareDiff(state: FileEditorState): FileEditorState {
  if (state.conflict === null || state.phase === "saving") return state;
  return { ...state, conflict: { ...state.conflict, showDiff: !state.conflict.showDiff } };
}

export function reloadLatest(state: FileEditorState): FileEditorState {
  if (state.conflict === null || state.phase === "saving") return state;
  return acceptBaseline(state, state.conflict.diskContents, state.conflict.diskVersionToken);
}

export async function saveWithConflictCheck(
  state: FileEditorState,
  location: ProjectFileLocation,
  io: ProjectFileEditorIo,
  options: {
    readonly forceOverwrite?: boolean;
    readonly signal?: AbortSignal;
    readonly canWrite?: () => boolean;
  } = {},
): Promise<FileEditorState> {
  if (
    resolveEffectiveReadOnly(state) ||
    state.baselineVersionToken === null ||
    (!state.isDirty && !(options.forceOverwrite && state.conflict)) ||
    !isEditableProjectFile(location.relativePath) ||
    options.signal?.aborted
  )
    return state;

  try {
    const disk = diskSnapshot(
      await io.readFile({ ...location, allowMissing: true }, options.signal),
    );
    if (options.signal?.aborted) return state;
    if (disk === null) return { ...state, phase: "error", failure: "save" };
    if (disk.version !== state.baselineVersionToken && !options.forceOverwrite) {
      return {
        ...state,
        phase: "conflict",
        conflict: {
          baselineContents: state.baselineContents,
          diskContents: disk.contents,
          diskVersionToken: disk.version,
          localContents: state.draftContents,
          summary: disk.version === missingFileVersion ? "deleted" : "changed",
          showDiff: state.conflict?.showDiff ?? false,
        },
      };
    }

    // A writer or another file can take focus while the preflight read is outstanding.
    if (options.canWrite?.() === false) return state;
    await io.writeFile({ ...location, contents: state.draftContents });
    return acceptBaseline(
      state,
      state.draftContents,
      computeContentVersionToken(state.draftContents),
    );
  } catch {
    if (options.signal?.aborted) return state;
    return { ...state, phase: "error", failure: "save" };
  }
}

export function overwriteSave(
  state: FileEditorState,
  location: ProjectFileLocation,
  io: ProjectFileEditorIo,
  options: { readonly signal?: AbortSignal; readonly canWrite?: () => boolean } = {},
): Promise<FileEditorState> {
  if (state.conflict === null) return Promise.resolve(state);
  return saveWithConflictCheck(state, location, io, { ...options, forceOverwrite: true });
}

export function buildUnifiedConflictPatch(
  relativePath: string,
  diskContents: string,
  localContents: string,
): string {
  if (diskContents === localContents || !isEditableProjectFile(relativePath)) return "";

  const { hunks, deletionLines, additionLines } = parseDiffFromFile(
    { name: relativePath, contents: diskContents },
    { name: relativePath, contents: localContents },
  );
  const filename = JSON.stringify(relativePath);
  const patch = [`--- ${filename}\n`, `+++ ${filename}\n`];
  const append = (prefix: string, lines: string[], start: number, count: number) => {
    for (const line of lines.slice(start, start + count)) {
      patch.push(`${prefix}${line}`);
      if (!line.endsWith("\n")) patch.push("\n\\ No newline at end of file\n");
    }
  };
  for (const hunk of hunks) {
    patch.push(
      `@@ -${hunk.deletionStart},${hunk.deletionCount} +${hunk.additionStart},${hunk.additionCount} @@\n`,
    );
    for (const block of hunk.hunkContent) {
      if (block.type === "context") {
        append(" ", additionLines, block.additionLineIndex, block.lines);
      } else {
        append("-", deletionLines, block.deletionLineIndex, block.deletions);
        append("+", additionLines, block.additionLineIndex, block.additions);
      }
    }
  }
  return patch.join("");
}
