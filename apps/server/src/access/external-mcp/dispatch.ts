import { SecretReference } from "@exodus/contracts/access";
import { ReceiptId, RequestId, type BotId, type RunId } from "@exodus/contracts/protocol/identity";
import type { SecretResolver } from "@exodus/secret-provider-core/server/SecretResolver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import {
  canonicalJsonDigest,
  fingerprintRequest,
  insertInternalReceipt,
  readInternalReceipt,
} from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { useGrantedTool, type DiscoveryIo } from "./discovery.ts";
import { activeGrants } from "./grants.ts";
import { useGraph, type PrepareCodeGraphLaunch } from "./codeGraph.ts";
import type { McpOAuth } from "./oauth.ts";
import { ExternalMcpOAuthConnection } from "@exodus/contracts/protocol/mcp";
const readOAuth = Schema.decodeUnknownEffect(Schema.fromJsonString(ExternalMcpOAuthConnection));
import type { CallApprovals } from "./callApproval.ts";

type Sql = SqlClient.SqlClient;
type BotScope = {
  readonly botId: BotId;
  readonly live: Effect.Effect<boolean>;
  readonly runId: RunId;
  readonly workerRunId?: RunId;
};
type Target = { readonly serverId: string; readonly version: number; readonly tool: string };
type Invocation = { readonly requestId: string; readonly argumentsJson: string };
const denied = "not_granted" as const;
const unavailable = "unavailable" as const;
const repeated = "already_requested" as const;
const invalid = "invalid_request" as const;
const command = "exodus.externalMcp.dispatch";
export const workerDispatchId = (botId: BotId, workId: string) =>
  RequestId.make(command + ":" + canonicalJsonDigest([botId, "worker", workId]));
const argumentsSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));
const decodeArgs = Schema.decodeUnknownEffect(argumentsSchema);
const displayArgs = Schema.encodeEffect(argumentsSchema);
const readCredential = Schema.decodeUnknownEffect(Schema.fromJsonString(SecretReference));

export const pinExternalMcpTask = Effect.fn("ExternalMcp.pinTask")(function* ({
  argumentsJson,
  ...target
}: Target & { readonly argumentsJson: string }) {
  return { ...target, argumentsDigest: canonicalJsonDigest(yield* decodeArgs(argumentsJson)) };
});

type Grant = {
  root: string | null;
  oauth: string | null;
  endpoint: string;
  credential: string | null;
  signature: string;
  workId: string | null;
  origin: "bot" | "automation" | null;
  ask: number;
  argumentsDigest: string | null;
};
const prepare = Effect.fn("ExternalMcp.prepareCall")(function* (
  sql: Sql,
  scope: BotScope,
  target: Target,
  grant: Grant,
  approvals: CallApprovals,
  live: Effect.Effect<boolean>,
  input: Invocation,
) {
  const { botId } = scope;
  const { serverId, version, tool } = target;
  const args = yield* decodeArgs(input.argumentsJson).pipe(Effect.mapError(() => invalid));
  if (
    scope.workerRunId !== undefined &&
    (!grant.workId || canonicalJsonDigest(args) !== grant.argumentsDigest)
  )
    return yield* Effect.fail(denied);
  // One external action per task, even if a Worker retries with a different request ID.
  const requestId = grant.workId
    ? workerDispatchId(botId, grant.workId)
    : RequestId.make(command + ":" + canonicalJsonDigest([botId, input.requestId]));
  const prior = readInternalReceipt(sql, requestId).pipe(Effect.mapError(() => unavailable));
  if (yield* prior) return yield* Effect.fail(repeated);
  if (grant.ask === 1) {
    const allowed = yield* approvals.ask(
      { serverId, version, dispatchId: requestId, live },
      {
        botId,
        runId: scope.runId,
        tool,
        caller:
          grant.origin === "bot"
            ? "delegated"
            : grant.origin === "automation"
              ? "automation"
              : "bot",
        argumentsJson: yield* displayArgs(args).pipe(Effect.mapError(() => invalid)),
      },
    );
    if (!allowed || !(yield* live)) return yield* Effect.fail(denied);
  }
  const fingerprint = fingerprintRequest({
    command,
    expectedVersion: version,
    payload: { botId, serverId, tool, args },
  });
  // The receipt is for an at-most-once dispatch claim, never for a successful external action.
  // Losing the response must not replay the call, including after a process restart.
  const claim = sql
    .withTransaction(
      Effect.gen(function* () {
        if ((yield* prior) || !(yield* live)) return false;
        yield* insertInternalReceipt(
          sql,
          command,
          fingerprint,
          {
            requestId,
            receiptId: ReceiptId.make(requestId),
            createdAt: DateTime.formatIso(yield* DateTime.now),
            outcome: { kind: "success", value: { phase: "dispatch_claimed" } },
          },
          { attemptId: null, nativeCommands: [] },
        );
        return true;
      }),
    )
    .pipe(Effect.orElseSucceed(() => false));
  return { args, claim };
});

