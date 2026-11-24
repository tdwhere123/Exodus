import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  isPersonaBearingBindingKind,
  type ExecutionCallerContext,
  type SourceId,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";

import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

export const requirePersonaCaller = Effect.fn("ExodusMcp.requirePersonaCaller")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  yield* McpInvocationContext.requireThreadScope(scope, "Persona self-write");
  if (!isPersonaBearingBindingKind(scope.executionKind)) {
    return yield* denied(
      "Persona self-write tools are only available to persona-bearing Exodus bindings.",
    );
  }
  const authorization = yield* SourceAuthorization.SourceAuthorization;
  const caller = yield* authorization.readLiveCallerByThread(scope.thread!.threadId);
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
  if (source === undefined || source.deletedAt !== null) {
    return yield* denied(
      "sourceRef must refer to a persisted human user source that this binding can read.",
    );
  }
  const authorization = yield* SourceAuthorization.SourceAuthorization;
  const access = yield* authorization.authorizeSourceRead(caller, source);
  if (access.decision !== "allow") {
    return yield* denied(
      "sourceRef must refer to a persisted human user source that this binding can read.",
    );
  }
  if (source.author.kind !== "user") {
    return yield* denied(
      "sourceRef must be authored by a human user. A Bot restating a user request is not a user instruction.",
    );
  }
  return source;
});
