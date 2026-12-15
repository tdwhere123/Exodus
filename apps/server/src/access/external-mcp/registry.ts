import { SecretReference } from "@exodus/contracts/access";
import { ReceiptId, BotId } from "@exodus/contracts/protocol/identity";
import {
  ExternalMcpChange,
  ExternalMcpChanged,
  ExternalMcpListResponse,
  ExternalMcpRejected,
  ExternalMcpToolName,
  type ExternalMcpServer,
} from "@exodus/contracts/protocol/mcp";
import { SecretResolver } from "@exodus/secret-provider-core/server/SecretResolver";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import {
  fingerprintRequest,
  insertInternalReceipt,
  readInternalReceipt,
} from "../../protocol/command/CommandReceipts.ts";
import { makeBotAccess } from "./dispatch.ts";
import { makeCallApprovals, type CallApprovals } from "./callApproval.ts";
import { discoverTools, DiscoveredTools, liveDiscoveryIo, type DiscoveryIo } from "./discovery.ts";

const reject = (reason: ExternalMcpRejected["reason"]) => new ExternalMcpRejected({ reason });
const isRejected = Schema.is(ExternalMcpRejected);
const fault = (error: unknown) => (isRejected(error) ? error : reject("storage_unavailable"));
const command = "exodus.externalMcp.change";
const decodeResult = Schema.decodeUnknownEffect(ExternalMcpChanged);
const decodeList = Schema.decodeUnknownEffect(ExternalMcpListResponse);
const credentialJson = Schema.fromJsonString(SecretReference);
const readCredential = Schema.decodeUnknownEffect(credentialJson);
const saveCredential = Schema.encodeEffect(credentialJson);
const toolsJson = Schema.fromJsonString(DiscoveredTools);
const readTools = Schema.decodeUnknownEffect(toolsJson);
const saveTools = Schema.encodeEffect(toolsJson);
const readGrants = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        botId: BotId,
        tool: ExternalMcpToolName,
        delegatedWorkers: Schema.Int,
        automation: Schema.Int,
        askEveryTime: Schema.Int,
      }),
    ),
  ),
);

type Row = {
  readonly serverId: string;
  readonly name: string;
  readonly endpoint: string;
  readonly credential: string | null;
  readonly version: number;
  readonly state: ExternalMcpServer["state"];
  readonly checkedAt: string | null;
  readonly validUntil: string | null;
  readonly tools: string;
};

export class ExternalMcpRegistry extends Context.Service<
  ExternalMcpRegistry,
  {
    readonly bot: ReturnType<typeof makeBotAccess>;
    readonly list: () => Effect.Effect<typeof ExternalMcpListResponse.Type, ExternalMcpRejected>;
    readonly change: (
      request: ExternalMcpChange,
    ) => Effect.Effect<ExternalMcpChanged, ExternalMcpRejected>;
  }
>()("@exodus/server/access/external-mcp/registry/ExternalMcpRegistry") {}

const listServices = Effect.fn("ExternalMcp.list")(function* (
  sql: SqlClient.SqlClient,
  approvals: CallApprovals,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  // Keep the service catalog and credential reference out of each individual grant row.
  const rows = yield* sql<Row & { grants: string }>`
      SELECT s.server_id AS serverId, s.name, s.endpoint, s.version,
        s.credential_ref_json AS credential, s.checked_at AS checkedAt, s.valid_until AS validUntil,
        CASE WHEN s.valid_until <= ${now} THEN 'expired' ELSE s.state END AS state,
        s.tools_json AS tools,
        (SELECT json_group_array(json_object('botId', g.bot_id, 'tool', g.tool_name,
          'delegatedWorkers', g.delegated_workers, 'automation', g.automation, 'askEveryTime', g.ask_every_time) ORDER BY g.bot_id,g.tool_name)
           FROM exodus_external_mcp_grants g
           JOIN exodus_bots b ON b.bot_id = g.bot_id AND b.lifecycle = 'active'
          WHERE g.server_id = s.server_id AND s.state = 'available' AND s.valid_until > ${now}
        ) AS grants
      FROM exodus_external_mcp_servers s ORDER BY s.server_id
    `;
  const servers: ExternalMcpServer[] = [];
  for (const row of rows) {
    const grants = new Map<
      BotId,
      {
        botId: BotId;
        tools: string[];
        delegatedWorkers: boolean;
        automation: boolean;
        askEveryTime: boolean;
      }
    >();
    for (const { botId, tool, delegatedWorkers, automation, askEveryTime } of yield* readGrants(
      row.grants,
    )) {
      const grant = grants.get(botId) ?? {
        botId,
        tools: [],
        delegatedWorkers: delegatedWorkers === 1,
        automation: automation === 1,
        askEveryTime: askEveryTime === 1,
      };
      grant.tools.push(tool);
      grants.set(botId, grant);
    }
    const credential = row.credential ? yield* readCredential(row.credential) : null;
    const tools = row.state === "available" ? yield* readTools(row.tools) : [];
    servers.push({
      serverId: row.serverId,
      name: row.name,
      endpoint: row.endpoint,
      version: row.version,
      credentialProvider: credential?.provider ?? null,
      state: row.state,
      checkedAt: row.checkedAt,
      validUntil: row.validUntil,
      tools: tools.map((t) => t.name),
      grants: [...grants.values()],
      pendingCalls: yield* approvals.pending(row.serverId, row.version),
    });
  }
  return yield* decodeList({ servers });
}, Effect.mapError(fault));

