import {
  isPersonaBearingBindingKind,
  type BotId,
  type ExecutionCallerContext,
  type PersonaVersionRefs,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";

import { noPersonaVersions } from "../context/stableContext.ts";
import { PersonaDocuments } from "./PersonaDocuments.ts";

export const freezePersonaVersionRefs = Effect.fn("PersonaDocuments.freezePersonaVersionRefs")(
  function* (botId: BotId, bindingKind: ExecutionCallerContext["kind"]) {
    if (!isPersonaBearingBindingKind(bindingKind)) {
      return noPersonaVersions satisfies PersonaVersionRefs;
    }
    const documents = yield* PersonaDocuments;
    return yield* documents.resolveVersionRefs(botId);
  },
);
