export {
  createPersonaDispatchCommand,
  makeEditAboutMeEnvelope,
  makeResetPersonaEnvelope,
  makeRevertPersonaEnvelope,
} from "./envelopes.ts";
export {
  currentPersonaDocument,
  emptyPersonaDocument,
  isPersonaWriteConflict,
  personaVersionRefsFromDocuments,
} from "./state.ts";