const load = Effect.fn("ExternalMcp.load")(function* (
  sql: SqlClient.SqlClient,
  { serverId, expectedVersion }: ExternalMcpChange,
) {
  const [row] = yield* sql<Row>`
      SELECT server_id AS serverId, name, endpoint, version, state, credential_ref_json AS credential,
        checked_at AS checkedAt, valid_until AS validUntil, tools_json AS tools
      FROM exodus_external_mcp_servers WHERE server_id = ${serverId}
    `;
  if ((row?.version ?? 0) !== expectedVersion) return yield* reject("conflict");
  return row;
});
const probeCatalog = Effect.fn("ExternalMcp.probeCatalog")(function* (
  sql: SqlClient.SqlClient,
  request: ExternalMcpChange,
  resolver: SecretResolver["Service"] | undefined,
  io: DiscoveryIo,
) {
  const { serverId } = request;
  const row = yield* sql.withTransaction(
    Effect.gen(function* () {
      const current = yield* load(sql, request);
      if (!current || current.state === "disconnected") return yield* reject("not_ready");
      // Suspend discovery while the handshake is in flight. No network I/O holds the database lock.
      yield* sql`UPDATE exodus_external_mcp_servers SET state = 'unchecked', valid_until = NULL, tools_json = '[]'
          WHERE server_id = ${serverId}`;
      return current;
    }),
  );
  const credential = row.credential ? yield* readCredential(row.credential) : null;
  const alive = load(sql, request).pipe(
    Effect.map((current) => current?.state === "unchecked"),
    Effect.orElseSucceed(() => false),
  );
  const probe = yield* discoverTools(row.endpoint, credential, resolver, alive, io).pipe(
    Effect.result,
  );
  return probe._tag === "Success"
    ? { outcome: "available" as const, discovered: probe.success }
    : { outcome: probe.failure, discovered: [] };
});

const replaceBotGrant = Effect.fn("ExternalMcp.replaceBotGrant")(function* (
  sql: SqlClient.SqlClient,
  row: Row,
  change: Extract<ExternalMcpChange["change"], { kind: "grant" }>,
  time: string,
) {
  const { serverId } = row;
  const allowed = new Map((yield* readTools(row.tools)).map((t) => [t.name, t.signature]));
  const [bot] =
    yield* sql`SELECT 1 FROM exodus_bots WHERE bot_id=${change.botId} AND lifecycle='active' AND deletion_barrier_at IS NULL`;
  if (
    change.tools.length &&
    (!bot ||
      row.state !== "available" ||
      !row.validUntil ||
      row.validUntil <= time ||
      change.tools.some((name) => !allowed.has(name)) ||
      new Set(change.tools).size !== change.tools.length)
  )
    return yield* reject("invalid_grant");
  const [previous] = yield* sql<{
    delegated: number;
    ask: number;
  }>`DELETE FROM exodus_external_mcp_grants
    WHERE server_id=${serverId} AND bot_id=${change.botId} RETURNING delegated_workers AS delegated,ask_every_time AS ask`;
  const rows = change.tools.map((name) => ({
    server_id: serverId,
    bot_id: change.botId,
    tool_name: name,
    signature: allowed.get(name)!,
    delegated_workers: Number(change.delegatedWorkers ?? previous?.delegated !== 0),
    automation: Number(change.automation === true),
    ask_every_time: Number(change.askEveryTime ?? previous?.ask === 1),
  }));
  if (Arr.isArrayNonEmpty(rows))
    yield* sql`INSERT INTO exodus_external_mcp_grants ${sql.insert(rows)}`;
  yield* sql`UPDATE exodus_external_mcp_servers SET version=version+1 WHERE server_id=${serverId}`;
});

