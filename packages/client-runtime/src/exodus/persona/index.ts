export {
  createPersonaDispatchCommand,
  makeEditAboutMeEnvelope,
  makeReadPersonaEnvelope,
  makeReadPersonaHistoryEnvelope,
  makeResetPersonaEnvelope,
  makeRevertPersonaEnvelope,
  personaCurrentQuery,
  personaHistoryQuery,
} from "./envelopes.ts";
export {
  committedPersonaDocument,
  currentPersonaDocument,
  emptyPersonaDocument,
  isPersonaWriteConflict,
  personaVersionRefsFromDocuments,
} from "./state.ts";
