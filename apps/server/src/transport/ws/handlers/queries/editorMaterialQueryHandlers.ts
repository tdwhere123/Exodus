import type { InternalFault } from "@exodus/contracts/protocol/command";
import { EXODUS_TIMELINE_QUERY_METHODS } from "@exodus/contracts/protocol/rpc";
import type { EditorMaterialSummaryInput } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanReadPrincipal } from "../../../../access/session/HumanPrincipal.ts";
import { readEditorMaterialSummary } from "../../../../execution/context/editorMaterialEvidence.ts";
import { CurrentFileSource } from "../../../../workspace/files/observation/workspaceFilePreview.ts";
import type { AuthenticatedSession } from "../../../../protocol/auth/EnvironmentAuthTag.ts";

export const makeEditorMaterialQueryHandlers = Effect.fn("ws.handlers.editorMaterial")(function* (
  session: Effect.Effect<AuthenticatedSession | undefined>,
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const currentFile = yield* Effect.serviceOption(CurrentFileSource);
  const internalFault: InternalFault = { _tag: "internal_fault" };
  return {
    [EXODUS_TIMELINE_QUERY_METHODS.editorMaterialSummary]: (input: EditorMaterialSummaryInput) =>
      Option.isNone(sql) || Option.isNone(currentFile)
        ? Effect.succeed({ kind: "unavailable" } as const)
        : session.pipe(
            Effect.flatMap((value) =>
              readEditorMaterialSummary(verifyHumanReadPrincipal(value), input),
            ),
            Effect.provideService(SqlClient.SqlClient, sql.value),
            Effect.provideService(CurrentFileSource, currentFile.value),
            Effect.mapError(() => internalFault),
          ),
  };
});
