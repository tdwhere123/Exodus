import { SecretReference } from "@exodus/contracts/access";
import { ReceiptId, RequestId, type BotId } from "@exodus/contracts/protocol/identity";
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
} from "../../protocol/command/CommandReceipts.ts";
import { useGrantedTool, type DiscoveryIo } from "./discovery.ts";
import { activeGrants } from "./grants.ts";

type Sql = SqlClient.SqlClient;
type BotScope = { readonly botId: BotId; readonly live: Effect.Effect<boolean> };
type Target = { readonly serverId: string; readonly version: number; readonly tool: string };
type Invocation = { readonly requestId: string; readonly argumentsJson: string };
const denied = "not_granted" as const;
const unavailable = "unavailable" as const;
const repeated = "already_requested" as const;
const invalid = "invalid_request" as const;
const command = "exodus.externalMcp.dispatch";
const decodeArgs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);
const readCredential = Schema.decodeUnknownEffect(Schema.fromJsonString(SecretReference));

type VisibleTool = Target & { readonly service: string };
export const makeBotAccess = (
  sql: Sql,
  resolver: SecretResolver["Service"] | undefined,
  io: DiscoveryIo,
) => {
  const tools = Effect.fn("ExternalMcp.grantedTools")(function* (scope: BotScope) {
    if (!(yield* scope.live)) return yield* Effect.fail(denied);
    const entries =
      yield* sql<VisibleTool>`SELECT s.server_id AS serverId,s.version,s.name AS service,g.tool_name AS tool
     ${activeGrants(sql, scope.botId, DateTime.formatIso(yield* DateTime.now))} ORDER BY s.server_id,g.tool_name LIMIT 257`.pipe(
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
      const [grant] = yield* sql<{
        endpoint: string;
        credential: string | null;
        signature: string;
      }>`
       SELECT s.endpoint,s.credential_ref_json AS credential,g.signature
       ${activeGrants(sql, botId, DateTime.formatIso(yield* DateTime.now))}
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

    const prepare = Effect.fn("ExternalMcp.prepareCall")(function* (input: Invocation) {
      const args = yield* decodeArgs(input.argumentsJson).pipe(Effect.mapError(() => invalid));
      const requestId = RequestId.make(
        command + ":" + canonicalJsonDigest([botId, input.requestId]),
      );
      const prior = readInternalReceipt(sql, requestId).pipe(Effect.mapError(() => unavailable));
      if (yield* prior) return yield* Effect.fail(repeated);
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

    const prepared = call ? yield* prepare(call) : undefined;
    const result = yield* useGrantedTool(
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
