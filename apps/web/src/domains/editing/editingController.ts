import type { ProjectReadFileResult, ProjectWriteFileResult } from "@exodus/contracts/workspace";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

import { buildUnifiedTextPatch } from "~/ui/code/unifiedTextPatch";

import {
  exceedsEditByteLimit,
  isEditableProjectFile,
  type FileBaselineRevision,
  type FileEditorState,
  type FileSaveConflict,
  type ProjectFileEditorIo,
} from "./editingTypes";

const digestPattern = /^[a-f0-9]{64}$/u;
const mtimePattern = /^[0-9]+$/u;

type ProjectFileLocation = { readonly cwd: string; readonly relativePath: string };
const missingFileVersion = "missing";
const encoder = new TextEncoder();

export function computeContentVersionToken(contents: string, byteLength?: number): string {
  const bytes = encoder.encode(contents);
  return `${byteLength ?? bytes.length}:${bytesToHex(sha256(bytes))}`;
}

function revisionFromRead(file: ProjectReadFileResult, exists: boolean): FileBaselineRevision {
  const digest = file.digest != null && digestPattern.test(file.digest) ? file.digest : null;
  const mtimeNs = file.mtimeNs != null && mtimePattern.test(file.mtimeNs) ? file.mtimeNs : null;
  return { exists, digest, mtimeNs };
}

function diskSnapshot(file: ProjectReadFileResult) {
  if (file.exists === false) {
    return {
      contents: "",
      version: missingFileVersion,
      revision: { exists: false, digest: null, mtimeNs: null } satisfies FileBaselineRevision,
    };
  }
  if (file.truncated || file.contents.includes("\0") || exceedsEditByteLimit(file.byteLength)) {
    return null;
  }

  // The workspace RPC decodes UTF-8 with the BOM stripped but reports the original byte length.
  const hasBom = file.byteLength === encoder.encode(file.contents).length + 3;
  const contents = hasBom ? `\uFEFF${file.contents}` : file.contents;
  return {
    contents,
    version: computeContentVersionToken(contents, file.byteLength),
    revision: revisionFromRead(file, true),
  };
}

function casExpectation(revision: FileBaselineRevision | null): {
  readonly expectedDigest?: string;
  readonly expectedMtimeNs?: string;
  readonly expectedAbsent?: true;
} | null {
  if (revision === null) return null;
  if (!revision.exists) return { expectedAbsent: true };
  if (revision.digest === null || revision.mtimeNs === null) return null;
  return { expectedDigest: revision.digest, expectedMtimeNs: revision.mtimeNs };
}

export function createFileEditorState(editable: boolean): FileEditorState {
  return {
    phase: editable ? "loading" : "unsupported",
    baselineContents: "",
    baselineVersionToken: null,
    baselineRevision: null,
    draftContents: "",
    numberDrafts: new Map(),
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
  revision: FileBaselineRevision,
): FileEditorState {
  return {
    ...state,
    phase: "ready",
    baselineContents: contents,
    baselineVersionToken: version,
    baselineRevision: revision,
    draftContents: contents,
    numberDrafts: new Map(),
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
      return acceptBaseline(initial, disk.contents, disk.version, disk.revision);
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
  if (state.baselineRevision === null) return state;
  return acceptBaseline(
    state,
    state.baselineContents,
    state.baselineVersionToken,
    state.baselineRevision,
  );
}

export function toggleCompareDiff(state: FileEditorState): FileEditorState {
  if (state.conflict === null || state.phase === "saving") return state;
  return { ...state, conflict: { ...state.conflict, showDiff: !state.conflict.showDiff } };
}

export function reloadLatest(state: FileEditorState): FileEditorState {
  if (state.conflict === null || state.phase === "saving") return state;
  return acceptBaseline(
    state,
    state.conflict.diskContents,
    state.conflict.diskVersionToken,
    state.conflict.diskRevision,
  );
}

export async function saveWithConflictCheck(
  state: FileEditorState,
  location: ProjectFileLocation,
  io: ProjectFileEditorIo,
  options: {
    readonly useReviewedDiskVersion?: boolean;
    readonly signal?: AbortSignal;
    readonly canWrite?: () => boolean;
  } = {},
): Promise<FileEditorState> {
  if (
    resolveEffectiveReadOnly(state) ||
    state.numberDrafts.size > 0 ||
    state.baselineVersionToken === null ||
    (!state.isDirty && !(options.useReviewedDiskVersion && state.conflict)) ||
    !isEditableProjectFile(location.relativePath) ||
    options.signal?.aborted
  )
    return state;

  if (options.canWrite?.() === false) return state;
  const expected = casExpectation(
    options.useReviewedDiskVersion
      ? (state.conflict?.diskRevision ?? null)
      : state.baselineRevision,
  );
  if (expected === null) return { ...state, phase: "error", failure: "save" };
  try {
    const written = await io.writeFile({
      ...location,
      contents: state.draftContents,
      ...expected,
    });
    if (options.signal?.aborted) return state;
    return acceptBaseline(
      state,
      state.draftContents,
      written.byteSize === undefined
        ? computeContentVersionToken(state.draftContents)
        : computeContentVersionToken(state.draftContents, written.byteSize),
      revisionFromWrite(written),
    );
  } catch (error) {
    if (options.signal?.aborted) return state;
    if (!isFileConflict(error)) return { ...state, phase: "error", failure: "save" };
    try {
      const disk = diskSnapshot(
        await io.readFile({ ...location, allowMissing: true }, options.signal),
      );
      if (options.signal?.aborted) return state;
      if (disk === null) return { ...state, phase: "error", failure: "save" };
      const conflict: FileSaveConflict = {
        baselineContents: state.baselineContents,
        diskContents: disk.contents,
        diskVersionToken: disk.version,
        diskRevision: disk.revision,
        localContents: state.draftContents,
        summary: disk.revision.exists ? "changed" : "deleted",
        showDiff: state.conflict?.showDiff ?? false,
      };
      return { ...state, phase: "conflict", conflict };
    } catch {
      if (options.signal?.aborted) return state;
      return { ...state, phase: "error", failure: "save" };
    }
  }
}

function revisionFromWrite(result: ProjectWriteFileResult): FileBaselineRevision {
  return {
    exists: true,
    digest: result.digest != null && digestPattern.test(result.digest) ? result.digest : null,
    mtimeNs: result.mtimeNs != null && mtimePattern.test(result.mtimeNs) ? result.mtimeNs : null,
  };
}

function isFileConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "failure" in error &&
    error.failure === "file_conflict"
  );
}

export function overwriteSave(
  state: FileEditorState,
  location: ProjectFileLocation,
  io: ProjectFileEditorIo,
  options: { readonly signal?: AbortSignal; readonly canWrite?: () => boolean } = {},
): Promise<FileEditorState> {
  if (state.conflict === null) return Promise.resolve(state);
  return saveWithConflictCheck(state, location, io, { ...options, useReviewedDiskVersion: true });
}

export function buildUnifiedConflictPatch(
  relativePath: string,
  diskContents: string,
  localContents: string,
): string {
  if (!isEditableProjectFile(relativePath)) return "";
  return buildUnifiedTextPatch(relativePath, diskContents, localContents);
}
