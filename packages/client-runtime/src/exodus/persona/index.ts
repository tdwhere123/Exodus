export {
  createPersonaDispatchCommand,
  makeEditAboutMeEnvelope,
  makeResetPersonaEnvelope,
  makeRevertPersonaEnvelope,
  personaCurrentQuery,
  personaHistoryQuery,
} from "./envelopes.ts";
export {
  currentPersonaDocument,
  emptyPersonaDocument,
  isPersonaWriteConflict,
  personaVersionRefsFromDocuments,
} from "./state.ts";
