import type { BotId, Revision, SourceId } from "@exodus/contracts/protocol/identity";
import type {
  PersonaBotDocuments,
  PersonaDeleteRetention,
  PersonaDocumentSelector,
  PersonaDocumentTooLargeError,
  PersonaDocumentView,
  PersonaDocumentWriteResult,
  PersonaGcReport,
  PersonaHistoryQueryRequest,
  PersonaHistoryQueryResponse,
  PersonaIntegrityError,
  PersonaKindNotWritableError,
} from "@exodus/contracts/bot";
import type { PersonaVersionRefs } from "@exodus/contracts/execution";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import {
  personaRootFromStateDir,
  type PersonaFileContext,
  type PersonaRevisionNotFoundError,
  PersonaStorageError,
} from "./PersonaFiles.ts";
import { deleteBotPersonaRows, sweepUnreferencedFiles } from "../service/PersonaGc.ts";
import { publicationGuard } from "../service/PersonaPublication.ts";
import { personaReads } from "./PersonaReads.ts";
import { personaMutations } from "../service/PersonaMutations.ts";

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
    readonly withStagedBlobs: ReturnType<typeof personaMutations>["withStagedBlobs"];
    readonly ensurePublicBaseline: () => PersonaEffect<void>;
    readonly readDocument: (
      selector: PersonaDocumentSelector,
    ) => PersonaEffect<PersonaDocumentView>;
    readonly readHistory: (
      selector: PersonaDocumentSelector,
      page?: Omit<PersonaHistoryQueryRequest, "selector">,
    ) => PersonaEffect<PersonaHistoryQueryResponse>;
    readonly readRevision: (
      selector: PersonaDocumentSelector,
      revision: Revision,
    ) => PersonaEffect<string>;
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
    readonly seedInitialSelfHabits: (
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
>()("@exodus/server/bot/persona/storage/PersonaDocuments") {}

const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const files: PersonaFileContext = {
    path,
    root: personaRootFromStateDir(path, stateDir),
    architecture: yield* HostProcess.Architecture,
  };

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
    page?: Omit<PersonaHistoryQueryRequest, "selector">,
  ) {
    if (selector.kind === "public_baseline") yield* ensurePublicBaseline();
    return yield* reads.readHistory(selector, page);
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
    return yield* publicationGuard.withPermits(1)(
      Effect.gen(function* () {
        const retention = yield* sql.withTransaction(deleteBotPersonaRows(botId, now));
        yield* sweepUnreferencedFiles(files, botId);
        return retention;
      }),
    );
  });

  const gcUnreferencedFiles = Effect.fn("PersonaDocuments.gcUnreferencedFiles")(function* () {
    yield* reclamationConnection();
    return yield* publicationGuard.withPermits(1)(sweepUnreferencedFiles(files));
  });

  return PersonaDocuments.of({
    ...mutations,
    readDocument,
    readHistory,
    readRevision: reads.contentAt,
    readBotDocuments,
    resolveVersionRefs,
    readPinned,
    deleteBotPersona,
    gcUnreferencedFiles,
  });
});

const initialize = Effect.fn("PersonaDocuments.initialize")(function* (
  documents: PersonaDocuments["Service"],
) {
  yield* documents.gcUnreferencedFiles();
  yield* documents.ensurePublicBaseline();
  return documents;
});

export const layer = Layer.effect(
  PersonaDocuments,
  Effect.gen(function* () {
    const documents = yield* make;
    const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
    return Option.isSome(sql)
      ? yield* initialize(documents).pipe(Effect.provideService(SqlClient.SqlClient, sql.value))
      : documents;
  }),
);

/** Startup runs after schema migration and before accepting execution snapshots. */
export const initializedLayer = Layer.effect(
  PersonaDocuments,
  make.pipe(Effect.flatMap(initialize)),
);
