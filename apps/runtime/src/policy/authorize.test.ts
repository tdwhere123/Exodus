import assert from "node:assert/strict";
import { test } from "node:test";
import { ErrorCode } from "@exodus/contracts";
import { createMemoryAuditSink } from "./audit.js";
import { createPolicyAuthority, intersectAllowedTools } from "./authority.js";
import { authorizeToolInvocation } from "./authorize.js";
import { createToolCatalog } from "./catalog.js";
import { listAdmissibleTools } from "./visibility.js";
import { runAuthorizedTool } from "./run-authorized.js";
import type { CallerBinding, ToolMetadata } from "./types.js";

const agentCaller: CallerBinding = {
  principalKind: "agent",
  agentId: "agent-1",
  workItemId: "wi-1",
  attemptId: "att-1",
  attemptPolicyRevision: 1,
};

const readPing: ToolMetadata = {
  name: "ping",
  version: "1.0.0",
  schemaHash: "sha-ping-v1",
  riskClass: "read",
  requiredCapabilities: ["tools.basic"],
  safeToReplay: true,
  source: "builtin",
};

const wipe: ToolMetadata = {
  name: "wipe_disk",
  version: "1.0.0",
  schemaHash: "sha-wipe-v1",
  riskClass: "irreversible",
  requiredCapabilities: ["tools.destructive"],
  safeToReplay: false,
  source: "builtin",
};

const netFetch: ToolMetadata = {
  name: "http_fetch",
  version: "1.0.0",
  schemaHash: "sha-fetch-v1",
  riskClass: "network",
  requiredCapabilities: ["net.outbound"],
  safeToReplay: false,
  source: "mcp",
};

function baseAuthority(extra?: Parameters<typeof createPolicyAuthority>[0]) {
  return createPolicyAuthority({
    global: {
      allowedTools: ["ping", "wipe_disk", "http_fetch", "secret_tool"],
      allowedRiskClasses: ["read", "write", "network", "credential", "irreversible"],
      capabilities: ["tools.basic", "tools.destructive", "net.outbound"],
    },
    workspace: {
      allowedTools: ["ping", "wipe_disk", "http_fetch"],
      capabilities: ["tools.basic", "tools.destructive", "net.outbound"],
    },
    agent: {
      allowedTools: ["ping", "http_fetch"],
      capabilities: ["tools.basic", "net.outbound"],
      allowedRiskClasses: ["read", "network"],
    },
    workItem: {
      allowedTools: ["ping", "http_fetch"],
      capabilities: ["tools.basic", "net.outbound"],
    },
    admittedSchemaByTool: {
      ping: "sha-ping-v1",
      http_fetch: "sha-fetch-v1",
    },
    ...extra,
  });
}

test("intersection narrows to tools present in every layer", () => {
  const auth = baseAuthority();
  const { allowed, denied } = intersectAllowedTools(auth.snapshot());
  assert.equal(denied.size, 0);
  assert.deepEqual([...allowed].sort(), ["http_fetch", "ping"]);
  // wipe_disk dropped by agent layer; secret_tool dropped by workspace
  assert.equal(allowed.has("wipe_disk"), false);
  assert.equal(allowed.has("secret_tool"), false);
});

test("explicit deny wins over allowlist intersection", () => {
  const auth = baseAuthority({
    workItem: {
      allowedTools: ["ping", "http_fetch"],
      deniedTools: ["ping"],
      capabilities: ["tools.basic", "net.outbound"],
    },
  });
  const catalog = createToolCatalog([readPing, netFetch]);
  const d = authorizeToolInvocation(auth, catalog, {
    toolName: "ping",
    caller: agentCaller,
  });
  assert.equal(d.status, "denied");
  assert.ok(d.status !== "allowed");
  if (d.status !== "allowed") assert.equal(d.code, ErrorCode.FORBIDDEN);
});

test("explicit tool selection required; catalog registration alone does not admit", () => {
  const auth = baseAuthority();
  const catalog = createToolCatalog([readPing, wipe]);
  // wipe is in catalog but not in agent allowlist
  const d = authorizeToolInvocation(auth, catalog, {
    toolName: "wipe_disk",
    caller: agentCaller,
  });
  assert.equal(d.status, "not_admitted");
});

test("new catalog tool is not auto-granted", () => {
  const auth = baseAuthority();
  const catalog = createToolCatalog([readPing]);
  catalog.register({
    name: "brand_new",
    version: "1.0.0",
    schemaHash: "sha-new",
    riskClass: "read",
    requiredCapabilities: ["tools.basic"],
    safeToReplay: true,
    source: "skill",
  });
  const d = authorizeToolInvocation(auth, catalog, {
    toolName: "brand_new",
    caller: agentCaller,
  });
  assert.equal(d.status, "not_admitted");
});

