import { assert, it } from "@effect/vitest";
import { SecretProviderId } from "@exodus/contracts/access";
import { BotId, RequestId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpChange } from "@exodus/contracts/protocol/mcp";
import { EXODUS_EXTERNAL_MCP_METHODS } from "@exodus/contracts/protocol/rpc";
import { SecretResolver } from "@exodus/secret-provider-core/server/SecretResolver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import type { DiscoveryIo } from "../../../src/access/external-mcp/discovery.ts";
import {
  ExternalMcpRegistry,
  makeExternalMcpRegistry,
} from "../../../src/access/external-mcp/registry.ts";
import { resolveFrozenToolIds } from "../../../src/execution/context/frozenToolAdmission.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { makeExternalMcpHandlers } from "../../../src/transport/ws/handlers/externalMcpHandlers.ts";

const botId = BotId.make("one");
const at = "2026-12-13T08:00:00.000Z";
const credential = { provider: SecretProviderId.make("test"), reference: "fixture-account" };
const configure = {
  kind: "configure",
  name: "Books",
  endpoint: "https://books.example/mcp",
  credential,
} as const;
const check = { kind: "check" } as const;
const grant = { kind: "grant", botId, tools: ["find"] } as const;
const disconnect = { kind: "disconnect" } as const;
const req = (
  version: number,
  change: ExternalMcpChange["change"],
  id = change.kind + "-" + version,
): ExternalMcpChange => ({
  requestId: RequestId.make(id),
  serverId: "books",
  expectedVersion: version,
  change,
});

