import {
  SourceId,
  emptyPersonaDocument,
  type PersonaDocumentSelector,
  type PersonaDocumentView,
  type PersonaHistoryEntry,
} from "@t3tools/contracts/exodus";

import type { VersionRow } from "./PersonaStore.ts";

export { emptyPersonaDocument };

const sourceRefOf = (value: string | null) => (value === null ? null : SourceId.make(value));

export const documentView = (
  selector: PersonaDocumentSelector,
  row: VersionRow,
  content: string,
  updatedAt: string,
): PersonaDocumentView => ({
  selector,
  revision: row.revision,
  content,
  digest: row.digest,
  byteLength: row.byteLength,
  charLength: row.charLength,
  updatedAt,
  triggerSource: row.triggerSource,
  sourceRef: sourceRefOf(row.sourceRef),
  previousRevision: row.previousRevision,
  integrity: "ok",
});

export const historyEntry = (row: VersionRow, content: string): PersonaHistoryEntry => ({
  revision: row.revision,
  createdAt: row.createdAt,
  triggerSource: row.triggerSource,
  sourceRef: sourceRefOf(row.sourceRef),
  previousRevision: row.previousRevision,
  digest: row.digest,
  byteLength: row.byteLength,
  charLength: row.charLength,
  content,
});
