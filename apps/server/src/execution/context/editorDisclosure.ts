import { personalDocumentTitle } from "../../access/disclosure/personalDocument.ts";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ExecutionSnapshot } from "@exodus/contracts/execution";
import type { BotId, ProjectId, Revision } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";

export class EditorTranslationBusyError extends Schema.TaggedError<
  EditorTranslationBusyError,
  { readonly brand: unique symbol }
>()("EditorTranslationBusyError", {
  reason: Schema.Literal("busy"),
}) {}

export class EditorTranslation extends Context.Service<
  EditorTranslation,
  {
    readonly prepare: (
      json?: string,
      provider?: string,
      translateTerms?: boolean,
    ) =>
      | null
      | (<E, R>(
          text: string,
          authorized: Effect.Effect<boolean, E, R>,
        ) => Effect.Effect<string | null, E | EditorTranslationBusyError, R>);
  }
>()("@exodus/server/execution/context/editorDisclosure/EditorTranslation") {}

export const readEditorGrantRevision = Effect.fn("EditorDisclosure.readGrantRevision")(function* (
  botId: BotId,
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ revision: Revision }>`
    SELECT revision FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectId} AND status = 'active'
  `;
  return row?.revision;
});

export const authorizeEditorDisclosure = Effect.fn("EditorDisclosure.authorize")(function* (
  snapshot: ExecutionSnapshot,
  caller: ExecutionCallerContext,
  authorization: SourceAuthorization["Service"],
) {
  const pin = snapshot.editorDisclosure;
  if (
    !pin ||
    caller.kind !== "bot_main" ||
    caller.botId !== pin.botId ||
    snapshot.bindingId !== caller.bindingId ||
    snapshot.bindingGeneration !== caller.generation ||
    snapshot.t3ThreadId !== caller.threadId ||
    snapshot.conversationId !== caller.conversationId ||
    snapshot.allowedToolIds.length !== 0 ||
    snapshot.allowedSkillIds.length !== 0
  )
    return false;
  if ("documentId" in pin.target)
    return (
      pin.grantRevision === null &&
      pin.target.ownerBotId === caller.botId &&
      (yield* personalDocumentTitle(pin.target.documentId, caller.botId)) !== undefined
    );
  const decision = yield* authorization.authorizeProjectAccess(caller, pin.target.projectId);
  return (
    decision.decision === "allow" &&
    (yield* readEditorGrantRevision(caller.botId, pin.target.projectId)) === pin.grantRevision
  );
});
