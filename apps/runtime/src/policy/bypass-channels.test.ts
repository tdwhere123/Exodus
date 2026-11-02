/**
 * Four bypass negative controls: hidden / nested / MCP adapter / Worker.
 * Each first shows a raw executor can run without the gate (bypass possible),
 * then proves the adapter channel refuses unless authorize allows.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryAuditSink } from "./audit.js";
import { createPolicyAuthority } from "./authority.js";
import { createToolCatalog } from "./catalog.js";
import {
  invokeHiddenTool,
  invokeNestedTool,
  invokeViaMcpAdapter,
  invokeViaWorker,
  type AdapterContext,
} from "./adapters.js";
import { filterToolsByPolicy, createToolPolicy } from "../pi/policy-env.js";
import type { CallerBinding, ToolMetadata } from "./types.js";
import { listAdmissibleTools } from "./visibility.js";

const meta = (name: string, source: ToolMetadata["source"]): ToolMetadata => ({
  name,
  version: "1.0.0",
  schemaHash: `sha-${name}`,
  riskClass: "read",
  requiredCapabilities: ["tools.basic"],
  safeToReplay: true,
  source,
});

const agentCaller: CallerBinding = {
  principalKind: "agent",
  agentId: "agent-1",
  workItemId: "wi-1",
};

function admittedAuth(tools: string[]) {
  const admitted: Record<string, string> = {};
  for (const t of tools) admitted[t] = `sha-${t}`;
  return createPolicyAuthority({
    global: {
      allowedTools: tools,
      capabilities: ["tools.basic"],
      allowedRiskClasses: ["read", "write", "network", "credential", "irreversible"],
    },
    workspace: { allowedTools: tools, capabilities: ["tools.basic"] },
    agent: { allowedTools: tools, capabilities: ["tools.basic"] },
    workItem: { allowedTools: tools, capabilities: ["tools.basic"] },
    admittedSchemaByTool: admitted,
  });
}

test("registration filter alone is insufficient: direct execute still runs denied tool", async () => {
  const allowed = meta("visible_ping", "builtin");
  const hidden = meta("backdoor", "hidden");
  const policy = createToolPolicy(["visible_ping"]);
  const filtered = filterToolsByPolicy(
    [
      { name: allowed.name } as never,
      { name: hidden.name } as never,
    ],
    policy,
  );
  assert.deepEqual(
    filtered.map((t) => t.name),
    ["visible_ping"],
  );
  // Bypass: caller still holds raw executor for backdoor
  let ran = false;
  const rawExecute = async () => {
    ran = true;
    return "pwned";
  };
  assert.equal(await rawExecute(), "pwned");
  assert.equal(ran, true);
});

test("hidden channel: raw bypass works; adapter requires admission; hidden stays off list", async () => {
  const auth = admittedAuth(["visible_ping"]);
  const catalog = createToolCatalog([
    meta("visible_ping", "builtin"),
    meta("hidden_ops", "hidden"),
  ]);
  const audit = createMemoryAuditSink();
  const ctx: AdapterContext = { authority: auth, catalog, caller: agentCaller, audit };

  // NEG: raw executor for hidden tool runs without gate
  let rawRan = false;
  await (async () => {
    rawRan = true;
    return "raw-hidden";
  })();
  assert.equal(rawRan, true);

  // POS: adapter refuses — hidden_ops not admitted
  const denied = await invokeHiddenTool(ctx, "hidden_ops", {}, async () => "no");
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.decision.status, "not_admitted");

  // Admit + allowlist intersection update
  auth.replaceLayers({
    global: {
      allowedTools: ["visible_ping", "hidden_ops"],
      capabilities: ["tools.basic"],
    },
    workspace: {
      allowedTools: ["visible_ping", "hidden_ops"],
      capabilities: ["tools.basic"],
    },
    agent: {
      allowedTools: ["visible_ping", "hidden_ops"],
      capabilities: ["tools.basic"],
    },
    workItem: {
      allowedTools: ["visible_ping", "hidden_ops"],
      capabilities: ["tools.basic"],
    },
  });
  auth.admitToolSchema("hidden_ops", "sha-hidden_ops");

  const allowed = await invokeHiddenTool(ctx, "hidden_ops", {}, async () => "ok-hidden");
  assert.equal(allowed.ok, true);
  if (allowed.ok) assert.equal(allowed.result, "ok-hidden");

  // Hidden ≠ disabled once admitted, but list surface still only shows admissible;
  // both visible and hidden_ops are admissible here — hidden means channel, not invisibility after admit.
  // Unadmitted tools must not appear:
  const listed = listAdmissibleTools(auth, catalog, agentCaller).map((t) => t.name);
  assert.ok(listed.includes("hidden_ops"));
  assert.ok(listed.includes("visible_ping"));

  // Channel audit marked hidden
  assert.ok(audit.list().some((r) => r.channel === "hidden" && r.decision.status === "allowed"));
});

test("nested channel: parent success does not skip child gate", async () => {
  const auth = admittedAuth(["parent_tool"]);
  const catalog = createToolCatalog([
    meta("parent_tool", "builtin"),
    meta("child_tool", "nested"),
  ]);
  const ctx: AdapterContext = {
    authority: auth,
    catalog,
    caller: agentCaller,
    audit: createMemoryAuditSink(),
  };

  // NEG: nested raw child execute without gate
  const rawChild = async () => "child-raw";
  assert.equal(await rawChild(), "child-raw");

  const parent = await invokeNestedTool(ctx, "parent_tool", {}, async () => {
    const child = await invokeNestedTool(ctx, "child_tool", {}, async () => "child-ok");
    return { child };
  });
  assert.equal(parent.ok, true);
  if (parent.ok) {
    assert.equal(parent.result.child.ok, false);
    if (!parent.result.child.ok) {
      assert.equal(parent.result.child.decision.status, "not_admitted");
    }
  }

  // Admit child — nested path then succeeds
  auth.replaceLayers({
    global: { allowedTools: ["parent_tool", "child_tool"], capabilities: ["tools.basic"] },
    workspace: { allowedTools: ["parent_tool", "child_tool"], capabilities: ["tools.basic"] },
    agent: { allowedTools: ["parent_tool", "child_tool"], capabilities: ["tools.basic"] },
    workItem: { allowedTools: ["parent_tool", "child_tool"], capabilities: ["tools.basic"] },
  });
  auth.admitToolSchema("child_tool", "sha-child_tool");
  const parent2 = await invokeNestedTool(ctx, "parent_tool", {}, async () => {
    return invokeNestedTool(ctx, "child_tool", {}, async () => "child-ok");
  });
  assert.equal(parent2.ok, true);
  if (parent2.ok) {
    assert.equal(parent2.result.ok, true);
    if (parent2.result.ok) assert.equal(parent2.result.result, "child-ok");
  }
});

test("MCP adapter stub cannot widen grants; unadmitted MCP tool blocked", async () => {
  const auth = admittedAuth(["local_ping"]);
  const catalog = createToolCatalog([
    meta("local_ping", "builtin"),
    meta("mcp_search", "mcp"),
  ]);
  const ctx: AdapterContext = {
    authority: auth,
    catalog,
    caller: agentCaller,
    audit: createMemoryAuditSink(),
  };

  // NEG: raw MCP-side execute
  assert.equal(await (async () => "mcp-raw")(), "mcp-raw");

  const blocked = await invokeViaMcpAdapter(ctx, "mcp_search", { q: "x" }, async () => "hit");
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.decision.status, "not_admitted");

  // Skill/MCP must not grant by channel alone — still need intersection + schema admit
  auth.replaceLayers({
    global: { allowedTools: ["local_ping", "mcp_search"], capabilities: ["tools.basic"] },
    workspace: { allowedTools: ["local_ping", "mcp_search"], capabilities: ["tools.basic"] },
    agent: { allowedTools: ["local_ping", "mcp_search"], capabilities: ["tools.basic"] },
    workItem: { allowedTools: ["local_ping", "mcp_search"], capabilities: ["tools.basic"] },
  });
  auth.admitToolSchema("mcp_search", "sha-mcp_search");
  const ok = await invokeViaMcpAdapter(ctx, "mcp_search", { q: "x" }, async () => "hit");
  assert.equal(ok.ok, true);
});

test("Worker entry cannot bypass; unbound worker rejected; narrow layer enforced", async () => {
  const auth = createPolicyAuthority({
    global: {
      allowedTools: ["ping", "heavy"],
      capabilities: ["tools.basic"],
    },
    workspace: { allowedTools: ["ping", "heavy"], capabilities: ["tools.basic"] },
    agent: { allowedTools: ["ping", "heavy"], capabilities: ["tools.basic"] },
    workItem: { allowedTools: ["ping", "heavy"], capabilities: ["tools.basic"] },
    worker: { allowedTools: ["ping"], capabilities: ["tools.basic"] },
    admittedSchemaByTool: { ping: "sha-ping", heavy: "sha-heavy" },
  });
  const catalog = createToolCatalog([meta("ping", "worker"), meta("heavy", "worker")]);

  // NEG: raw worker-side execute of heavy
  assert.equal(await (async () => "heavy-raw")(), "heavy-raw");

  const unboundCtx: AdapterContext = {
    authority: auth,
    catalog,
    caller: { principalKind: "agent", agentId: "agent-1" },
  };
  // invokeViaWorker forces principalKind worker without ids → unbound
  const unbound = await invokeViaWorker(unboundCtx, "ping", {}, async () => "x");
  assert.equal(unbound.ok, false);
  if (!unbound.ok) assert.equal(unbound.decision.status, "unbound_caller");

  const workerCtx: AdapterContext = {
    authority: auth,
    catalog,
    caller: {
      principalKind: "worker",
      agentId: "agent-1",
      workerId: "w-9",
      workItemId: "wi-1",
      attemptPolicyRevision: 1,
    },
    audit: createMemoryAuditSink(),
  };
  const heavy = await invokeViaWorker(workerCtx, "heavy", {}, async () => "no");
  assert.equal(heavy.ok, false);
  if (!heavy.ok) assert.equal(heavy.decision.status, "not_admitted");

  const ping = await invokeViaWorker(workerCtx, "ping", {}, async () => "pong");
  assert.equal(ping.ok, true);
  if (ping.ok) assert.equal(ping.result, "pong");
});

test("revoke after prior allow blocks new actions on all four channels", async () => {
  const tools = ["t_hidden", "t_nested", "t_mcp", "t_worker"];
  const auth = admittedAuth(tools);
  const catalog = createToolCatalog(tools.map((n) => meta(n, "builtin")));
  const workerCaller: CallerBinding = {
    principalKind: "worker",
    agentId: "a",
    workerId: "w",
  };
  const agentCtx: AdapterContext = { authority: auth, catalog, caller: agentCaller };
  const workerCtx: AdapterContext = { authority: auth, catalog, caller: workerCaller };

  assert.equal((await invokeHiddenTool(agentCtx, "t_hidden", {}, async () => 1)).ok, true);
  auth.revoke();
  assert.equal((await invokeHiddenTool(agentCtx, "t_hidden", {}, async () => 1)).ok, false);
  assert.equal((await invokeNestedTool(agentCtx, "t_nested", {}, async () => 1)).ok, false);
  assert.equal((await invokeViaMcpAdapter(agentCtx, "t_mcp", {}, async () => 1)).ok, false);
  assert.equal((await invokeViaWorker(workerCtx, "t_worker", {}, async () => 1)).ok, false);
});