const setup = Effect.fn("Test.externalMcp")(function* (options?: {
  beforeList?: Effect.Effect<void>;
  allowCall?: boolean;
}) {
  yield* TestClock.setTime(Date.parse(at));
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_bots (bot_id,name,identity_color,lifecycle,version,created_at,updated_at)
   VALUES ('one','One','blue','active',1,${at},${at}), ('two','Two','blue','active',1,${at},${at})`;
  const calls: string[] = [];
  const state = {
    available: true,
    status: 200,
    changed: false,
    cycle: false,
    callStatus: 200,
    output: "neutral review",
  };
  const resolver = SecretResolver.of({
    read: (refs, options) => {
      assert.deepEqual(refs, [credential]);
      assert.equal(options?.fresh, true);
      return Effect.succeed([state.available ? "synthetic-key" : undefined]);
    },
    label: () => Effect.succeed("fixture"),
    invalidate: () => Effect.void,
  });
  const io: DiscoveryIo = {
    resolve: () => Effect.succeed(["93.184.216.34"]),
    send: (input) =>
      Effect.gen(function* () {
        assert.equal(input.url, configure.endpoint);
        assert.equal(input.headers.authorization, "Bearer synthetic-key");
        assert.deepEqual(input.addresses, ["93.184.216.34"]);
        const body = input.body ? JSON.parse(input.body) : { method: "DELETE" };
        const method = body.method;
        calls.push(method);
        if (method !== "initialize") {
          assert.equal(input.headers["mcp-session-id"], "fixture-session");
          assert.equal(input.headers["mcp-protocol-version"], "2025-11-25");
        }
        assert.ok(
          ["initialize", "notifications/initialized", "tools/list", "DELETE"].includes(method) ||
            (options?.allowCall === true && method === "tools/call"),
        );
        if (method === "tools/list" && options?.beforeList) yield* options.beforeList;
        if (method === "tools/call")
          assert.deepEqual(body.params, { name: "find", arguments: { q: "test books" } });
        const page2 = body.params?.cursor === "next";
        const result =
          method === "initialize"
            ? { protocolVersion: "2025-11-25", capabilities: { tools: {} } }
            : method === "tools/call"
              ? {
                  isError: false,
                  content: [
                    { type: "text", text: state.output },
                    { type: "image", data: "opaque" },
                  ],
                  structuredContent: { found: 1 },
                  _meta: { private: "synthetic-key" },
                }
              : {
                  tools: [
                    {
                      name: page2 ? "lookup" : "find",
                      inputSchema: {
                        type: "object",
                        properties: state.changed ? { n: { type: "string" } } : {},
                      },
                    },
                  ],
                  ...(page2 && !state.cycle ? {} : { nextCursor: "next" }),
                };
        const sse = method === "tools/list";
        const rpc = JSON.stringify({ id: body.id, jsonrpc: "2.0", result });
        return {
          status:
            method === "notifications/initialized"
              ? 202
              : method === "tools/list"
                ? state.status
                : method === "tools/call"
                  ? state.callStatus
                  : 200,
          headers: {
            "content-type": sse ? "text/event-stream" : "application/json",
            "mcp-session-id": "fixture-session",
          },
          body: new TextEncoder().encode(sse ? "data: " + rpc + "\n\n" : rpc),
        };
      }),
  };
  const registry = yield* makeExternalMcpRegistry(io).pipe(
    Effect.provideService(SecretResolver, resolver),
  );
  const handlers = yield* makeExternalMcpHandlers().pipe(
    Effect.provideService(ExternalMcpRegistry, registry),
  );
  const list = handlers[EXODUS_EXTERNAL_MCP_METHODS.list]().pipe(
    Effect.map((view) => view.servers[0]),
  );
  return {
    sql,
    calls,
    state,
    list,
    bot: registry.bot,
    reopen: makeExternalMcpRegistry(io).pipe(Effect.provideService(SecretResolver, resolver)),
    change: handlers[EXODUS_EXTERNAL_MCP_METHODS.change],
  };
});

it.effect(
  "configures without calling a service; checks only the catalog, and retains only unchanged explicit grants",
  () =>
    Effect.gen(function* () {
      const { sql, calls, change, list, state } = yield* setup();
      const configured = yield* change(req(0, configure));
      assert.deepEqual(yield* change(req(0, configure)), configured);
      assert.equal((yield* list)?.state, "unchecked");
      assert.deepEqual(calls, []);
      assert.isTrue((yield* change(req(1, grant)).pipe(Effect.result))._tag === "Failure");
      const checked = yield* change(req(1, check));
      assert.deepEqual(yield* change(req(1, check)), checked);
      assert.deepEqual(calls, [
        "initialize",
        "notifications/initialized",
        "tools/list",
        "tools/list",
        "DELETE",
      ]);
      assert.deepEqual((yield* list)?.tools, ["find", "lookup"]);
      assert.deepEqual((yield* list)?.grants, []);
      yield* change(req(2, grant));
      assert.deepEqual((yield* list)?.grants, [{ botId, tools: ["find"] }]);
      yield* change(req(3, check));
      assert.deepEqual((yield* list)?.grants, [{ botId, tools: ["find"] }]);
      yield* sql`UPDATE exodus_bots SET lifecycle='archived' WHERE bot_id='one'`;
      assert.deepEqual((yield* list)?.grants, []);
      yield* sql`UPDATE exodus_bots SET lifecycle='active' WHERE bot_id='one'`;
      state.changed = true;
      yield* change(req(4, check));
      assert.deepEqual((yield* list)?.grants, []);
      yield* change(req(5, { ...grant, tools: ["lookup", "find"] }));
      assert.deepEqual((yield* list)?.grants, [{ botId, tools: ["find", "lookup"] }]);
      yield* change(req(6, { ...grant, tools: [] }));
      assert.deepEqual((yield* list)?.grants, []);
      const persisted = JSON.stringify([
        yield* sql`SELECT * FROM exodus_external_mcp_servers`,
        yield* sql`SELECT * FROM exodus_command_receipts`,
      ]);
      assert.notInclude(persisted, "synthetic-key");
      assert.notInclude(persisted, "fixture-session");
      assert.notInclude(JSON.stringify(yield* list), credential.reference);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "withdraws tool availability on expiration, invalid configuration, failure and disconnect",
  () =>
    Effect.gen(function* () {
      const { sql, calls, change, list, state } = yield* setup();
      assert.equal(
        (yield* change(req(0, { ...configure, endpoint: "http://books.example/mcp" })).pipe(
          Effect.result,
        ))._tag,
        "Failure",
      );
      yield* change(req(0, configure));
      yield* change(req(1, check));
      yield* change(req(2, grant));
      yield* TestClock.adjust("16 minutes");
      assert.equal((yield* list)?.state, "expired");
      assert.deepEqual((yield* list)?.tools, []);
      assert.deepEqual((yield* list)?.grants, []);
      assert.equal((yield* change(req(3, grant)).pipe(Effect.result))._tag, "Failure");
      const requests = calls.length;
      state.available = false;
      yield* change(req(3, check));
      assert.equal(calls.length, requests);
      assert.equal((yield* list)?.state, "authorization_required");
      state.available = true;
      yield* change(req(4, check));
      assert.deepEqual((yield* list)?.grants, []);
      yield* change(req(5, { ...grant, tools: ["lookup", "find"] }));
      assert.deepEqual((yield* list)?.grants, [{ botId, tools: ["find", "lookup"] }]);
      state.status = 503;
      yield* change(req(6, check));
      assert.equal((yield* list)?.state, "unavailable");
      assert.deepEqual((yield* list)?.tools, []);
      state.status = 401;
      yield* change(req(7, check));
      assert.equal((yield* list)?.state, "authorization_required");
      state.status = 200;
      state.cycle = true;
      yield* change(req(8, check));
      assert.equal((yield* list)?.state, "unavailable");
      yield* change(req(9, disconnect));
      assert.equal((yield* list)?.state, "disconnected");
      assert.deepEqual(yield* sql`SELECT credential_ref_json FROM exodus_external_mcp_servers`, [
        { credential_ref_json: null },
      ]);
      assert.deepEqual(yield* sql`SELECT * FROM exodus_external_mcp_grants`, []);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "does not republish stale results or make a second request after a concurrent disconnect",
  () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();
      const { calls, change, list } = yield* setup({
        beforeList: Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(released)),
        ),
      });
      yield* change(req(0, configure));
      const pending = yield* change(req(1, check)).pipe(Effect.result, Effect.forkChild);
      yield* Deferred.await(entered);
      yield* change(req(1, disconnect));
      yield* Deferred.succeed(released, undefined);
      assert.equal((yield* Fiber.join(pending))._tag, "Failure");
      assert.equal((yield* list)?.state, "disconnected");
      assert.deepEqual(calls, ["initialize", "notifications/initialized", "tools/list"]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const scope = { botId, live: Effect.succeed(true) };
const target = { serverId: "books", version: 3, tool: "find" };
const call = { requestId: "call-1", argumentsJson: '{"q":"test books"}' };
const authorized = Effect.fn("Test.grantMcp")(function* (beforeList?: Effect.Effect<void>) {
  const fixture = yield* setup({ allowCall: true, ...(beforeList ? { beforeList } : {}) });
  yield* fixture.change(req(0, configure));
  yield* fixture.change(req(1, check));
  yield* fixture.change(req(2, grant));
  return fixture;
});

it.effect(
  "admits only active grants in Bot runs, not Workers, and respects a narrower ceiling",
  () =>
    Effect.gen(function* () {
      const { sql, change } = yield* authorized();
      const admitted = (
        kind: "bot_main" | "room_member" | "bot_fork" | "ephemeral_worker",
        id = botId,
      ) =>
        resolveFrozenToolIds({ kind, botId: id, grantedProjectId: null }).pipe(
          Effect.map((ids) => ids.filter((id) => id.startsWith("mcp__exodus__exodus_mcp_"))),
        );
      const tools = ["mcp__exodus__exodus_mcp_tools", "mcp__exodus__exodus_mcp_call"];
      assert.deepEqual(yield* admitted("bot_main"), tools);
      assert.deepEqual(yield* admitted("room_member"), tools);
      assert.deepEqual(yield* admitted("bot_fork"), tools);
      assert.deepEqual(yield* admitted("ephemeral_worker"), []);
      assert.deepEqual(yield* admitted("bot_main", BotId.make("two")), []);
      assert.deepEqual(
        yield* resolveFrozenToolIds({
          kind: "bot_main",
          botId,
          grantedProjectId: null,
          requestedToolIds: [],
        }),
        [],
      );
      yield* sql`UPDATE exodus_bots SET lifecycle='archived' WHERE bot_id='one'`;
      assert.deepEqual(yield* admitted("bot_main"), []);
      yield* sql`UPDATE exodus_bots SET lifecycle='active' WHERE bot_id='one'`;
      yield* change(req(3, disconnect));
      assert.deepEqual(yield* admitted("bot_main"), []);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "lists only granted names, fetches one schema, and dispatches at most once across a reopen",
  () =>
    Effect.gen(function* () {
      const { sql, bot, calls, reopen } = yield* authorized();
      assert.deepEqual(yield* bot.tools(scope), {
        tools: [{ ...target, service: "Books" }],
        truncated: false,
      });
      const schema = yield* bot.use(scope, target);
      assert.deepEqual(JSON.parse(schema.untrustedData), { type: "object", properties: {} });
      assert.isFalse(calls.includes("tools/call"));
      const results = yield* Effect.all(
        [
          bot.use(scope, target, call).pipe(Effect.result),
          bot.use(scope, target, call).pipe(Effect.result),
        ],
        { concurrency: 2 },
      );
      assert.equal(results.filter((r) => r._tag === "Success").length, 1);
      for (const r of results) {
        if (r._tag === "Success") {
          assert.equal(r.success.isError, false);
          assert.deepEqual(JSON.parse(r.success.untrustedData), {
            text: ["neutral review"],
            omittedNonText: 1,
            structuredContent: { found: 1 },
          });
        } else assert.equal(r.failure, "already_requested");
      }
      const restarted = yield* reopen;
      assert.equal(
        yield* restarted.bot.use(scope, target, call).pipe(Effect.flip),
        "already_requested",
      );
      assert.equal(calls.filter((c) => c === "tools/call").length, 1);
      const receipts = JSON.stringify(yield* sql`SELECT * FROM exodus_command_receipts`);
      for (const hidden of ["test books", "synthetic-key", "neutral review", "fixture-session"])
        assert.notInclude(receipts, hidden);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "denies stale versions, missing grants, invalid arguments, stopped runs and expired grants before contacting the service",
  () =>
    Effect.gen(function* () {
      const { bot, calls, change } = yield* authorized();
      const sent = calls.length;
      assert.equal(
        yield* bot.use({ ...scope, botId: BotId.make("two") }, target, call).pipe(Effect.flip),
        "not_granted",
      );
      assert.equal(
        yield* bot.use({ ...scope, live: Effect.succeed(false) }, target, call).pipe(Effect.flip),
        "not_granted",
      );
      assert.equal(
        yield* bot.use(scope, { ...target, version: 2 }, call).pipe(Effect.flip),
        "not_granted",
      );
      assert.equal(
        yield* bot.use(scope, { ...target, tool: "lookup" }, call).pipe(Effect.flip),
        "not_granted",
      );
      assert.equal(
        yield* bot.use(scope, target, { ...call, argumentsJson: "[]" }).pipe(Effect.flip),
        "invalid_request",
      );
      yield* TestClock.adjust("16 minutes");
      assert.deepEqual((yield* bot.tools(scope)).tools, []);
      assert.equal(yield* bot.use(scope, target, call).pipe(Effect.flip), "not_granted");
      yield* change(req(3, disconnect));
      assert.equal(yield* bot.use(scope, target, call).pipe(Effect.flip), "not_granted");
      assert.equal(calls.length, sent);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("checks the catalog on the calling session and refuses changed input contracts", () =>
  Effect.gen(function* () {
    const { bot, calls, state, list } = yield* authorized();
    state.changed = true;
    assert.equal(yield* bot.use(scope, target, call).pipe(Effect.flip), "unavailable");
    assert.isFalse(calls.includes("tools/call"));
    assert.deepEqual((yield* list)?.grants, []);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("drops a revoked grant during schema lookup without sending the invocation", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let hold = false;
    const { bot, calls, change } = yield* authorized(
      Effect.suspend(() =>
        hold
          ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
          : Effect.void,
      ),
    );
    hold = true;
    const pending = yield* bot.use(scope, target, call).pipe(Effect.result, Effect.forkChild);
    yield* Deferred.await(entered);
    yield* change(req(3, { ...grant, tools: [] }));
    yield* Deferred.succeed(release, undefined);
    assert.equal((yield* Fiber.join(pending))._tag, "Failure");
    assert.isFalse(calls.includes("tools/call"));
    assert.deepEqual((yield* bot.tools(scope)).tools, []);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("does not repeat an unknown outcome after re-check and explicit regrant", () =>
  Effect.gen(function* () {
    const { bot, calls, state, change, list } = yield* authorized();
    state.callStatus = 503;
    assert.equal(yield* bot.use(scope, target, call).pipe(Effect.flip), "unavailable");
    assert.equal((yield* list)?.state, "unavailable");
    assert.deepEqual((yield* bot.tools(scope)).tools, []);
    state.callStatus = 200;
    yield* change(req(4, check));
    yield* change(req(5, grant));
    assert.equal(
      yield* bot.use(scope, { ...target, version: 6 }, call).pipe(Effect.flip),
      "already_requested",
    );
    assert.equal(calls.filter((c) => c === "tools/call").length, 1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "stops distributing tools on authorization loss and never returns credentials or transport metadata",
  () =>
    Effect.gen(function* () {
      const { bot, calls, state, change, list } = yield* authorized();
      state.available = false;
      assert.equal(yield* bot.use(scope, target, call).pipe(Effect.flip), "authorization_required");
      assert.equal((yield* list)?.state, "authorization_required");
      assert.isFalse(calls.includes("tools/call"));
      state.available = true;
      yield* change(req(4, check));
      yield* change(req(5, grant));
      state.output = "synthetic-key";
      assert.equal(
        yield* bot.use(scope, { ...target, version: 6 }, call).pipe(Effect.flip),
        "unavailable",
      );
      assert.deepEqual((yield* bot.tools(scope)).tools, []);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
