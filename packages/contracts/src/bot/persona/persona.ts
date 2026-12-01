import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import { BotId, Revision, SourceId } from "../../protocol/identity/ids.ts";

export const PersonaVersionRefs = Schema.Struct({
  publicBaselineVersion: Schema.NullOr(Revision),
  aboutMeVersion: Schema.NullOr(Revision),
  selfAgreementVersion: Schema.NullOr(Revision),
  selfHabitsVersion: Schema.NullOr(Revision),
});
export type PersonaVersionRefs = typeof PersonaVersionRefs.Type;

/** Hard cap on a persona document body. Writes fail instead of truncating. */
export const PERSONA_DOCUMENT_MAX_BYTES = 65_536;

/**
 * Product-maintained public baseline. The revision is this release constant,
 * not a locally incremented counter, so every dataset materializes the same
 * pointer for the same product content.
 */
export const PUBLIC_BASELINE_REVISION = 2;

export const PUBLIC_BASELINE_CONTENT = `# Public behavioral baseline

Do not claim to have saved or remembered a change until the write tool succeeds.
If a user correction is ambiguous, ask briefly what it refers to.
A one-off request ("not this time") applies only to the current turn.
`;

export const EditAboutMeCommand = "persona.about_me.edit";
export const RevertPersonaDocumentCommand = "persona.revert";
export const ResetPersonaDocumentCommand = "persona.reset";

export const UpdateSelfAgreementToolName = "update_self_agreement";
export const UpdateSelfHabitsToolName = "update_self_habits";
export const PERSONA_SELF_WRITE_TOOL_NAMES = [
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
] as const;
export type PersonaSelfWriteToolName = (typeof PERSONA_SELF_WRITE_TOOL_NAMES)[number];

export type PersonaBearingBindingKind = "bot_main" | "room_member" | "bot_fork";

/** Shared clauses for explicit user long-term agreements (`self_agreement`). */
export const SELF_AGREEMENT_WRITE_TOOL_DESCRIPTION =
  'Record explicit long-term agreements requested by the user. Confirm what an ambiguous reference ("this/that") points to before writing. Only say an agreement is saved after the write succeeds. Do not store one-off requests ("not this time").';

/** Shared clauses for the Bot's autonomous self-identity and habits (`self_habits`). */
export const SELF_HABITS_WRITE_TOOL_DESCRIPTION =
  "Maintain your own self-identity, perspective, and self-formed habits. You may understand, describe, evolve, or redefine yourself freely over time without needing consistency. Only claim a change is saved after the write succeeds.";

export const isPersonaBearingBindingKind = (
  kind: string | undefined,
): kind is PersonaBearingBindingKind =>
  kind === "bot_main" || kind === "room_member" || kind === "bot_fork";

export const isPersonaSelfWriteToolName = (name: string): name is PersonaSelfWriteToolName =>
  name === UpdateSelfAgreementToolName || name === UpdateSelfHabitsToolName;

export const personaSelfWriteCeilingId = (name: PersonaSelfWriteToolName) =>
  `mcp__exodus__${name}` as const;

export const PersonaUserCommands = [
  EditAboutMeCommand,
  RevertPersonaDocumentCommand,
  ResetPersonaDocumentCommand,
] as const;

export const PersonaDocumentKind = Schema.Literals([
  "public_baseline",
  "about_me",
  "self_agreement",
  "self_habits",
]);
export type PersonaDocumentKind = typeof PersonaDocumentKind.Type;

export const PersonaTriggerSource = Schema.Literals([
  "seed",
  "user_edit",
  "bot_self_agreement",
  "bot_self_habits",
  "user_revert",
  "user_reset",
  "product_release",
]);
export type PersonaTriggerSource = typeof PersonaTriggerSource.Type;

export const PersonaIntegrityAnomaly = Schema.Literals(["missing", "tampered", "escaped"]);
export type PersonaIntegrityAnomaly = typeof PersonaIntegrityAnomaly.Type;

export const PersonaIntegrityStatus = Schema.Literal("ok");
export type PersonaIntegrityStatus = typeof PersonaIntegrityStatus.Type;

export const PersonaOwner = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("product") }),
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("bot"), botId: BotId }),
]);
export type PersonaOwner = typeof PersonaOwner.Type;

export const PersonaDocumentSelector = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("public_baseline") }),
  Schema.Struct({ kind: Schema.Literal("about_me") }),
  Schema.Struct({ kind: Schema.Literal("self_agreement"), botId: BotId }),
  Schema.Struct({ kind: Schema.Literal("self_habits"), botId: BotId }),
]);
export type PersonaDocumentSelector = typeof PersonaDocumentSelector.Type;

