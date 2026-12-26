import type { CurrentFileRequest, CurrentFileResponse } from "@exodus/contracts/observation";
import type { FileDraftAccess } from "@exodus/client-runtime/workspace";
import type {
  ConverterProbeResult,
  FormatConversionRequest,
  FormatConversionResult,
} from "@exodus/contracts/content";
import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { FileResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type {
  DraftProposal,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "@exodus/contracts/workspace";

import type { ActiveFileWriter } from "~/domains/files/writer-status/FileWriterBanner";
import type { SelectionReference } from "~/domains/interaction/target/interactionTargetStore";

const markdownExtensions = new Set(["md", "mdx", "markdown"]);
const textExtensions = new Set([
  "bash",
  "bat",
  "c",
  "cc",
  "cfg",
  "clj",
  "cmake",
  "conf",
  "cpp",
  "cs",
  "css",
  "csv",
  "cxx",
  "diff",
  "dockerfile",
  "editorconfig",
  "el",
  "env",
  "ex",
  "exs",
  "fish",
  "fs",
  "go",
  "gql",
  "gradle",
  "graphql",
  "h",
  "hpp",
  "hs",
  "html",
  "ini",
  "java",
  "js",
  "json",
  "jsonc",
  "jsonl",
  "jsx",
  "kt",
  "kts",
  "less",
  "log",
  "lua",
  "m",
  "mjs",
  "cjs",
  "mts",
  "cts",
  "nix",
  "php",
  "pl",
  "properties",
  "ps1",
  "py",
  "r",
  "rb",
  "rs",
  "rst",
  "sass",
  "scala",
  "scss",
  "sh",
  "sql",
  "svelte",
  "swift",
  "tf",
  "tfvars",
  "toml",
  "ts",
  "tsx",
  "tsv",
  "txt",
  "vue",
  "xml",
  "yaml",
  "yml",
  "zig",
  "zsh",
]);
const textFilenames = new Set([
  ".dockerignore",
  ".gitignore",
  ".gitattributes",
  ".gitmodules",
  ".npmrc",
  ".nvmrc",
  ".prettierignore",
  "cmakelists.txt",
  "dockerfile",
  "gemfile",
  "license",
  "makefile",
  "readme",
]);

export function isEditableProjectFile(relativePath: string): boolean {
  if (
    relativePath.length > 512 ||
    relativePath !== relativePath.trim() ||
    /[:\\\u0000-\u001f\u007f]/u.test(relativePath) ||
    relativePath.split("/").some((part) => part === "" || /[. ]$/u.test(part))
  )
    return false;

  const file = getProjectFileLanguage(relativePath);
  return file !== null;
}

export function getProjectFileLanguage(relativePath: string) {
  const filename = (relativePath.split("/").at(-1) ?? "").toLowerCase();
  const extension = filename.includes(".") ? filename.split(".").at(-1)! : "";
  if (markdownExtensions.has(extension)) return { label: extension, markdown: true };
  if (textExtensions.has(extension)) return { label: extension, markdown: false };
  if (textFilenames.has(filename)) return { label: "", markdown: false };
  return null;
}

/** Files above this size stay outside the editor. The 1 MB project read cap is unchanged. */
const PROJECT_FILE_EDIT_MAX_BYTES = 10 * 1024 * 1024;

export function exceedsEditByteLimit(byteLength: number | undefined): boolean {
  return byteLength !== undefined && byteLength > PROJECT_FILE_EDIT_MAX_BYTES;
}

export type ProjectFileEditorKind = "markdown" | "json" | "table" | "code";

export function projectFileEditorKind(relativePath: string): ProjectFileEditorKind | null {
  const file = getProjectFileLanguage(relativePath);
  if (file === null) return null;
  if (file.markdown || file.label === "txt") return "markdown";
  if (file.label === "json") return "json";
  if (file.label === "csv" || file.label === "tsv") return "table";
  return "code";
}

export function tableDelimiter(relativePath: string): "," | "\t" | null {
  const file = getProjectFileLanguage(relativePath);
  if (file?.label === "csv") return ",";
  if (file?.label === "tsv") return "\t";
  return null;
}

export interface ProjectFileConversionIo {
  readonly convert: (input: FormatConversionRequest) => Promise<FormatConversionResult>;
  readonly probeConverters: () => Promise<ConverterProbeResult>;
  readonly readOutput?: (input: {
    readonly cwd: string;
    readonly relativePath: string;
  }) => Promise<ProjectReadFileResult>;
  readonly writeOutput?: (input: {
    readonly cwd: string;
    readonly relativePath: string;
    readonly contents: string;
    readonly expectedDigest: string;
    readonly expectedMtimeNs: string;
  }) => Promise<ProjectWriteFileResult>;
}

export interface ProjectFileEditorIo {
  readonly currentFile?: (
    input: CurrentFileRequest,
    signal: AbortSignal,
  ) => Promise<CurrentFileResponse>;
  readonly draftAccess?: (projectId: ProjectId, cwd: string) => FileDraftAccess;
  readonly readFile: (
    input: ProjectReadFileInput,
    signal?: AbortSignal,
  ) => Promise<ProjectReadFileResult>;
  readonly writeFile: (
    input: ProjectWriteFileInput,
    maySend?: () => boolean,
  ) => Promise<ProjectWriteFileResult>;
  readonly conversion?: ProjectFileConversionIo;
}

export interface ProjectFileEditorProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly cwd: string;
  readonly relativePath: string;
  /** When mounted inside FilesExplorerWorkspace, omits duplicated breadcrumb, reference, and preview controls. */
  readonly embedded?: boolean;
  readonly io?: ProjectFileEditorIo;
  readonly activeWriter?: ActiveFileWriter | null;
  /** Supply the execution identity when writer projections are recreated or have the same name. */
  readonly activeWriterId?: string;
  readonly onStopWriter?: (writer: ActiveFileWriter) => void;
  readonly onTakeover?: (() => Promise<boolean>) | undefined;
  readonly refreshRevision?: number;
  readonly draftProposal?: DraftProposal | null;
  readonly onReviewDraft?: ((proposalId: string, decision: "apply" | "reject") => void) | undefined;
  readonly onReferenceInChat?: (
    citation: SelectionReference & { readonly resource: FileResourceRef },
  ) => void;
  /** A preview table cell that opened the editor. Row 0 is the header row. */
  readonly initialTableCell?: { readonly row: number; readonly column: number } | null;
}

/** Server file identity used for atomic compare-and-swap. Absent digest means CAS is unavailable. */
export interface FileBaselineRevision {
  readonly exists: boolean;
  readonly digest: string | null;
  readonly mtimeNs: string | null;
}

export interface FileSaveConflict {
  readonly baselineContents: string;
  readonly diskContents: string;
  readonly diskVersionToken: string;
  readonly diskRevision: FileBaselineRevision;
  readonly localContents: string;
  readonly summary: "changed" | "deleted";
  readonly showDiff: boolean;
}

interface FileEditorDocument {
  readonly numberDrafts: ReadonlyMap<string, string>;
  readonly baselineContents: string;
  readonly baselineVersionToken: string | null;
  readonly baselineRevision: FileBaselineRevision | null;
  readonly draftContents: string;
  readonly isDirty: boolean;
  readonly activeWriter: ActiveFileWriter | null;
  readonly editingUnlocked: boolean;
}

export interface CodeEditorSelection {
  readonly start: number;
  readonly end: number;
}

export interface CodeEditorScrollTarget {
  readonly line: number;
  readonly nonce: number;
}

export interface CodeEditorSurfaceProps {
  readonly contents: string;
  readonly readOnly: boolean;
  readonly language: string;
  readonly label: string;
  readonly highlightedLines?: ReadonlySet<number> | undefined;
  readonly scrollToLine?: CodeEditorScrollTarget | null | undefined;
  readonly onChange: (contents: string) => void;
  readonly onSelection: (selection: CodeEditorSelection | null) => void;
}

export type FileEditorState = FileEditorDocument &
  (
    | { readonly phase: "loading" | "ready" | "unsupported"; readonly conflict: null }
    | { readonly phase: "saving"; readonly conflict: FileSaveConflict | null }
    | { readonly phase: "conflict"; readonly conflict: FileSaveConflict }
    | {
        readonly phase: "error";
        readonly failure: "read" | "save";
        readonly conflict: FileSaveConflict | null;
      }
  );
