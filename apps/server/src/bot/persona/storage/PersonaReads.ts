import {
  PersonaIntegrityError,
  documentKindFromSelector,
  emptyPersonaDocument,
  ownerFromSelector,
  type PersonaHistoryQueryRequest,
  type PersonaDocumentSelector,
  type PersonaDocumentView,
  type PersonaHistoryEntry,
} from "@exodus/contracts/bot";
import type { BotId, Revision } from "@exodus/contracts/protocol/identity";
import type { PersonaVersionRefs } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";

import { readVerifiedBlob } from "./PersonaBlobs.ts";
import { PersonaRevisionNotFoundError, type PersonaFileContext } from "./PersonaFiles.ts";
import { listHistory, readPointer, readVersion, type VersionRow } from "./PersonaStore.ts";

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
  sourceRef: row.sourceRef,
  previousRevision: row.previousRevision,
  integrity: "ok",
});

const blobOf = (files: PersonaFileContext, row: VersionRow) =>
  readVerifiedBlob({
    files,
    relativePath: row.relativePath,
    digest: row.digest,
    documentKind: row.documentKind,
    revision: row.revision,
  });

const historyEntry = (row: VersionRow, content?: string): PersonaHistoryEntry => ({
  revision: row.revision,
  createdAt: row.createdAt,
  triggerSource: row.triggerSource,
  sourceRef: row.sourceRef,
  previousRevision: row.previousRevision,
  digest: row.digest,
  byteLength: row.byteLength,
  charLength: row.charLength,
  ...(content === undefined ? {} : { content }),
});

const readHistoryPage = Effect.fn("PersonaDocuments.readHistory")(function* (
  files: PersonaFileContext,
  selector: PersonaDocumentSelector,
  page: Omit<PersonaHistoryQueryRequest, "selector"> = {},
) {
  const limit =
    page.limit === undefined ? undefined : Math.min(200, Math.max(1, Math.trunc(page.limit) || 1));
  const rows = yield* listHistory(ownerFromSelector(selector), selector.kind, {
    ...page,
    ...(limit === undefined ? {} : { limit }),
  });
  const hasMore = limit !== undefined && rows.length > limit;
  const entries = yield* Effect.forEach(hasMore ? rows.slice(0, limit) : rows, (row) =>
    page.includeContent === false
      ? Effect.succeed(historyEntry(row))
      : blobOf(files, row).pipe(Effect.map((content) => historyEntry(row, content))),
  );
  return {
    selector,
    entries,
    ...(limit === undefined ? {} : { hasMore }),
    ...(hasMore ? { nextBeforeRevision: entries[entries.length - 1]!.revision } : {}),
  };
});

export const personaReads = (files: PersonaFileContext) => {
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
    const content = yield* blobOf(files, loaded.row);
    return documentView(selector, loaded.row, content, loaded.updatedAt);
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
    return yield* blobOf(files, row);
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
    const content = yield* blobOf(files, row);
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

  return {
    materialize,
    readHistory: (
      selector: PersonaDocumentSelector,
      page?: Omit<PersonaHistoryQueryRequest, "selector">,
    ) => readHistoryPage(files, selector, page),
    contentAt,
    pointerRevision,
    readPinned,
  };
};
