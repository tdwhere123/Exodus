import {
  PUBLIC_BASELINE_CONTENT,
  PUBLIC_BASELINE_REVISION,
  PersonaDocumentTooLargeError,
  PersonaIntegrityError,
  PersonaKindNotWritableError,
  Revision,
  documentKindFromSelector,
  ownerFromSelector,
  type BotId,
  type PersonaBotDocuments,
  type PersonaDocumentKind,
  type PersonaDocumentSelector,
  type PersonaDocumentView,
  type PersonaGcReport,
  type PersonaDeleteRetention,
  type PersonaHistoryEntry,
  type PersonaTriggerSource,
  type PersonaVersionRefs,
  type PersonaDocumentWriteResult,
  type SourceId,
} from "@t3tools/contracts/exodus";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as ServerConfig from "../../config.ts";
import { readVerifiedBlob, writePersonaBlob } from "./PersonaBlobs.ts";
import {
  PersonaRevisionNotFoundError,
  PersonaStorageError,
  blobRelativePath,
  personaRootFromStateDir,
  preparePersonaBody,
  type PersonaFileContext,
} from "./PersonaFiles.ts";
import { deleteBotPersonaRows, sweepUnreferencedFiles } from "./PersonaGc.ts";
import {
  casPointer,
  deleteVersion,
  insertVersion,
  listHistory,
  readPointer,
  readVersion,
} from "./PersonaStore.ts";
import { documentView, emptyPersonaDocument, historyEntry } from "./PersonaViews.ts";

type PersonaFailure =
  | PersonaIntegrityError
  | PersonaStorageError
  | PersonaDocumentTooLargeError
  | PersonaKindNotWritableError
  | PersonaRevisionNotFoundError
  | SqlError;

type PersonaEffect<A> = Effect.Effect<A, PersonaFailure, SqlClient.SqlClient>;

/**
 * @effect-expect-leaking SqlClient
 * Command admission supplies the transaction SqlClient; methods yield it instead of the constructor connection.
 */
export class PersonaDocuments extends Context.Service<
  PersonaDocuments,
  {
    readonly ensurePublicBaseline: () => PersonaEffect<void>;
    readonly readDocument: (
      selector: PersonaDocumentSelector,
    ) => PersonaEffect<PersonaDocumentView>;
    readonly readHistory: (selector: PersonaDocumentSelector) => PersonaEffect<{
      readonly selector: PersonaDocumentSelector;
      readonly entries: ReadonlyArray<PersonaHistoryEntry>;
    }>;
    readonly readBotDocuments: (botId: BotId) => PersonaEffect<PersonaBotDocuments>;
    readonly editAboutMe: (input: {
      readonly expectedRevision: Revision | null;
      readonly content: string;
    }) => PersonaEffect<PersonaDocumentWriteResult>;
    readonly revert: (input: {
      readonly selector: PersonaDocumentSelector;
      readonly expectedRevision: Revision | null;
      readonly targetRevision?: Revision;
    }) => PersonaEffect<PersonaDocumentWriteResult>;
    readonly reset: (input: {
      readonly selector: PersonaDocumentSelector;
      readonly expectedRevision: Revision | null;
    }) => PersonaEffect<PersonaDocumentWriteResult>;
    readonly updateSelfAgreement: (input: {
      readonly botId: BotId;
      readonly expectedRevision: Revision | null;
      readonly change: string;
      readonly sourceRef?: SourceId;
    }) => PersonaEffect<PersonaDocumentWriteResult>;
    readonly updateSelfHabits: (input: {
      readonly botId: BotId;
      readonly expectedRevision: Revision | null;
      readonly change: string;
    }) => PersonaEffect<PersonaDocumentWriteResult>;
    readonly seedInitialAgreement: (
      botId: BotId,
      content: string,
      expectedRevision?: Revision | null,
    ) => PersonaEffect<PersonaDocumentWriteResult>;
    readonly resolveVersionRefs: (botId: BotId) => PersonaEffect<PersonaVersionRefs>;
    readonly readPinned: (
      botId: BotId,
      refs: PersonaVersionRefs,
    ) => PersonaEffect<PersonaBotDocuments>;
    readonly deleteBotPersona: (botId: BotId) => PersonaEffect<PersonaDeleteRetention>;
    readonly gcUnreferencedFiles: () => PersonaEffect<PersonaGcReport>;
  }
>()("t3/exodus/persona/PersonaDocuments") {}