type VisibleTool = Target & { readonly service: string };
export const makeBotAccess = (
  sql: Sql,
  resolver: SecretResolver["Service"] | undefined,
  io: DiscoveryIo,
  approvals: CallApprovals,
  oauth: McpOAuth,
  launchPort?: PrepareCodeGraphLaunch,
) => {
  const tools = Effect.fn("ExternalMcp.grantedTools")(function* (scope: BotScope) {
    if (!(yield* scope.live)) return yield* Effect.fail(denied);
    const entries =
      yield* sql<VisibleTool>`SELECT s.server_id AS serverId,s.version,s.name AS service,g.tool_name AS tool
     ${activeGrants(sql, scope.botId, DateTime.formatIso(yield* DateTime.now), scope.workerRunId, scope.runId)} ORDER BY s.server_id,g.tool_name LIMIT 257`.pipe(
        Effect.mapError(() => unavailable),
      );
    if (!(yield* scope.live)) return yield* Effect.fail(denied);
    return { tools: entries.slice(0, 256), truncated: entries.length > 256 };
  });

  const use = Effect.fn("ExternalMcp.use")(function* (
    scope: BotScope,
    target: Target,
    call?: Invocation,
  ) {
    const { botId } = scope;
    const { serverId, version, tool } = target;
    const selected = Effect.gen(function* () {
      if (!(yield* scope.live)) return;
      const [grant] = yield* sql<Grant>`
       SELECT s.endpoint,s.local_root AS root,s.oauth_json AS oauth,s.credential_ref_json AS credential,g.signature,g.ask_every_time AS ask,
        ${
          scope.workerRunId === undefined
            ? sql`NULL AS workId,NULL AS argumentsDigest,NULL AS origin`
            : sql`work.work_item_id AS workId,json_extract(frozen.snapshot_json,'$.externalMcp.argumentsDigest') AS argumentsDigest,work.origin_initiator_kind AS origin`
        }
       ${activeGrants(sql, botId, DateTime.formatIso(yield* DateTime.now), scope.workerRunId, scope.runId)}
       AND s.server_id=${serverId} AND s.version=${version} AND g.tool_name=${tool}`;
      return grant;
    }).pipe(Effect.mapError(() => unavailable));
    const grant = yield* selected;
    if (!grant) return yield* Effect.fail(denied);
    const live = selected.pipe(
      Effect.map((row) => row?.signature === grant.signature),
      Effect.orElseSucceed(() => false),
    );
    const credential = grant.credential
      ? yield* readCredential(grant.credential).pipe(Effect.mapError(() => unavailable))
      : null;

    const prepared = call
      ? yield* prepare(sql, scope, target, grant, approvals, live, call)
      : undefined;
    const token = grant.oauth
      ? oauth.token(
          grant.endpoint,
          yield* readOAuth(grant.oauth).pipe(Effect.mapError(() => unavailable)),
          live,
        )
      : undefined;
    const result = yield* (
      grant.root
        ? useGraph(grant.root, live, grant.signature, launchPort, prepared, scope.runId)
        : useGrantedTool(
            {
              name: tool,
              signature: grant.signature,
              ...(prepared ? { call: prepared } : {}),
            },
            grant.endpoint,
            credential,
            resolver,
            live,
            io,
            token,
          )
    ).pipe(Effect.result);
    if (result._tag === "Failure") {
      const failure = result.failure;
      if (failure === unavailable || failure === "authorization_required") {
        // Compare the revision so a stale result cannot undo a later reconfiguration or grant.
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const updated = yield* sql`UPDATE exodus_external_mcp_servers
           SET state=${failure},version=version+1,valid_until=NULL,tools_json='[]',checked_at=${DateTime.formatIso(yield* DateTime.now)}
           WHERE server_id=${serverId} AND version=${version} AND state='available' RETURNING server_id`;
              if (updated.length)
                yield* sql`DELETE FROM exodus_external_mcp_grants WHERE server_id=${serverId}`;
            }),
          )
          .pipe(Effect.mapError(() => unavailable));
      }
      return yield* Effect.fail(failure);
    }
    if (!(yield* live)) return yield* Effect.fail(denied);
    return result.success;
  });
  return { tools, use };
};