export const PersonaDocumentView = Schema.Struct({
  selector: PersonaDocumentSelector,
  revision: Schema.NullOr(Revision),
  content: Schema.String,
  digest: Schema.NullOr(TrimmedNonEmptyString),
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  charLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  updatedAt: Schema.NullOr(IsoDateTime),
  triggerSource: Schema.NullOr(PersonaTriggerSource),
  sourceRef: Schema.NullOr(SourceId),
  previousRevision: Schema.NullOr(Revision),
  integrity: PersonaIntegrityStatus,
});
export type PersonaDocumentView = typeof PersonaDocumentView.Type;

export const PersonaHistoryEntry = Schema.Struct({
  revision: Revision,
  createdAt: IsoDateTime,
  triggerSource: PersonaTriggerSource,
  sourceRef: Schema.NullOr(SourceId),
  previousRevision: Schema.NullOr(Revision),
  digest: TrimmedNonEmptyString,
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  charLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  content: Schema.optionalKey(Schema.String),
});
export type PersonaHistoryEntry = typeof PersonaHistoryEntry.Type;

export const PersonaWriteCommitted = Schema.Struct({
  kind: Schema.Literal("committed"),
  document: PersonaDocumentView,
});
export type PersonaWriteCommitted = typeof PersonaWriteCommitted.Type;

export const PersonaWriteConflict = Schema.Struct({
  kind: Schema.Literal("conflict"),
  expectedRevision: Schema.NullOr(Revision),
  latest: PersonaDocumentView,
});
export type PersonaWriteConflict = typeof PersonaWriteConflict.Type;

export const PersonaDocumentWriteResult = Schema.Union([
  PersonaWriteCommitted,
  PersonaWriteConflict,
]);
export type PersonaDocumentWriteResult = typeof PersonaDocumentWriteResult.Type;

export const PersonaMutationReceipt = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("committed"),
    selector: PersonaDocumentSelector,
    revision: Revision,
  }),
  Schema.Struct({
    kind: Schema.Literal("conflict"),
    selector: PersonaDocumentSelector,
    expectedRevision: Schema.NullOr(Revision),
    actualRevision: Schema.NullOr(Revision),
  }),
]);
export type PersonaMutationReceipt = typeof PersonaMutationReceipt.Type;

export const PersonaBotDocuments = Schema.Struct({
  publicBaseline: PersonaDocumentView,
  aboutMe: PersonaDocumentView,
  selfAgreement: PersonaDocumentView,
  selfHabits: PersonaDocumentView,
});
export type PersonaBotDocuments = typeof PersonaBotDocuments.Type;

export const PersonaDeleteRetention = Schema.Struct({
  kind: Schema.Literals(["deleted", "retained"]),
  botId: BotId,
  retainedAgreementRevisions: Schema.Array(Revision),
  retainedHabitsRevisions: Schema.Array(Revision),
});
export type PersonaDeleteRetention = typeof PersonaDeleteRetention.Type;

