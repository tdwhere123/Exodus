import { EXECUTION_BARRIER_PATH } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Option from "effect/Option";

import { parseBearerToken } from "../../auth/EnvironmentAuth.ts";
import type { McpThreadCaller } from "../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as SourceAuthorization from "./SourceAuthorization.ts";

export const allowProviderCredential = Effect.fn("ExodusExecutionPermit.authorizeCredential")(
  function* (
    authorization: Option.Option<SourceAuthorization.SourceAuthorization["Service"]>,
    caller: McpThreadCaller,
  ) {
    if (Option.isNone(authorization)) return caller.execution === undefined;
    return yield* authorization.value.authorizeExecution(caller).pipe(
      Effect.map((decision) => decision.decision === "allow"),
      Effect.orElseSucceed(() => false),
    );
  },
);

export const layer = HttpRouter.add(
  "POST",
  EXECUTION_BARRIER_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const peer = Option.getOrUndefined(request.peerAddress);
    if (
      request.headers.origin !== undefined ||
      (peer !== "127.0.0.1" && peer !== "::ffff:127.0.0.1" && peer !== "::1")
    )
      return HttpServerResponse.empty({ status: 403 });
    const registry = yield* McpSessionRegistry.McpSessionRegistry;
    const authorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
    const token = parseBearerToken(request);
    const scope =
      token === null || token === undefined || registry.resolveBarrier === undefined
        ? undefined
        : yield* registry.resolveBarrier(token);
    const allowed =
      scope?.thread.execution !== undefined &&
      (yield* allowProviderCredential(authorization, scope.thread));
    return HttpServerResponse.empty({ status: allowed ? 204 : 403 });
  }),
);