const mutate = Effect.fn("ExternalMcp.mutate")(function* (
  sql: SqlClient.SqlClient,
  resolver: SecretResolver["Service"] | undefined,
  io: DiscoveryIo,
  request: ExternalMcpChange,
  approvals: CallApprovals,
) {
  const { serverId, expectedVersion, requestId, change } = request;
  const fingerprint = fingerprintRequest({
    command,
    expectedVersion,
    payload: { serverId, change },
  });
  const replay = Effect.gen(function* () {
    const saved = yield* readInternalReceipt(sql, requestId);
    if (!saved) return;
    if (
      saved.command !== command ||
      saved.requestDigest !== fingerprint.requestDigest ||
      saved.receipt.outcome.kind !== "success"
    )
      return yield* reject("conflict");
    return yield* decodeResult(saved.receipt.outcome.value);
  });
  const previous = yield* replay;
  if (previous) return previous;
  const version = change.kind === "decideCall" ? expectedVersion : expectedVersion + 1;
  const probe =
    change.kind === "check" ? yield* probeCatalog(sql, request, resolver, io) : undefined;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const concurrent = yield* replay;
      if (concurrent) return concurrent;
      const row = yield* load(sql, request);
      const now = yield* DateTime.now;
      const time = DateTime.formatIso(now);
      if (change.kind === "configure") {
        const url = URL.parse(change.endpoint);
        if (
          !url ||
          url.protocol !== "https:" ||
          url.search ||
          url.hash ||
          url.username ||
          url.password
        )
          return yield* reject("invalid_configuration");
        const ref = change.credential ? yield* saveCredential(change.credential) : null;
        yield* sql`INSERT INTO exodus_external_mcp_servers (server_id,name,endpoint,credential_ref_json,version,state,tools_json)
          VALUES (${serverId},${change.name},${url.href},${ref},${version},'unchecked','[]')
          ON CONFLICT(server_id) DO UPDATE SET name=excluded.name,endpoint=excluded.endpoint,
          credential_ref_json=excluded.credential_ref_json,version=excluded.version,
          state='unchecked',checked_at=NULL,valid_until=NULL,tools_json='[]'`;
        yield* sql`DELETE FROM exodus_external_mcp_grants WHERE server_id=${serverId}`;
      } else if (!row || row.state === "disconnected") return yield* reject("not_ready");
      else if (change.kind === "decideCall") {
        if (!(yield* approvals.canDecide(request))) return yield* reject("conflict");
      } else if (change.kind === "disconnect") {
        yield* sql`UPDATE exodus_external_mcp_servers SET state='disconnected', credential_ref_json=NULL,
          version=${version}, checked_at=NULL,valid_until=NULL,tools_json='[]' WHERE server_id=${serverId}`;
        yield* sql`DELETE FROM exodus_external_mcp_grants WHERE server_id=${serverId}`;
      } else if (change.kind === "check") {
        if (!probe) return yield* reject("not_ready");
        const { outcome, discovered } = probe;
        const expires =
          outcome === "available" ? DateTime.formatIso(DateTime.add(now, { minutes: 15 })) : null;
        const serialized = yield* saveTools(discovered);
        yield* sql`UPDATE exodus_external_mcp_servers SET state=${outcome},version=${version},checked_at=${time},
          valid_until=${expires},tools_json=${serialized} WHERE server_id=${serverId}`;
        // A new name, changed schema or failed check cannot inherit an earlier approval.
        yield* sql`DELETE FROM exodus_external_mcp_grants AS g WHERE g.server_id=${serverId}
          AND NOT EXISTS (SELECT 1 FROM json_each(${serialized}) t
            WHERE t.value->>'name'=g.tool_name AND t.value->>'signature'=g.signature)`;
      } else {
        yield* replaceBotGrant(sql, row, change, time);
      }
      const value = { serverId, version };
      yield* insertInternalReceipt(
        sql,
        command,
        fingerprint,
        {
          requestId,
          receiptId: ReceiptId.make(command + ":" + requestId),
          createdAt: time,
          outcome: { kind: "success", value },
        },
        { attemptId: null, nativeCommands: [] },
      );
      return value;
    }),
  );
}, Effect.mapError(fault));

/** The names granted here are not a general tool invocation endpoint. */
export const makeExternalMcpRegistry = Effect.fn("ExternalMcp.make")(function* (
  io: DiscoveryIo = liveDiscoveryIo,
) {
  const sql = yield* SqlClient.SqlClient;
  const resolver = Option.getOrUndefined(yield* Effect.serviceOption(SecretResolver));
  const probes = yield* Semaphore.make(1);
  const approvals = makeCallApprovals();

  return ExternalMcpRegistry.of({
    list: Effect.fn("ExternalMcpRegistry.list")(() => listServices(sql, approvals)),
    bot: makeBotAccess(sql, resolver, io, approvals),
    change: Effect.fn("ExternalMcpRegistry.change")(function* (request: ExternalMcpChange) {
      const write = mutate(sql, resolver, io, request, approvals);
      const result = yield* request.change.kind === "check" ? probes.withPermits(1)(write) : write;
      if (request.change.kind === "decideCall") yield* approvals.complete(request);
      else yield* approvals.pending(request.serverId, result.version);
      return result;
    }),
  });
});

export const layer = Layer.effect(ExternalMcpRegistry, makeExternalMcpRegistry());
