import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  isPersonaBearingBindingKind,
  type ExecutionCallerContext,
  type SourceId,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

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

export const requireHumanSourceRef = Effect.fn("ExodusMcp.requireHumanSourceRef")(function* (
  caller: ExecutionCallerContext,
  sourceRef: SourceId,
) {
  const source = yield* lookupFormalSource(sourceRef);
  const unavailable = denied(
    "sourceRef must refer to a persisted human user message this binding can read.",
  );
  if (
    source === undefined ||
    source.deletedAt !== null ||
    source.author.kind !== "user" ||
    source.publicationStatus !== "committed"
  )
    return yield* unavailable;

  // Room message bodies have no persisted owner yet. Their locators cannot establish authorship.
  if (source.locator.kind !== "thread_message") return yield* unavailable;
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
  if (message === undefined) return yield* unavailable;
  const authorization = yield* SourceAuthorization.SourceAuthorization;
  const access = yield* authorization.authorizeSourceRead(caller, source);
  if (access.decision !== "allow") return yield* unavailable;
  return source;
});