export const PersonaGcReport = Schema.Struct({
  removed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type PersonaGcReport = typeof PersonaGcReport.Type;

export const EditAboutMePayload = strictCommandStruct({
  expectedRevision: Schema.NullOr(Revision),
  content: Schema.String,
});
export type EditAboutMePayload = typeof EditAboutMePayload.Type;

export const RevertPersonaDocumentPayload = strictCommandStruct({
  selector: PersonaDocumentSelector,
  expectedRevision: Schema.NullOr(Revision),
  targetRevision: Schema.optionalKey(Revision),
});
export type RevertPersonaDocumentPayload = typeof RevertPersonaDocumentPayload.Type;

export const ResetPersonaDocumentPayload = strictCommandStruct({
  selector: PersonaDocumentSelector,
  expectedRevision: Schema.NullOr(Revision),
});
export type ResetPersonaDocumentPayload = typeof ResetPersonaDocumentPayload.Type;

export const PersonaCommandDescriptors = {
  [EditAboutMeCommand]: defineCommandDescriptor({
    command: EditAboutMeCommand,
    precondition: {},
    payload: EditAboutMePayload,
    result: PersonaMutationReceipt,
  }),
  [RevertPersonaDocumentCommand]: defineCommandDescriptor({
    command: RevertPersonaDocumentCommand,
    precondition: {},
    payload: RevertPersonaDocumentPayload,
    result: PersonaMutationReceipt,
  }),
  [ResetPersonaDocumentCommand]: defineCommandDescriptor({
    command: ResetPersonaDocumentCommand,
    precondition: {},
    payload: ResetPersonaDocumentPayload,
    result: PersonaMutationReceipt,
  }),
} as const;

export const PersonaCommand = Schema.Union([
  makeCommandEnvelopeSchema(PersonaCommandDescriptors[EditAboutMeCommand]),
  makeCommandEnvelopeSchema(PersonaCommandDescriptors[RevertPersonaDocumentCommand]),
  makeCommandEnvelopeSchema(PersonaCommandDescriptors[ResetPersonaDocumentCommand]),
]);
export type PersonaCommand = typeof PersonaCommand.Type;

export const PersonaCurrentQueryRequest = Schema.Union([
  Schema.Struct({ selector: PersonaDocumentSelector }),
  Schema.Struct({ botId: BotId }),
]);
export type PersonaCurrentQueryRequest = typeof PersonaCurrentQueryRequest.Type;

export const PersonaCurrentQueryResponse = Schema.Union([PersonaDocumentView, PersonaBotDocuments]);
export type PersonaCurrentQueryResponse = typeof PersonaCurrentQueryResponse.Type;

export const PersonaHistoryQueryRequest = Schema.Struct({
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  beforeRevision: Schema.optionalKey(Revision),
  includeContent: Schema.optionalKey(Schema.Boolean),
  selector: PersonaDocumentSelector,
});
export type PersonaHistoryQueryRequest = typeof PersonaHistoryQueryRequest.Type;

export const PersonaHistoryQueryResponse = Schema.Struct({
  selector: PersonaDocumentSelector,
  entries: Schema.Array(PersonaHistoryEntry),
  hasMore: Schema.optionalKey(Schema.Boolean),
  nextBeforeRevision: Schema.optionalKey(Revision),
});
export type PersonaHistoryQueryResponse = typeof PersonaHistoryQueryResponse.Type;

export class PersonaIntegrityError extends Schema.TaggedError<
  PersonaIntegrityError,
  { readonly brand: unique symbol }
>()("PersonaIntegrityError", {
  anomaly: PersonaIntegrityAnomaly,
  documentKind: PersonaDocumentKind,
  revision: Schema.NullOr(Revision),
}) {
  override get message(): string {
    return `Persona document failed integrity verification (${this.anomaly}).`;
  }
}

export class PersonaDocumentTooLargeError extends Schema.TaggedError<
  PersonaDocumentTooLargeError,
  { readonly brand: unique symbol }
>()("PersonaDocumentTooLargeError", {
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  maxBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
}) {
  override get message(): string {
    return `Persona document exceeds the maximum size of ${this.maxBytes} bytes.`;
  }
}

export class PersonaKindNotWritableError extends Schema.TaggedError<
  PersonaKindNotWritableError,
  { readonly brand: unique symbol }
>()("PersonaKindNotWritableError", {
  documentKind: PersonaDocumentKind,
  operation: Schema.Literals(["edit", "revert", "reset", "seed", "self_write"]),
}) {
  override get message(): string {
    return `Persona document '${this.documentKind}' cannot be written with '${this.operation}'.`;
  }
}

export const ownerFromSelector = (selector: PersonaDocumentSelector): PersonaOwner => {
  switch (selector.kind) {
    case "public_baseline":
      return { kind: "product" };
    case "about_me":
      return { kind: "user" };
    case "self_agreement":
    case "self_habits":
      return { kind: "bot", botId: selector.botId };
  }
};

export const documentKindFromSelector = (selector: PersonaDocumentSelector): PersonaDocumentKind =>
  selector.kind;

export const emptyPersonaDocument = (selector: PersonaDocumentSelector): PersonaDocumentView => ({
  selector,
  revision: null,
  content: "",
  digest: null,
  byteLength: 0,
  charLength: 0,
  updatedAt: null,
  triggerSource: null,
  sourceRef: null,
  previousRevision: null,
  integrity: "ok",
});

export const personaVersionRefsFromDocuments = (
  documents: PersonaBotDocuments,
): PersonaVersionRefs => ({
  publicBaselineVersion: documents.publicBaseline.revision,
  aboutMeVersion: documents.aboutMe.revision,
  selfAgreementVersion: documents.selfAgreement.revision,
  selfHabitsVersion: documents.selfHabits.revision,
});
