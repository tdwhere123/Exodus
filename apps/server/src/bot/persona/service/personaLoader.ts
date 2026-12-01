import { personaVersionRefsFromDocuments } from "@exodus/contracts/bot";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as PersonaDocuments from "../storage/PersonaDocuments.ts";
import { PersonaContextLoader } from "../../../execution/context/ContextAssembler.ts";
import type { LoadPersonaContext } from "../../../execution/context/contextMaterial.ts";

const asFault = (_cause: unknown): InternalFault => ({ _tag: "internal_fault" });

const materialFromPinned = (
  loaded: Effect.Success<ReturnType<PersonaDocuments.PersonaDocuments["Service"]["readPinned"]>>,
) => ({
  personaVersionRefs: personaVersionRefsFromDocuments(loaded),
  publicBaseline: loaded.publicBaseline.revision === null ? null : loaded.publicBaseline.content,
  aboutMe: loaded.aboutMe.revision === null ? null : loaded.aboutMe.content,
  selfAgreement: loaded.selfAgreement.revision === null ? null : loaded.selfAgreement.content,
  selfHabits: loaded.selfHabits.revision === null ? null : loaded.selfHabits.content,
  selfHabitsTriggerSource:
    loaded.selfHabits.revision === null ? null : loaded.selfHabits.triggerSource,
});

export const layer = Layer.effect(
  PersonaContextLoader,
  Effect.gen(function* () {
    const documents = yield* PersonaDocuments.PersonaDocuments;
    const sql = yield* SqlClient.SqlClient;
    const load: LoadPersonaContext = Effect.fn("PersonaContextLoader.load")(
      function* (botId, versions) {
        const loaded = yield* documents
          .readPinned(botId, versions)
          .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(asFault));
        return materialFromPinned(loaded);
      },
    );
    return PersonaContextLoader.of({ load });
  }),
);
