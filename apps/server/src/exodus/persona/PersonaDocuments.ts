import type {
  BotId,
  PersonaBotDocuments,
  PersonaDeleteRetention,
  PersonaDocumentSelector,
  PersonaDocumentTooLargeError,
  PersonaDocumentView,
  PersonaDocumentWriteResult,
  PersonaGcReport,
  PersonaHistoryEntry,
  PersonaIntegrityError,
  PersonaKindNotWritableError,
  PersonaVersionRefs,
  Revision,
  SourceId,
} from "@t3tools/contracts/exodus";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as ServerConfig from "../../config.ts";
import {
  personaRootFromStateDir,
  type PersonaFileContext,
  type PersonaRevisionNotFoundError,
  PersonaStorageError,
} from "./PersonaFiles.ts";
import { deleteBotPersonaRows, sweepUnreferencedFiles } from "./PersonaGc.ts";
import { personaReads } from "./PersonaReads.ts";
import { personaMutations } from "./PersonaMutations.ts";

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
      expectedRevision: null,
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

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const files: PersonaFileContext = { fs, path, root: personaRootFromStateDir(path, stateDir) };

  const reads = personaReads(files);
  const mutations = personaMutations(files, reads);
  const { ensurePublicBaseline } = mutations;
  const { materialize, pointerRevision, readPinned } = reads;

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
    return yield* reads.readHistory(selector);
  });

  const readBotDocuments = Effect.fn("PersonaDocuments.readBotDocuments")(function* (botId: BotId) {
    const publicBaseline = yield* readDocument({ kind: "public_baseline" });
    const aboutMe = yield* readDocument({ kind: "about_me" });
    const selfAgreement = yield* readDocument({ kind: "self_agreement", botId });
    const selfHabits = yield* readDocument({ kind: "self_habits", botId });
    return { publicBaseline, aboutMe, selfAgreement, selfHabits };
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

  const reclamationConnection = Effect.fn("PersonaDocuments.reclamationConnection")(function* () {
    const sql = yield* SqlClient.SqlClient;
    if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) {
      return yield* new PersonaStorageError({
        operation: "remove",
        cause: "Persona reclamation requires its own committed transaction.",
      });
    }
    return sql;
  });

  const deleteBotPersona = Effect.fn("PersonaDocuments.deleteBotPersona")(function* (botId: BotId) {
    const sql = yield* reclamationConnection();
    const now = DateTime.formatIso(yield* DateTime.now);
    const retention = yield* sql.withTransaction(deleteBotPersonaRows(botId, now));
    yield* sql.withTransaction(sweepUnreferencedFiles(files, botId));
    return retention;
  });

  const gcUnreferencedFiles = Effect.fn("PersonaDocuments.gcUnreferencedFiles")(function* () {
    const sql = yield* reclamationConnection();
    return yield* sql.withTransaction(sweepUnreferencedFiles(files));
  });

  return PersonaDocuments.of({
    ...mutations,
    readDocument,
    readHistory,
    readBotDocuments,
    resolveVersionRefs,
    readPinned,
    deleteBotPersona,
    gcUnreferencedFiles,
  });
});

export const layer = Layer.effect(PersonaDocuments, make);
