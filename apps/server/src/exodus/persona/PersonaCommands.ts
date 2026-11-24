import {
  EditAboutMeCommand,
  EditAboutMePayload,
  ReadPersonaDocumentsCommand,
  ReadPersonaDocumentsPayload,
  ReadPersonaHistoryCommand,
  ReadPersonaHistoryPayload,
  ResetPersonaDocumentCommand,
  ResetPersonaDocumentPayload,
  RevertPersonaDocumentCommand,
  RevertPersonaDocumentPayload,
  SeedSelfAgreementCommand,
  SeedSelfAgreementPayload,
  UpdateSelfAgreementCommand,
  UpdateSelfAgreementPayload,
  UpdateSelfHabitsCommand,
  UpdateSelfHabitsPayload,
  type CommandEnvelope,
  type PersonaActor,
  type PersonaDocumentTooLargeError,
  type PersonaIntegrityError,
  type PersonaKindNotWritableError,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";

import { CommandAdmission } from "../admission/CommandAdmission.ts";
import type { PersonaDocuments } from "./PersonaDocuments.ts";
import type { PersonaRevisionNotFoundError, PersonaStorageError } from "./PersonaFiles.ts";

type PersonaWrite = Parameters<CommandAdmission["Service"]["admit"]>[1];

const decodeEdit = Schema.decodeUnknownEffect(EditAboutMePayload);
const decodeRevert = Schema.decodeUnknownEffect(RevertPersonaDocumentPayload);
const decodeReset = Schema.decodeUnknownEffect(ResetPersonaDocumentPayload);
const decodeRead = Schema.decodeUnknownEffect(ReadPersonaDocumentsPayload);
const decodeHistory = Schema.decodeUnknownEffect(ReadPersonaHistoryPayload);
const decodeAgreement = Schema.decodeUnknownEffect(UpdateSelfAgreementPayload);
const decodeHabits = Schema.decodeUnknownEffect(UpdateSelfHabitsPayload);
const decodeSeed = Schema.decodeUnknownEffect(SeedSelfAgreementPayload);

const unavailableError = { _tag: "configuration_unavailable" as const };
const deniedError = { _tag: "permission_denied" as const };
const faultError = { _tag: "internal_fault" as const };
const invalidatedError = { _tag: "target_invalidated" as const };

type PersonaServiceError =
  | PersonaIntegrityError
  | PersonaStorageError
  | PersonaDocumentTooLargeError
  | PersonaKindNotWritableError
  | PersonaRevisionNotFoundError
  | SqlError;

type TranslatedError =
  | { readonly _tag: "internal_fault" }
  | { readonly _tag: "configuration_unavailable" }
  | { readonly _tag: "permission_denied" }
  | { readonly _tag: "target_invalidated" }
  | SqlError;

const translatePersonaError = <A, R>(
  effect: Effect.Effect<A, PersonaServiceError, R>,
): Effect.Effect<A, TranslatedError, R> =>
  effect.pipe(
    Effect.catchTags({
      PersonaIntegrityError: () => Effect.fail(faultError),
      PersonaStorageError: () => Effect.fail(faultError),
      PersonaDocumentTooLargeError: () => Effect.fail(unavailableError),
      PersonaKindNotWritableError: () => Effect.fail(deniedError),
      PersonaRevisionNotFoundError: () => Effect.fail(invalidatedError),
    }),
  );

const requireActor = Effect.fn("PersonaCommands.requireActor")(function* (
  actor: PersonaActor,
  kind: PersonaActor["kind"],
) {
  if (actor.kind !== kind) return yield* Effect.fail(deniedError);
});

const succeed = (value: CommandEnvelope["payload"]) => ({
  value,
  changes: [] as const,
  effects: [] as const,
});

const editAboutMe = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.editAboutMe")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodeEdit(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    yield* requireActor(payload.actor, "user");
    return succeed(
      yield* documents
        .editAboutMe({
          expectedRevision: payload.expectedRevision,
          content: payload.content,
        })
        .pipe(translatePersonaError),
    );
  });

const revertDocument = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.revert")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodeRevert(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    yield* requireActor(payload.actor, "user");
    return succeed(
      yield* documents
        .revert({
          selector: payload.selector,
          expectedRevision: payload.expectedRevision,
          ...(payload.targetRevision === undefined
            ? {}
            : { targetRevision: payload.targetRevision }),
        })
        .pipe(translatePersonaError),
    );
  });

const resetDocument = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.reset")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodeReset(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    yield* requireActor(payload.actor, "user");
    return succeed(
      yield* documents
        .reset({ selector: payload.selector, expectedRevision: payload.expectedRevision })
        .pipe(translatePersonaError),
    );
  });

const readDocuments = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.read")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodeRead(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    yield* requireActor(payload.actor, "user");
    if (payload.selector !== undefined) {
      return succeed(yield* documents.readDocument(payload.selector).pipe(translatePersonaError));
    }
    if (payload.botId !== undefined) {
      return succeed(yield* documents.readBotDocuments(payload.botId).pipe(translatePersonaError));
    }
    return yield* Effect.fail(unavailableError);
  });

const readHistory = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.history")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodeHistory(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    yield* requireActor(payload.actor, "user");
    return succeed(yield* documents.readHistory(payload.selector).pipe(translatePersonaError));
  });

const updateSelfAgreement = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.updateSelfAgreement")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodeAgreement(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    yield* requireActor(payload.actor, "bot");
    return succeed(
      yield* documents
        .updateSelfAgreement({
          botId: payload.botId,
          expectedRevision: payload.expectedRevision,
          change: payload.change,
          ...(payload.sourceRef === undefined ? {} : { sourceRef: payload.sourceRef }),
        })
        .pipe(translatePersonaError),
    );
  });

const updateSelfHabits = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.updateSelfHabits")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodeHabits(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    yield* requireActor(payload.actor, "bot");
    return succeed(
      yield* documents
        .updateSelfHabits({
          botId: payload.botId,
          expectedRevision: payload.expectedRevision,
          change: payload.change,
        })
        .pipe(translatePersonaError),
    );
  });

const seedSelfAgreement = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.seed")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodeSeed(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    if (payload.actor.kind === "bot") return yield* Effect.fail(deniedError);
    return succeed(
      yield* documents
        .seedInitialAgreement(payload.botId, payload.content, payload.expectedRevision ?? null)
        .pipe(translatePersonaError),
    );
  });

export const makePersonaCommandHandlers = (
  documents: PersonaDocuments["Service"],
): ReadonlyMap<string, (envelope: CommandEnvelope) => PersonaWrite> =>
  new Map([
    [EditAboutMeCommand, editAboutMe(documents)],
    [RevertPersonaDocumentCommand, revertDocument(documents)],
    [ResetPersonaDocumentCommand, resetDocument(documents)],
    [ReadPersonaDocumentsCommand, readDocuments(documents)],
    [ReadPersonaHistoryCommand, readHistory(documents)],
    [UpdateSelfAgreementCommand, updateSelfAgreement(documents)],
    [UpdateSelfHabitsCommand, updateSelfHabits(documents)],
    [SeedSelfAgreementCommand, seedSelfAgreement(documents)],
  ]) as ReadonlyMap<string, (envelope: CommandEnvelope) => PersonaWrite>;
