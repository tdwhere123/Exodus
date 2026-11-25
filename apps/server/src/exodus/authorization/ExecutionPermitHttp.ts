import {
  EXECUTION_BARRIER_PATH,
  EXECUTION_BOOTSTRAP_PATH,
  EXECUTION_CONTEXT_PATH,
  EXECUTION_CONTEXT_ACK_PATH,
} from "@exodus/provider-core/server/mcpSession";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { parseBearerToken } from "../../auth/EnvironmentAuth.ts";
import type { McpThreadCaller } from "../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import { settlePreparedContextEvidence } from "../context/contextEvidence.ts";
import * as SourceAuthorization from "./SourceAuthorization.ts";

export const allowProviderCredential = Effect.fn("ExodusExecutionPermit.authorizeCredential")(
  function* (
    authorization: Option.Option<SourceAuthorization.SourceAuthorization["Service"]>,
    caller: McpThreadCaller,
    maintenanceOperationId?: string,
  ) {
    if (Option.isNone(authorization))
      return caller.execution === undefined && maintenanceOperationId === undefined;
    const check =
      maintenanceOperationId === undefined
        ? authorization.value.authorizeExecution(caller)
        : caller.execution === undefined
          ? undefined
          : authorization.value.authorizeMaintenance?.({
              ...caller,
              execution: caller.execution,
              maintenanceOperationId,
            });
    if (check === undefined) return false;
    return yield* check.pipe(
      Effect.map((decision) => decision.decision === "allow"),
      Effect.orElseSucceed(() => false),
    );
  },
);

const forbidden = HttpServerResponse.empty({ status: 403 });
const permitted = HttpServerResponse.empty({ status: 204 });
const permitBody = Schema.Union([
  Schema.Struct({ phase: Schema.Literal("authorize") }),
  Schema.Struct({
    phase: Schema.Literal("maintenance"),
    operationId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  }),
  Schema.Struct({
    phase: Schema.Literal("send"),
    assemblyIds: Schema.Array(Schema.String.check(Schema.isUUID(4))).check(
      Schema.isMaxLength(1024),
    ),
  }),
]);
const decodePermit = Schema.decodeUnknownEffect(permitBody, { onExcessProperty: "error" });

const resolveRun = Effect.fn("ExodusExecutionPermit.resolveLoopbackRun")(function* (
  purpose: "mcp" | "barrier",
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const peer = Option.getOrUndefined(request.peerAddress);
  if (
    request.headers.origin !== undefined ||
    (peer !== "127.0.0.1" && peer !== "::ffff:127.0.0.1" && peer !== "::1")
  )
    return undefined;
  const token = parseBearerToken(request);
  if (token == null) return undefined;
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry),
  );
  if (registry === undefined) return undefined;
  const scope = yield* purpose === "mcp"
    ? registry.resolve(token)
    : (registry.resolveBarrier?.(token) ?? Effect.undefined);
  if (scope?.thread.execution === undefined) return undefined;
  const authorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
  return {
    registry,
    caller: scope.thread,
    execution: scope.thread.execution,
    request,
    authorization,
  };
});

const resolveAuthorizedRun = Effect.fn("ExodusExecutionPermit.resolveAuthorizedRun")(function* (
  purpose: "mcp" | "barrier",
) {
  const run = yield* resolveRun(purpose);
  return run !== undefined && (yield* allowProviderCredential(run.authorization, run.caller))
    ? run
    : undefined;
});

const readPermit = (request: HttpServerRequest.HttpServerRequest) =>
  request.json.pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.kibibytes(64)),
    Effect.flatMap(decodePermit),
    Effect.orElseSucceed(() => undefined),
  );

const checkMaintenance = (
  run: NonNullable<Effect.Success<ReturnType<typeof resolveRun>>>,
  operationId: string,
) =>
  run.registry.authorizeMaintenance?.(
    run.caller,
    operationId,
    allowProviderCredential(run.authorization, run.caller, operationId),
  ) ?? Effect.succeed(false);

const bootstrap = Effect.fn("ExodusExecutionPermit.bootstrap")(function* () {
  const run = yield* resolveRun("barrier");
  if (run === undefined) return forbidden;
  if (yield* allowProviderCredential(run.authorization, run.caller)) return permitted;
  const body = yield* readPermit(run.request);
  return body?.phase === "maintenance" && (yield* checkMaintenance(run, body.operationId))
    ? permitted
    : forbidden;
});

const permit = Effect.fn("ExodusExecutionPermit.send")(function* () {
  const run = yield* resolveRun("barrier");
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (run === undefined || sql === undefined) return forbidden;
  const body = yield* readPermit(run.request);
  if (body === undefined) return forbidden;
  if (body.phase === "maintenance") {
    const allowed = yield* checkMaintenance(run, body.operationId);
    return allowed ? permitted : forbidden;
  }
  if (run.registry.authorizeExecutionSend === undefined) return forbidden;
  // The live authorization read joins the writer transaction that records submission.
  const checkLive = (assemblyIds: readonly string[]) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          if (!(yield* allowProviderCredential(run.authorization, run.caller))) return false;
          yield* settlePreparedContextEvidence(run.execution.runId, "submitted", assemblyIds);
          return true;
        }),
      )
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.catch((cause) =>
          Effect.logError("Failed to authorize Exodus send", cause).pipe(Effect.as(false)),
        ),
      );
  const steerAssemblyIds = body.phase === "send" ? body.assemblyIds : undefined;
  return (yield* run.registry.authorizeExecutionSend(run.caller, steerAssemblyIds, checkLive))
    ? permitted
    : forbidden;
});

const getContext = Effect.fn("ExodusExecutionPermit.getContext")(function* () {
  const run = yield* resolveAuthorizedRun("mcp");
  if (run === undefined) return forbidden;
  const context = yield* run.registry.getExecutionContext?.(run.caller) ?? Effect.undefined;
  if (context?.active !== true || context.stablePrefix === null) return forbidden;
  return HttpServerResponse.jsonUnsafe(
    {
      deliveryId: context.deliveryId,
      stablePrefix: context.stablePrefix,
    },
    { headers: { "cache-control": "no-store" } },
  );
});

const acknowledge = Effect.fn("ExodusExecutionPermit.acknowledgeContext")(function* () {
  const run = yield* resolveAuthorizedRun("mcp");
  if (run === undefined) return forbidden;
  const body = yield* run.request.json.pipe(Effect.orElseSucceed(() => undefined));
  if (
    typeof body !== "object" ||
    body === null ||
    !("deliveryId" in body) ||
    typeof body.deliveryId !== "string"
  )
    return forbidden;
  const confirmed = yield* (
    run.registry.acknowledgeExecutionContext?.(run.caller, body.deliveryId) ?? Effect.succeed(false)
  );
  return confirmed ? permitted : forbidden;
});

export const layer = Layer.mergeAll(
  HttpRouter.add("POST", EXECUTION_BARRIER_PATH, permit()),
  HttpRouter.add("POST", EXECUTION_BOOTSTRAP_PATH, bootstrap()),
  HttpRouter.add("POST", EXECUTION_CONTEXT_PATH, getContext()),
  HttpRouter.add("POST", EXECUTION_CONTEXT_ACK_PATH, acknowledge()),
);
