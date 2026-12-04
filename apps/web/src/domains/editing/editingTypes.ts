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

export interface ProjectFileEditorIo {
  readonly readFile: (
    input: ProjectReadFileInput,
    signal?: AbortSignal,
  ) => Promise<ProjectReadFileResult>;
  readonly writeFile: (input: ProjectWriteFileInput) => Promise<ProjectWriteFileResult>;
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
  readonly onTakeover?: (() => void) | undefined;
  readonly draftProposal?: DraftProposal | null;
  readonly onReviewDraft?: ((proposalId: string, decision: "apply" | "reject") => void) | undefined;
  readonly onReferenceInChat?: (
    citation: SelectionReference & { readonly resource: FileResourceRef },
  ) => void;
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
  readonly baselineContents: string;
  readonly baselineVersionToken: string | null;
  readonly baselineRevision: FileBaselineRevision | null;
  readonly draftContents: string;
  readonly isDirty: boolean;
  readonly activeWriter: ActiveFileWriter | null;
  readonly editingUnlocked: boolean;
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
