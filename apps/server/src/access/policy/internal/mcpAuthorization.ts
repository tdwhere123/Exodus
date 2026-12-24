import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";
import type { ThreadOrProjectTarget } from "@exodus/contracts/access";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { McpInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
import * as SourceAuthorization from "../../disclosure/SourceAuthorization.ts";

export type McpObservationRuleAuthorizerFn = (
  subscription: ObservationSubscription,
  rule: ObservationRule,
) => Effect.Effect<boolean, SqlError | Schema.SchemaError, SqlClient.SqlClient>;

export const McpObservationRuleAuthorizer = Context.Reference<McpObservationRuleAuthorizerFn>(
  "@exodus/server/access/policy/McpObservationRuleAuthorizer",
  {
    defaultValue: () => () => Effect.succeed(false),
  },
);

const denied = (reason: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `This caller cannot access that thread or project (${reason}).`,
  });

const lookupFailed = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "Unable to authorize this thread or project.",
});

const checkTarget = Effect.fn("PolicyEngine.checkMcpTarget")(function* (
  scope: McpInvocationScope,
  target: ThreadOrProjectTarget,
) {
  const callerThreadId = scope.thread?.threadId;
  if (callerThreadId === undefined) return undefined;
  const authorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
  if (Option.isNone(authorization)) {
    if (scope.thread?.execution !== undefined) return yield* lookupFailed;
    return undefined;
  }
  return yield* authorization.value
    .authorizeThreadOrProjectTool(
      callerThreadId,
      target,
      scope.thread?.execution === undefined ? undefined : scope.thread,
    )
    .pipe(Effect.mapError(() => lookupFailed));
});

export const authorizeMcpTarget = Effect.fn("PolicyEngine.authorizeMcpTarget")(function* (
  scope: McpInvocationScope,
  target: ThreadOrProjectTarget,
) {
  const decision = yield* checkTarget(scope, target);
  if (decision?.decision === "deny") return yield* denied(decision.reason);
  return decision;
});

export const isMcpTargetVisible = Effect.fn("PolicyEngine.isMcpTargetVisible")(function* (
  scope: McpInvocationScope,
  target: ThreadOrProjectTarget,
) {
  return (yield* checkTarget(scope, target))?.decision !== "deny";
});

export const requireNativeProjectCreation = Effect.fn("PolicyEngine.requireNativeProjectCreation")(
  function* (scope: McpInvocationScope) {
    if (scope.thread?.execution !== undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "This caller cannot create or clone a project.",
      });
    }
  },
);

export const assertAllProjectsList = Effect.fn("PolicyEngine.assertAllProjectsList")(function* (
  scope: McpInvocationScope,
  projectId: ProjectId | null,
) {
  const callerThreadId = scope.thread?.threadId;
  if (callerThreadId === undefined) return;
  const decision = yield* authorizeMcpTarget(scope, { threadId: callerThreadId, projectId });
  if (decision?.subject === "exodus") {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Listing every project is not available to this caller.",
    });
  }
});
