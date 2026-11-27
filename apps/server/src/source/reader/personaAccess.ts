import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { isPersonaBearingBindingKind } from "@exodus/contracts/bot";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { SourceId } from "@exodus/contracts/protocol/identity";
import {
  isExodusMcpToolAllowed,
  resolveToolCeiling,
} from "@exodus/provider-core/server/toolCeiling";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import * as McpInvocationContext from "../../protocol/command/McpInvocationContext.ts";
import { lookupFormalSource } from "./SourceReader.ts";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

type Authorization = SourceAuthorization.SourceAuthorization["Service"];
export type ToolExecutionCredential = Required<
  Parameters<Authorization["readAuthorizedToolIds"]>[0]
>;

export const readToolExecutionCaller = Effect.fn("ExodusMcp.readToolExecutionCaller")(function* (
  authorization: Authorization,
  credential: ToolExecutionCredential,
  toolName: string,
) {
  const ids = yield* authorization.readAuthorizedToolIds(credential);
  if (ids === undefined) return undefined;
  const allowed = yield* Effect.try({
    try: () => isExodusMcpToolAllowed(resolveToolCeiling({ allowedToolIds: ids }), toolName),
    catch: () => false,
  }).pipe(Effect.orElseSucceed(() => false));
  if (!allowed) return undefined;
  const caller = yield* authorization.readLiveCallerByThread(credential.threadId);
  return caller?.bindingId === credential.execution.bindingId &&
    caller.generation === credential.execution.bindingGeneration
    ? caller
    : undefined;
});

export const requirePersonaCaller = Effect.fn("ExodusMcp.requirePersonaCaller")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "Persona self-write");
  if (!isPersonaBearingBindingKind(scope.executionKind)) {
    return yield* denied(
      "Persona self-write tools are only available to persona-bearing Exodus bindings.",
    );
  }
  const authorization = yield* SourceAuthorization.SourceAuthorization;
  if (
    thread.execution === undefined ||
    (yield* authorization.authorizeExecution(thread)).decision !== "allow"
  ) {
    return yield* denied("Persona self-write tools require the authorized active Run.");
  }
  const caller = yield* authorization.readLiveCallerByThread(thread.threadId);
  if (caller === undefined || !isPersonaBearingBindingKind(caller.kind)) {
    return yield* denied("Persona self-write tools require a live persona-bearing Exodus binding.");
  }
  return caller;
});

export const readAuthorizedHumanMessage = Effect.fn("ExodusSource.readAuthorizedHumanMessage")(
  function* (authorization: Authorization, caller: ExecutionCallerContext, sourceRef: SourceId) {
    const source = yield* lookupFormalSource(sourceRef);
    if (
      source === undefined ||
      source.deletedAt !== null ||
      source.author.kind !== "user" ||
      source.publicationStatus !== "committed" ||
      source.locator.kind !== "thread_message"
    )
      return undefined;

    const sql = yield* SqlClient.SqlClient;
    const [message] = yield* sql<{ readonly message_id: string }>`
    SELECT message.message_id
    FROM orchestration_v2_projection_messages AS message
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = message.thread_id
    WHERE message.thread_id = ${source.locator.threadId}
      AND message.message_id = ${source.locator.messageId}
      AND message.role = 'user'
      AND json_extract(message.payload_json, '$.createdBy') = 'user'
      AND json_extract(message.payload_json, '$.scheduledTaskId') IS NULL
      AND json_extract(message.payload_json, '$.senderThreadId') IS NULL
      AND json_extract(message.payload_json, '$.linkedSender') IS NULL
      AND thread.deleted_at IS NULL
  `;
    if (message === undefined) return undefined;
    const access = yield* authorization.authorizeSourceRead(caller, source);
    return access.decision === "allow" ? source : undefined;
  },
);

export const requireHumanSourceRef = Effect.fn("ExodusMcp.requireHumanSourceRef")(function* (
  caller: ExecutionCallerContext,
  sourceRef: SourceId,
) {
  const authorization = yield* SourceAuthorization.SourceAuthorization;
  const source = yield* readAuthorizedHumanMessage(authorization, caller, sourceRef);
  if (source === undefined) {
    return yield* denied(
      "sourceRef must refer to a persisted human user message this binding can read.",
    );
  }
  return source;
});