const nextRevision = (expected: Revision | null) => Revision.make((expected ?? 0) + 1);

const assertUserWritable = (selector: PersonaDocumentSelector, operation: "revert" | "reset") =>
  selector.kind === "public_baseline"
    ? Effect.fail(new PersonaKindNotWritableError({ documentKind: selector.kind, operation }))
    : Effect.void;

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const files: PersonaFileContext = { fs, path, root: personaRootFromStateDir(path, stateDir) };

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

  const applyRevision = Effect.fn("PersonaDocuments.applyRevision")(function* (input: {
    readonly selector: PersonaDocumentSelector;
    readonly expectedRevision: Revision | null;
    readonly digest: string;
    readonly byteLength: number;
    readonly charLength: number;
    readonly relativePath: string;
    readonly triggerSource: PersonaTriggerSource;
    readonly sourceRef: SourceId | null;
    readonly createdAt: string;
  }) {
    const owner = ownerFromSelector(input.selector);
    const documentKind = documentKindFromSelector(input.selector);
    const revision = nextRevision(input.expectedRevision);
    const inserted = yield* insertVersion({
      owner,
      documentKind,
      revision,
      digest: input.digest,
      byteLength: input.byteLength,
      charLength: input.charLength,
      relativePath: input.relativePath,
      createdAt: input.createdAt,
      triggerSource: input.triggerSource,
      sourceRef: input.sourceRef,
      previousRevision: input.expectedRevision,
    });
    const switched = yield* casPointer({
      owner,
      documentKind,
      expectedRevision: input.expectedRevision,
      nextRevision: revision,
      updatedAt: input.createdAt,
    });
    if (!switched && inserted) yield* deleteVersion(owner, documentKind, revision);
    const latest = yield* materialize(input.selector);
    return switched
      ? { kind: "committed" as const, document: latest }
      : { kind: "conflict" as const, expectedRevision: input.expectedRevision, latest };
  });

  const commit = Effect.fn("PersonaDocuments.commit")(function* (input: {
    readonly selector: PersonaDocumentSelector;
    readonly expectedRevision: Revision | null;
    readonly content: string;
    readonly triggerSource: PersonaTriggerSource;
    readonly sourceRef: SourceId | null;
  }) {
    const expectedRevision = input.expectedRevision ?? null;
    const body = yield* preparePersonaBody(input.content);
    const owner = ownerFromSelector(input.selector);
    const documentKind = documentKindFromSelector(input.selector);
    const relativePath = blobRelativePath(owner, documentKind, body.digest);
    yield* writePersonaBlob({
      files,
      relativePath,
      content: body.content,
      digest: body.digest,
      documentKind,
    });
    const sql = yield* SqlClient.SqlClient;
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    return yield* sql.withTransaction(
      applyRevision({ ...input, ...body, expectedRevision, relativePath, createdAt }),
    );
  });

  const ensurePublicBaseline = Effect.fn("PersonaDocuments.ensurePublicBaseline")(function* () {
    const existing = yield* readVersion(
      { kind: "product" },
      "public_baseline",
      Revision.make(PUBLIC_BASELINE_REVISION),
    );
    if (existing !== undefined) return;
    yield* commit({
      selector: { kind: "public_baseline" },
      expectedRevision: null,
      content: PUBLIC_BASELINE_CONTENT,
      triggerSource: "product_release",
      sourceRef: null,
    });
  });

  const readDocument = Effect.fn("PersonaDocuments.readDocument")(function* (
    selector: PersonaDocumentSelector,
  ) {
    if (selector.kind === "public_baseline") yield* ensurePublicBaseline();
    return yield* materialize(selector);
  });

  const readHistory = Effect.fn("PersonaDocuments.readHistory")(function* (
    selector: PersonaDocumentSelector,
  ) {
    if (selector.kind === "public_baseline") yield* ensurePublicBaseline();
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

  const readBotDocuments = Effect.fn("PersonaDocuments.readBotDocuments")(function* (botId: BotId) {
    const publicBaseline = yield* readDocument({ kind: "public_baseline" });
    const aboutMe = yield* readDocument({ kind: "about_me" });
    const selfAgreement = yield* readDocument({ kind: "self_agreement", botId });
    const selfHabits = yield* readDocument({ kind: "self_habits", botId });
    return { publicBaseline, aboutMe, selfAgreement, selfHabits };
  });

  const editAboutMe = Effect.fn("PersonaDocuments.editAboutMe")(function* (input: {
    readonly expectedRevision: Revision | null;
    readonly content: string;
  }) {
    return yield* commit({
      selector: { kind: "about_me" },
      expectedRevision: input.expectedRevision,
      content: input.content,
      triggerSource: "user_edit",
      sourceRef: null,
    });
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

  const revert = Effect.fn("PersonaDocuments.revert")(function* (input: {
    readonly selector: PersonaDocumentSelector;
    readonly expectedRevision: Revision | null;
    readonly targetRevision?: Revision;
  }) {
    yield* assertUserWritable(input.selector, "revert");
    const current = yield* readDocument(input.selector);
    const targetRevision = input.targetRevision ?? current.previousRevision;
    if (targetRevision === null) {
      return yield* new PersonaRevisionNotFoundError({
        selector: input.selector,
        revision: null,
      });
    }
    const content = yield* contentAt(input.selector, targetRevision);
    return yield* commit({
      selector: input.selector,
      expectedRevision: input.expectedRevision,
      content,
      triggerSource: "user_revert",
      sourceRef: null,
    });
  });

  const reset = Effect.fn("PersonaDocuments.reset")(function* (input: {
    readonly selector: PersonaDocumentSelector;
    readonly expectedRevision: Revision | null;
  }) {
    yield* assertUserWritable(input.selector, "reset");
    return yield* commit({
      selector: input.selector,
      expectedRevision: input.expectedRevision,
      content: "",
      triggerSource: "user_reset",
      sourceRef: null,
    });
  });

  const updateSelfAgreement = Effect.fn("PersonaDocuments.updateSelfAgreement")(function* (input: {
    readonly botId: BotId;
    readonly expectedRevision: Revision | null;
    readonly change: string;
    readonly sourceRef?: SourceId;
  }) {
    return yield* commit({
      selector: { kind: "self_agreement", botId: input.botId },
      expectedRevision: input.expectedRevision,
      content: input.change,
      triggerSource: "bot_self_agreement",
      sourceRef: input.sourceRef ?? null,
    });
  });

  const updateSelfHabits = Effect.fn("PersonaDocuments.updateSelfHabits")(function* (input: {
    readonly botId: BotId;
    readonly expectedRevision: Revision | null;
    readonly change: string;
  }) {
    return yield* commit({
      selector: { kind: "self_habits", botId: input.botId },
      expectedRevision: input.expectedRevision,
      content: input.change,
      triggerSource: "bot_self_habits",
      sourceRef: null,
    });
  });

  const seedInitialAgreement = Effect.fn("PersonaDocuments.seedInitialAgreement")(function* (
    botId: BotId,
    content: string,
    expectedRevision: Revision | null = null,
  ) {
    return yield* commit({
      selector: { kind: "self_agreement", botId },
      expectedRevision,
      content,
      triggerSource: "seed",
      sourceRef: null,
    });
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

  const resolveVersionRefs = Effect.fn("PersonaDocuments.resolveVersionRefs")(function* (
    botId: BotId,
  ) {
    yield* ensurePublicBaseline();
    return {
      publicBaselineVersion: yield* pointerRevision({ kind: "public_baseline" }),
      aboutMeVersion: yield* pointerRevision({ kind: "about_me" }),
      selfAgreementVersion: yield* pointerRevision({ kind: "self_agreement", botId }),
      selfHabitsVersion: yield* pointerRevision({ kind: "self_habits", botId }),
    };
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

  const deleteBotPersona = Effect.fn("PersonaDocuments.deleteBotPersona")(function* (botId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    const now = DateTime.formatIso(yield* DateTime.now);
    const retention = yield* sql.withTransaction(deleteBotPersonaRows(botId, now));
    yield* sweepUnreferencedFiles(files);
    return retention;
  });

  const gcUnreferencedFiles = Effect.fn("PersonaDocuments.gcUnreferencedFiles")(function* () {
    return yield* sweepUnreferencedFiles(files);
  });

  return PersonaDocuments.of({
    ensurePublicBaseline,
    readDocument,
    readHistory,
    readBotDocuments,
    editAboutMe,
    revert,
    reset,
    updateSelfAgreement,
    updateSelfHabits,
    seedInitialAgreement,
    resolveVersionRefs,
    readPinned,
    deleteBotPersona,
    gcUnreferencedFiles,
  });
});

export const layer = Layer.effect(PersonaDocuments, make);
