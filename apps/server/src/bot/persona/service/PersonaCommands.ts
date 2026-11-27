import {
  EditAboutMeCommand,
  EditAboutMePayload,
  ResetPersonaDocumentCommand,
  ResetPersonaDocumentPayload,
  RevertPersonaDocumentCommand,
  RevertPersonaDocumentPayload,
  type PersonaDocumentWriteResult,
  type PersonaMutationReceipt,
  type PersonaDocumentTooLargeError,
  type PersonaIntegrityError,
  type PersonaKindNotWritableError,
} from "@exodus/contracts/bot";
import type {
  CommandEnvelope,
  CommandReceipt,
  CommandError,
} from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";

import type { CommandWrite } from "../../../execution/binding/CommandAdmission.ts";
import type { PersonaDocuments } from "../storage/PersonaDocuments.ts";
import type { PersonaRevisionNotFoundError, PersonaStorageError } from "../storage/PersonaFiles.ts";

export type PersonaCommandTag =
  | typeof EditAboutMeCommand
  | typeof RevertPersonaDocumentCommand
  | typeof ResetPersonaDocumentCommand;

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
const toPersonaAdmissionWrite = (result: PersonaDocumentWriteResult) => {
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

const applyEditAboutMe = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.editAboutMe")(function* (
    envelope: CommandEnvelope<typeof EditAboutMeCommand>,
  ) {
    const payload = yield* decodeEdit(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    return toPersonaAdmissionWrite(
      yield* documents
        .editAboutMe({
          expectedRevision: payload.expectedRevision,
          content: payload.content,
        })
        .pipe(translatePersonaError),
    );
  });

const applyRevertDocument = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.revert")(function* (
    envelope: CommandEnvelope<typeof RevertPersonaDocumentCommand>,
  ) {
    const payload = yield* decodeRevert(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    return toPersonaAdmissionWrite(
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

const applyResetDocument = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.reset")(function* (
    envelope: CommandEnvelope<typeof ResetPersonaDocumentCommand>,
  ) {
    const payload = yield* decodeReset(envelope.payload).pipe(
      Effect.mapError(() => unavailableError),
    );
    return toPersonaAdmissionWrite(
      yield* documents
        .reset({ selector: payload.selector, expectedRevision: payload.expectedRevision })
        .pipe(translatePersonaError),
    );
  });

export function buildPersonaCommandWrite<K extends PersonaCommandTag>(
  documents: PersonaDocuments["Service"],
  envelope: CommandEnvelope<K>,
): CommandWrite<K>;
export function buildPersonaCommandWrite(
  documents: PersonaDocuments["Service"],
  envelope: CommandEnvelope<PersonaCommandTag>,
): CommandWrite<PersonaCommandTag> {
  switch (envelope.command) {
    case EditAboutMeCommand:
      return applyEditAboutMe(documents)(envelope);
    case RevertPersonaDocumentCommand:
      return applyRevertDocument(documents)(envelope);
    case ResetPersonaDocumentCommand:
      return applyResetDocument(documents)(envelope);
  }
}

const decodeEditAboutMePayloadOption = Schema.decodeUnknownOption(EditAboutMePayload);
const decodeResetPersonaDocumentPayloadOption = Schema.decodeUnknownOption(
  ResetPersonaDocumentPayload,
);

const preparePersonaCommandImpl = (documents: PersonaDocuments["Service"]) =>
  Effect.fn("PersonaCommands.prepare")(function* (
    envelope: CommandEnvelope<PersonaCommandTag>,
    commit: Effect.Effect<CommandReceipt<PersonaCommandTag>, CommandError>,
  ) {
    if (envelope.command === EditAboutMeCommand) {
      const payload = decodeEditAboutMePayloadOption(envelope.payload);
      if (Option.isSome(payload)) {
        return yield* documents
          .withStagedBlobs(
            [{ selector: { kind: "about_me" }, content: payload.value.content }],
            commit,
          )
          .pipe(Effect.catchTags({ PersonaStorageError: () => Effect.fail(faultError) }));
      }
    }
    if (envelope.command === ResetPersonaDocumentCommand) {
      const payload = decodeResetPersonaDocumentPayloadOption(envelope.payload);
      if (Option.isSome(payload) && payload.value.selector.kind !== "public_baseline") {
        return yield* documents
          .withStagedBlobs([{ selector: payload.value.selector, content: "" }], commit)
          .pipe(Effect.catchTags({ PersonaStorageError: () => Effect.fail(faultError) }));
      }
    }
    return yield* commit;
  });

export const preparePersonaCommand =
  (documents: PersonaDocuments["Service"]) =>
  <K extends PersonaCommandTag>(
    envelope: CommandEnvelope<K>,
    commit: Effect.Effect<CommandReceipt<K>, CommandError>,
  ): Effect.Effect<CommandReceipt<K>, CommandError, SqlClient.SqlClient> =>
    preparePersonaCommandImpl(documents)(envelope, commit).pipe(
      Effect.map((receipt) => receipt as CommandReceipt<K>),
    );
