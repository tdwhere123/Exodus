import {
  emptyPersonaDocument,
  personaVersionRefsFromDocuments,
  type PersonaBotDocuments,
  type PersonaDocumentView,
  type PersonaDocumentWriteResult,
} from "@t3tools/contracts/exodus";

export { emptyPersonaDocument, personaVersionRefsFromDocuments };

export const isPersonaWriteConflict = (
  result: PersonaDocumentWriteResult,
): result is Extract<PersonaDocumentWriteResult, { kind: "conflict" }> =>
  result.kind === "conflict";

export const committedPersonaDocument = (
  result: PersonaDocumentWriteResult,
): PersonaDocumentView | undefined => (result.kind === "committed" ? result.document : undefined);

export const currentPersonaDocument = (
  documents: PersonaBotDocuments,
  kind: "publicBaseline" | "aboutMe" | "selfAgreement" | "selfHabits",
): PersonaDocumentView => documents[kind];
