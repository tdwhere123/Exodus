import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { type PersonaVersionRefs } from "./execution.ts";
import { BotId, Revision, SourceId } from "./ids.ts";

/** Hard cap on a persona document body. Writes fail instead of truncating. */
export const PERSONA_DOCUMENT_MAX_BYTES = 65_536;

/**
 * Product-maintained public baseline. The revision is this release constant,
 * not a locally incremented counter, so every dataset materializes the same
 * pointer for the same product content.
 */
export const PUBLIC_BASELINE_REVISION = 1;

export const PUBLIC_BASELINE_CONTENT = `# Public behavioral baseline

You are a persistent personal Bot for a single human user. Stay in character.
Follow the user's current explicit request and long-term agreements over habits.
Write only lasting behavior and relationship habits into self-agreement and self-habits.
Do not claim to have remembered something until that write succeeds.
If a correction such as "don't do that" is unclear, ask once what it refers to.
A request to skip something "this time" applies only to the current turn.
`;

export const EditAboutMeCommand = "persona.about_me.edit";
export const RevertPersonaDocumentCommand = "persona.revert";
export const ResetPersonaDocumentCommand = "persona.reset";
export const ReadPersonaDocumentsCommand = "persona.read";
export const ReadPersonaHistoryCommand = "persona.history";
export const UpdateSelfAgreementCommand = "persona.self_agreement.update";
export const UpdateSelfHabitsCommand = "persona.self_habits.update";
export const SeedSelfAgreementCommand = "persona.self_agreement.seed";

export const UpdateSelfAgreementToolName = "update_self_agreement";
export const UpdateSelfHabitsToolName = "update_self_habits";
export const PERSONA_SELF_WRITE_TOOL_NAMES = [
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
] as const;
export type PersonaSelfWriteToolName = (typeof PERSONA_SELF_WRITE_TOOL_NAMES)[number];

export type PersonaBearingBindingKind = "bot_main" | "room_member" | "bot_fork";

/** Shared clauses every Bot self-write tool description must state. */
export const PERSONA_SELF_WRITE_TOOL_DESCRIPTION =
  'Write only long-term behavior and collaboration habits. Confirm what "this/that" refers to before writing. Reply that it has been remembered only after the save succeeds. Do not write one-off requests ("not this time").';

export const isPersonaBearingBindingKind = (
  kind: string | undefined,
): kind is PersonaBearingBindingKind =>
  kind === "bot_main" || kind === "room_member" || kind === "bot_fork";

export const isPersonaSelfWriteToolName = (name: string): name is PersonaSelfWriteToolName =>
  name === UpdateSelfAgreementToolName || name === UpdateSelfHabitsToolName;

export const personaSelfWriteCeilingId = (name: PersonaSelfWriteToolName) =>
  `mcp__t3-code__${name}` as const;

export const PersonaUserCommands = [
  EditAboutMeCommand,
  RevertPersonaDocumentCommand,
  ResetPersonaDocumentCommand,
  ReadPersonaDocumentsCommand,
  ReadPersonaHistoryCommand,
] as const;

export const PersonaBotCommands = [
  UpdateSelfAgreementCommand,
  UpdateSelfHabitsCommand,
  SeedSelfAgreementCommand,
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

export const PersonaActor = Schema.Struct({
  kind: Schema.Literals(["user", "bot", "system"]),
});
export type PersonaActor = typeof PersonaActor.Type;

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
  content: Schema.String,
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

export const EditAboutMePayload = Schema.Struct({
  actor: PersonaActor,
  expectedRevision: Schema.NullOr(Revision),
  content: Schema.String,
});
export type EditAboutMePayload = typeof EditAboutMePayload.Type;

export const RevertPersonaDocumentPayload = Schema.Struct({
  actor: PersonaActor,
  selector: PersonaDocumentSelector,
  expectedRevision: Schema.NullOr(Revision),
  targetRevision: Schema.optionalKey(Revision),
});
export type RevertPersonaDocumentPayload = typeof RevertPersonaDocumentPayload.Type;

export const ResetPersonaDocumentPayload = Schema.Struct({
  actor: PersonaActor,
  selector: PersonaDocumentSelector,
  expectedRevision: Schema.NullOr(Revision),
});
export type ResetPersonaDocumentPayload = typeof ResetPersonaDocumentPayload.Type;

export const ReadPersonaDocumentsPayload = Schema.Struct({
  actor: PersonaActor,
  botId: Schema.optionalKey(BotId),
  selector: Schema.optionalKey(PersonaDocumentSelector),
});
export type ReadPersonaDocumentsPayload = typeof ReadPersonaDocumentsPayload.Type;

export const ReadPersonaHistoryPayload = Schema.Struct({
  actor: PersonaActor,
  selector: PersonaDocumentSelector,
});
export type ReadPersonaHistoryPayload = typeof ReadPersonaHistoryPayload.Type;

export const UpdateSelfAgreementPayload = Schema.Struct({
  actor: PersonaActor,
  botId: BotId,
  expectedRevision: Schema.NullOr(Revision),
  change: Schema.String,
  sourceRef: Schema.optionalKey(SourceId),
});
export type UpdateSelfAgreementPayload = typeof UpdateSelfAgreementPayload.Type;

export const UpdateSelfHabitsPayload = Schema.Struct({
  actor: PersonaActor,
  botId: BotId,
  expectedRevision: Schema.NullOr(Revision),
  change: Schema.String,
});
export type UpdateSelfHabitsPayload = typeof UpdateSelfHabitsPayload.Type;

export const SeedSelfAgreementPayload = Schema.Struct({
  actor: PersonaActor,
  botId: BotId,
  content: Schema.String,
  expectedRevision: Schema.optionalKey(Schema.NullOr(Revision)),
});
export type SeedSelfAgreementPayload = typeof SeedSelfAgreementPayload.Type;

export const PersonaCurrentQueryRequest = Schema.Struct({
  botId: Schema.optionalKey(BotId),
  selector: Schema.optionalKey(PersonaDocumentSelector),
});
export type PersonaCurrentQueryRequest = typeof PersonaCurrentQueryRequest.Type;

export const PersonaCurrentQueryResponse = Schema.Union([PersonaDocumentView, PersonaBotDocuments]);
export type PersonaCurrentQueryResponse = typeof PersonaCurrentQueryResponse.Type;

export const PersonaHistoryQueryRequest = Schema.Struct({
  selector: PersonaDocumentSelector,
});
export type PersonaHistoryQueryRequest = typeof PersonaHistoryQueryRequest.Type;

export const PersonaHistoryQueryResponse = Schema.Struct({
  selector: PersonaDocumentSelector,
  entries: Schema.Array(PersonaHistoryEntry),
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
