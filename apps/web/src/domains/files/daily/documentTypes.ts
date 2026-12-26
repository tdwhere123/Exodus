import type {
  WorkbenchDocument,
  WorkbenchDocumentCommand,
  WorkbenchDocumentResult,
} from "@exodus/contracts/workspace";
import type { DocumentTransferResult } from "@exodus/contracts/content";
import type { EditorDisclosure } from "@exodus/contracts/observation";

export type DocumentCommand = (
  input: WorkbenchDocumentCommand,
) => Promise<WorkbenchDocumentResult | DocumentTransferResult | null>;
export type AskForRevision = (
  target: Extract<EditorDisclosure, { documentId: string }>,
  text: string,
) => Promise<"accepted" | "denied" | "unknown">;

export interface OpenDocument {
  readonly document: WorkbenchDocument;
  readonly contents: string;
  readonly original: string;
  readonly digest: string;
  readonly mtimeNs: string;
}