test("caller binding failure is unbound_caller not denied", () => {
  const auth = baseAuthority();
  const catalog = createToolCatalog([readPing]);
  const d = authorizeToolInvocation(auth, catalog, {
    toolName: "ping",
    caller: { principalKind: "agent" },
  });
  assert.equal(d.status, "unbound_caller");
  assert.ok(d.status !== "allowed");
  if (d.status !== "allowed") assert.equal(d.code, ErrorCode.UNAUTHORIZED);
});

test("worker caller requires workerId and agentId", () => {
  const auth = baseAuthority({
    worker: {
      allowedTools: ["ping"],
      capabilities: ["tools.basic"],
      allowedRiskClasses: ["read"],
    },
  });
  const catalog = createToolCatalog([readPing]);
  const missing = authorizeToolInvocation(auth, catalog, {
    toolName: "ping",
    caller: { principalKind: "worker", agentId: "agent-1" },
  });
  assert.equal(missing.status, "unbound_caller");
  const ok = authorizeToolInvocation(auth, catalog, {
    toolName: "ping",
    caller: {
      principalKind: "worker",
      agentId: "agent-1",
      workerId: "w-1",
      workItemId: "wi-1",
    },
  });
  assert.equal(ok.status, "allowed");
});

test("worker layer further narrows effective tools", () => {
  const auth = baseAuthority({
    worker: {
      allowedTools: ["ping"],
      capabilities: ["tools.basic"],
      allowedRiskClasses: ["read"],
    },
  });
  const catalog = createToolCatalog([readPing, netFetch]);
  const fetch = authorizeToolInvocation(auth, catalog, {
    toolName: "http_fetch",
    caller: {
      principalKind: "worker",
      agentId: "agent-1",
      workerId: "w-1",
    },
  });
  assert.equal(fetch.status, "not_admitted");
});

test("risk class rejection is risk_rejected distinct from not_admitted", () => {
  const auth = createPolicyAuthority({
    global: {
      allowedTools: ["http_fetch"],
      allowedRiskClasses: ["read"],
      capabilities: ["net.outbound"],
    },
    workspace: {
      allowedTools: ["http_fetch"],
      capabilities: ["net.outbound"],
    },
    agent: {
      allowedTools: ["http_fetch"],
      capabilities: ["net.outbound"],
    },
    workItem: {
      allowedTools: ["http_fetch"],
      capabilities: ["net.outbound"],
    },
    admittedSchemaByTool: { http_fetch: "sha-fetch-v1" },
  });
  const catalog = createToolCatalog([netFetch]);
  const d = authorizeToolInvocation(auth, catalog, {
    toolName: "http_fetch",
    caller: agentCaller,
  });
  assert.equal(d.status, "risk_rejected");
  assert.ok(d.status !== "allowed");
  if (d.status !== "allowed") assert.equal(d.code, ErrorCode.FORBIDDEN);
});

test("missing capability uses UNSUPPORTED_CAPABILITY", () => {
  const auth = createPolicyAuthority({
    global: {
      allowedTools: ["http_fetch"],
      capabilities: ["tools.basic"],
    },
    workspace: { allowedTools: ["http_fetch"], capabilities: ["tools.basic"] },
    agent: { allowedTools: ["http_fetch"], capabilities: ["tools.basic"] },
    workItem: { allowedTools: ["http_fetch"], capabilities: ["tools.basic"] },
    admittedSchemaByTool: { http_fetch: "sha-fetch-v1" },
  });
  const catalog = createToolCatalog([netFetch]);
  const d = authorizeToolInvocation(auth, catalog, {
    toolName: "http_fetch",
    caller: agentCaller,
  });
  assert.equal(d.status, "capability_missing");
  assert.ok(d.status !== "allowed");
  if (d.status !== "allowed") assert.equal(d.code, ErrorCode.UNSUPPORTED_CAPABILITY);
});

test("unknown tool status distinct from not_admitted", () => {
  const auth = baseAuthority();
  const catalog = createToolCatalog([readPing]);
  const d = authorizeToolInvocation(auth, catalog, {
    toolName: "no_such_tool",
    caller: agentCaller,
  });
  assert.equal(d.status, "unknown_tool");
  assert.ok(d.status !== "allowed");
  if (d.status !== "allowed") assert.equal(d.code, ErrorCode.TOOL_UNAVAILABLE);
});

