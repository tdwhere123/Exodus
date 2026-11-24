import {
  emptyPersonaDocument,
  personaVersionRefsFromDocuments,
  type PersonaBotDocuments,
  type PersonaDocumentView,
  type PersonaMutationReceipt,
} from "@t3tools/contracts/exodus";

export { emptyPersonaDocument, personaVersionRefsFromDocuments };

export const isPersonaWriteConflict = (
  result: PersonaMutationReceipt,
): result is Extract<PersonaMutationReceipt, { kind: "conflict" }> => result.kind === "conflict";

export const currentPersonaDocument = (
  documents: PersonaBotDocuments,
  kind: "publicBaseline" | "aboutMe" | "selfAgreement" | "selfHabits",
): PersonaDocumentView => documents[kind];
