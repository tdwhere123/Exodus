import {
  EditAboutMeCommand,
  EditAboutMePayload,
  ResetPersonaDocumentCommand,
  ResetPersonaDocumentPayload,
  RevertPersonaDocumentCommand,
  RevertPersonaDocumentPayload,
  type CommandEnvelope,
  type PersonaDocumentWriteResult,
  type PersonaMutationReceipt,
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
  | PersonaIntegrityError
  | PersonaDocumentTooLargeError
  | SqlError;

const translatePersonaError = <A, R>(
  effect: Effect.Effect<A, PersonaServiceError, R>,
): Effect.Effect<A, TranslatedError, R> =>
  effect.pipe(
    Effect.catchTags({
      PersonaStorageError: () => Effect.fail(faultError),
      PersonaKindNotWritableError: () => Effect.fail(deniedError),
      PersonaRevisionNotFoundError: () => Effect.fail(invalidatedError),
    }),
  );

// The authenticated command boundary owns user identity. Public payloads only carry edit data.
const succeed = (result: PersonaDocumentWriteResult) => {
  const value: PersonaMutationReceipt =
    result.kind === "committed"
      ? {
          kind: "committed",
          selector: result.document.selector,
          revision: result.document.revision!,
        }
      : {
          kind: "conflict",
          selector: result.latest.selector,
          expectedRevision: result.expectedRevision,
          actualRevision: result.latest.revision,
        };
  return { value, changes: [] as const, effects: [] as const };
};

const editAboutMe = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.editAboutMe")(function* (envelope: CommandEnvelope) {
    const payload = yield* decodeEdit(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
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
    return succeed(
      yield* documents
        .reset({ selector: payload.selector, expectedRevision: payload.expectedRevision })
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
  ]);