test("revoke blocks new invokes with status revoked", async () => {
  const auth = baseAuthority();
  const catalog = createToolCatalog([readPing]);
  const audit = createMemoryAuditSink();
  const before = authorizeToolInvocation(
    auth,
    catalog,
    { toolName: "ping", caller: agentCaller, channel: "test" },
    audit,
  );
  assert.equal(before.status, "allowed");
  auth.revoke();
  const after = authorizeToolInvocation(
    auth,
    catalog,
    { toolName: "ping", caller: agentCaller, channel: "test" },
    audit,
  );
  assert.equal(after.status, "revoked");
  assert.equal(after.status === "revoked" && after.code, ErrorCode.FORBIDDEN);
  assert.ok(after.policyRevision > before.policyRevision);

  // runAuthorizedTool also refuses after revoke
  const run = await runAuthorizedTool(auth, catalog, {
    toolName: "ping",
    caller: agentCaller,
    channel: "test",
    args: {},
    execute: async () => "should-not",
    audit,
  });
  assert.equal(run.ok, false);
  if (!run.ok) assert.equal(run.decision.status, "revoked");
});

test("schema change voids prior admission (re-admit required)", () => {
  const auth = baseAuthority();
  const catalog = createToolCatalog([readPing]);
  // Simulate tool metadata schema change after prior admission
  catalog.register({ ...readPing, schemaHash: "sha-ping-v2", version: "1.1.0" });
  const d = authorizeToolInvocation(auth, catalog, {
    toolName: "ping",
    caller: agentCaller,
  });
  assert.equal(d.status, "schema_mismatch");
  assert.ok(d.status !== "allowed");
  if (d.status !== "allowed") assert.equal(d.code, ErrorCode.APPROVAL_REQUIRED);

  auth.admitToolSchema("ping", "sha-ping-v2");
  const ok = authorizeToolInvocation(auth, catalog, {
    toolName: "ping",
    caller: agentCaller,
  });
  assert.equal(ok.status, "allowed");
});

test("listAdmissibleTools hides non-admitted and schema-mismatched tools", () => {
  const auth = baseAuthority();
  const catalog = createToolCatalog([
    readPing,
    wipe,
    netFetch,
    {
      name: "secret_tool",
      version: "1",
      schemaHash: "x",
      riskClass: "credential",
      requiredCapabilities: [],
      safeToReplay: false,
      source: "hidden",
    },
  ]);
  const listed = listAdmissibleTools(auth, catalog, agentCaller).map((t) => t.name);
  assert.deepEqual(listed, ["http_fetch", "ping"]);
  assert.equal(listed.includes("wipe_disk"), false);
  assert.equal(listed.includes("secret_tool"), false);

  catalog.register({ ...readPing, schemaHash: "changed" });
  const afterChange = listAdmissibleTools(auth, catalog, agentCaller).map((t) => t.name);
  assert.deepEqual(afterChange, ["http_fetch"]);
});

test("audit sink records every decision", () => {
  const auth = baseAuthority();
  const catalog = createToolCatalog([readPing]);
  const audit = createMemoryAuditSink();
  authorizeToolInvocation(
    auth,
    catalog,
    { toolName: "ping", caller: agentCaller, channel: "unit" },
    audit,
  );
  authorizeToolInvocation(
    auth,
    catalog,
    { toolName: "missing", caller: agentCaller, channel: "unit" },
    audit,
  );
  assert.equal(audit.list().length, 2);
  assert.equal(audit.list()[0]!.decision.status, "allowed");
  assert.equal(audit.list()[1]!.decision.status, "unknown_tool");
});

test("keys are not policy: having credential capability material is orthogonal", () => {
  // Policy allow does not imply secrets; this test only asserts admission is independent.
  const auth = baseAuthority();
  const catalog = createToolCatalog([readPing]);
  const d = authorizeToolInvocation(auth, catalog, {
    toolName: "ping",
    caller: agentCaller,
  });
  assert.equal(d.status, "allowed");
  // No credential material is consulted — authorize path has no vault/key API.
  assert.equal("vault" in (d as object), false);
});

test("already-allowed single invoke completes even if revoke happens after gate", async () => {
  const auth = baseAuthority();
  const catalog = createToolCatalog([readPing]);
  let resolveExec!: () => void;
  const gate = new Promise<void>((r) => {
    resolveExec = r;
  });
  const running = runAuthorizedTool(auth, catalog, {
    toolName: "ping",
    caller: agentCaller,
    channel: "inflight",
    args: {},
    execute: async () => {
      await gate;
      return "done";
    },
  });
  // Revoke while execute is in flight — contract: do not tear this single invoke.
  auth.revoke();
  resolveExec();
  const finished = await running;
  assert.equal(finished.ok, true);
  if (finished.ok) assert.equal(finished.result, "done");

  // Next invoke must fail
  const next = await runAuthorizedTool(auth, catalog, {
    toolName: "ping",
    caller: agentCaller,
    channel: "inflight",
    args: {},
    execute: async () => "nope",
  });
  assert.equal(next.ok, false);
  if (!next.ok) assert.equal(next.decision.status, "revoked");
});
