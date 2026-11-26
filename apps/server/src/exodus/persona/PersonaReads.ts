import {
  PersonaIntegrityError,
  SourceId,
  documentKindFromSelector,
  emptyPersonaDocument,
  ownerFromSelector,
  type BotId,
  type PersonaDocumentKind,
  type PersonaDocumentSelector,
  type PersonaDocumentView,
  type PersonaHistoryEntry,
  type PersonaVersionRefs,
  type Revision,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";

import { readVerifiedBlob } from "./PersonaBlobs.ts";
import { PersonaRevisionNotFoundError, type PersonaFileContext } from "./PersonaFiles.ts";
import { listHistory, readPointer, readVersion, type VersionRow } from "./PersonaStore.ts";

const sourceRefOf = (value: string | null) => (value === null ? null : SourceId.make(value));

const documentView = (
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

const historyEntry = (row: VersionRow, content: string): PersonaHistoryEntry => ({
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

export const personaReads = (files: PersonaFileContext) => {
  const blobOf = Effect.fn("PersonaDocuments.readBlob")(function* (
    relativePath: string,
    digest: string,
    documentKind: PersonaDocumentKind,
    revision: Revision,
  ) {
    return yield* readVerifiedBlob({ files, relativePath, digest, documentKind, revision });
  });

  const loadCurrent = Effect.fn("PersonaDocuments.loadCurrent")(function* (
    selector: PersonaDocumentSelector,
  ) {
    const owner = ownerFromSelector(selector);
    const documentKind = documentKindFromSelector(selector);
    const pointer = yield* readPointer(owner, documentKind);
    if (pointer === undefined || pointer.currentRevision === null) return undefined;
    const row = yield* readVersion(owner, documentKind, pointer.currentRevision);
    if (row === undefined) {
      return yield* new PersonaIntegrityError({
        anomaly: "missing",
        documentKind,
        revision: pointer.currentRevision,
      });
    }
    return { row, updatedAt: pointer.updatedAt };
  });

  const materialize = Effect.fn("PersonaDocuments.materialize")(function* (
    selector: PersonaDocumentSelector,
  ) {
    const loaded = yield* loadCurrent(selector);
    if (loaded === undefined) return emptyPersonaDocument(selector);
    const content = yield* blobOf(
      loaded.row.relativePath,
      loaded.row.digest,
      loaded.row.documentKind,
      loaded.row.revision,
    );
    return documentView(selector, loaded.row, content, loaded.updatedAt);
  });

  const readHistory = Effect.fn("PersonaDocuments.readHistory")(function* (
    selector: PersonaDocumentSelector,
  ) {
    const rows = yield* listHistory(
      ownerFromSelector(selector),
      documentKindFromSelector(selector),
    );
    const entries = yield* Effect.forEach(rows, (row) =>
      blobOf(row.relativePath, row.digest, row.documentKind, row.revision).pipe(
        Effect.map((content) => historyEntry(row, content)),
      ),
    );
    return { selector, entries };
  });

  const contentAt = Effect.fn("PersonaDocuments.contentAt")(function* (
    selector: PersonaDocumentSelector,
    revision: Revision,
  ) {
    const row = yield* readVersion(
      ownerFromSelector(selector),
      documentKindFromSelector(selector),
      revision,
    );
    if (row === undefined) {
      return yield* new PersonaRevisionNotFoundError({ selector, revision });
    }
    return yield* blobOf(row.relativePath, row.digest, row.documentKind, row.revision);
  });

  const pointerRevision = Effect.fn("PersonaDocuments.pointerRevision")(function* (
    selector: PersonaDocumentSelector,
  ) {
    const pointer = yield* readPointer(
      ownerFromSelector(selector),
      documentKindFromSelector(selector),
    );
    return pointer?.currentRevision ?? null;
  });

  const readPinnedDocument = Effect.fn("PersonaDocuments.readPinnedDocument")(function* (
    selector: PersonaDocumentSelector,
    revision: Revision | null,
  ) {
    if (revision === null) return emptyPersonaDocument(selector);
    const row = yield* readVersion(
      ownerFromSelector(selector),
      documentKindFromSelector(selector),
      revision,
    );
    if (row === undefined) {
      return yield* new PersonaIntegrityError({
        anomaly: "missing",
        documentKind: selector.kind,
        revision,
      });
    }
    const content = yield* blobOf(row.relativePath, row.digest, row.documentKind, row.revision);
    return documentView(selector, row, content, row.createdAt);
  });

  const readPinned = Effect.fn("PersonaDocuments.readPinned")(function* (
    botId: BotId,
    refs: PersonaVersionRefs,
  ) {
    return {
      publicBaseline: yield* readPinnedDocument(
        { kind: "public_baseline" },
        refs.publicBaselineVersion,
      ),
      aboutMe: yield* readPinnedDocument({ kind: "about_me" }, refs.aboutMeVersion),
      selfAgreement: yield* readPinnedDocument(
        { kind: "self_agreement", botId },
        refs.selfAgreementVersion,
      ),
      selfHabits: yield* readPinnedDocument({ kind: "self_habits", botId }, refs.selfHabitsVersion),
    };
  });

  return { materialize, readHistory, contentAt, pointerRevision, readPinned };
};
