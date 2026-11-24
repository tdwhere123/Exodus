import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  PersonaDocumentTooLargeError,
  type Revision,
  type SourceId,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as PersonaDocuments from "../persona/PersonaDocuments.ts";
import { requireHumanSourceRef, requirePersonaCaller } from "./personaAccess.ts";
import { ExodusToolkit } from "./tools.ts";

const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const isTooLarge = Schema.is(PersonaDocumentTooLargeError);
const failWrite = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const toWriteFailure = (error: unknown) => {
  if (isMcpFailure(error)) return Effect.fail(error);
  if (isTooLarge(error)) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "Persona document exceeds the maximum size.",
      }),
    );
  }
  return Effect.fail(failWrite("Persona self-write failed."));
};

const writeAgreement = Effect.fn("ExodusMcp.updateSelfAgreement")(function* (input: {
  readonly expectedRevision: Revision | null;
  readonly change: string;
  readonly sourceRef: SourceId;
}) {
  const caller = yield* requirePersonaCaller();
  yield* requireHumanSourceRef(caller, input.sourceRef);
  const documents = yield* PersonaDocuments.PersonaDocuments;
  return yield* documents.updateSelfAgreement({
    botId: caller.botId,
    expectedRevision: input.expectedRevision,
    change: input.change,
    sourceRef: input.sourceRef,
  });
});

const writeHabits = Effect.fn("ExodusMcp.updateSelfHabits")(function* (input: {
  readonly expectedRevision: Revision | null;
  readonly change: string;
}) {
  const caller = yield* requirePersonaCaller();
  const documents = yield* PersonaDocuments.PersonaDocuments;
  return yield* documents.updateSelfHabits({
    botId: caller.botId,
    expectedRevision: input.expectedRevision,
    change: input.change,
  });
});

const inPersonaTransaction = Effect.fn("ExodusMcp.validateAndWritePersona")(function* <A, E, R>(
  write: Effect.Effect<A, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(write);
});

export const layer = McpToolAccess.toLayer(ExodusToolkit, {
  update_self_agreement: McpToolAccess.actsAsCaller((input) =>
    inPersonaTransaction(writeAgreement(input)).pipe(Effect.catch(toWriteFailure)),
  ),
  update_self_habits: McpToolAccess.actsAsCaller((input) =>
    inPersonaTransaction(writeHabits(input)).pipe(Effect.catch(toWriteFailure)),
  ),
});
