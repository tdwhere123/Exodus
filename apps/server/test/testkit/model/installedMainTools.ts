// @effect-diagnostics nodeBuiltinImport:off -- Also runs in the installed desktop smoke without Vitest.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import pins from "../../../../../pins.json" with { type: "json" };
import * as Schema from "effect/Schema";
import { startLocalModelEndpoint, type ModelReply } from "./localModelEndpoint.ts";

const decodeRequest = Schema.decodeUnknownSync(
  Schema.Struct({
    tools: Schema.optionalKey(
      Schema.Array(Schema.Struct({ function: Schema.Struct({ name: Schema.String }) })),
    ),
    messages: Schema.Array(
      Schema.Struct({
        role: Schema.String,
        tool_call_id: Schema.optionalKey(Schema.String),
        content: Schema.Unknown,
      }),
    ),
  }),
);

export const declaredMainTools = (body: unknown) =>
  (decodeRequest(body).tools ?? []).map((tool) => tool.function.name);

export const mainToolResult = (body: unknown, id: string) => {
  const content = decodeRequest(body).messages.find(
    (message) => message.role === "tool" && message.tool_call_id === id,
  )?.content;
  NodeAssert.equal(typeof content, "string", `Missing tool response for ${id}`);
  return String(content);
};

export const mainToolReply = (
  id: string,
  name: string,
  args: Readonly<Record<string, unknown>> = {},
): ModelReply => ({ chunks: [{ toolCalls: [{ id, name, arguments: args }] }] });

const history = "mcp__exodus__exodus_history_search";
const hosts = "mcp__exodus__exodus_hosts_list";
const matters = "mcp__exodus__exodus_matters";
const environment = "mcp__exodus__exodus_environment_read";
const ui = "mcp__exodus__exodus_ui";
export const installedMainPrompt =
  "Check earlier discussions, devices, shared matters and the environment. Show a card.";
export const installedMainCardText = "Local environment and shared matters checked";
const steps = [
  mainToolReply("history", history, { query: "no-earlier-journey-discussion" }),
  mainToolReply("hosts", hosts),
  mainToolReply("find-matters", "tool_search", { query: "exodus_matters" }),
  mainToolReply("matters", matters, { snapshotId: null, progress: null, next: null }),
  mainToolReply("find-environment", "tool_search", { query: "exodus_environment_read" }),
  mainToolReply("environment", environment),
  mainToolReply("find-ui", "tool_search", { query: "exodus_ui" }),
  mainToolReply("card", ui, {
    title: "Local inspection",
    nodes: [["text", { id: "inspection", text: installedMainCardText }]],
  }),
];
const searchFilename = "安装验收-雪松.txt";
const searchContent = "exodus offline search witness 雪松";
const nativeSearchSteps = [
  mainToolReply("native-search-write", "write", {
    path: searchFilename,
    content: searchContent + "\n",
  }),
  mainToolReply("native-search-grep", "grep", {
    path: ".",
    pattern: "exodus offline search witness",
  }),
  mainToolReply("native-search-find", "find", { path: ".", pattern: "*.txt" }),
];
export const installedMainRequestCount = steps.length + nativeSearchSteps.length + 1;

export function installedMainReplies(
  answer: string,
  beforeReply?: () => Promise<void>,
  requireNativeSearch = false,
): ModelReply[] {
  return [
    ...steps.map((step, index) => (index === 0 && beforeReply ? { ...step, beforeReply } : step)),
    ...(requireNativeSearch ? nativeSearchSteps : []),
    { chunks: [{ text: answer }] },
  ];
}

export function startInstalledMainTools(answer: string, beforeReply?: () => Promise<void>) {
  return startLocalModelEndpoint(...installedMainReplies(answer, beforeReply, true));
}

// In a new profile the history query and shared list must be valid empty results.
// Prove execution using the next model input, not just the tool names in the catalog.
export function verifyInstalledMainTools(
  endpoint: Pick<Awaited<ReturnType<typeof startLocalModelEndpoint>>, "requests" | "requestCount">,
  os: string,
  arch: string,
  installedHome?: string,
) {
  NodeAssert.equal(
    endpoint.requestCount,
    installedHome ? installedMainRequestCount : steps.length + 1,
  );
  const body = (index: number) => endpoint.requests[index]!.body;
  const first = declaredMainTools(body(0));
  if (os === "windows" || os === "win32" || os === "darwin") {
    for (const request of endpoint.requests) {
      const names = declaredMainTools(request.body);
      for (const shell of ["bash", "powershell"]) {
        NodeAssert.ok(!names.includes(shell), "Uncontained desktop command offered: " + shell);
      }
    }
  }
  for (const name of [history, hosts, "tool_search"]) NodeAssert.ok(first.includes(name), name);
  for (const [index, name] of [
    [3, matters],
    [5, environment],
    [7, ui],
  ] as const) {
    NodeAssert.ok(!first.includes(name), name);
    NodeAssert.ok(declaredMainTools(body(index)).includes(name), name);
  }
  const result = (index: number, id: string) => JSON.parse(mainToolResult(body(index), id));
  const previous = result(1, "history");
  NodeAssert.equal(previous.totalHits, 0);
  NodeAssert.deepEqual(previous.hits, []);
  const inventory = result(2, "hosts").hosts;
  NodeAssert.equal(inventory.length, 1);
  const local = inventory[0];
  NodeAssert.equal(local.environmentId, "local");
  NodeAssert.equal(local.access, "local");
  NodeAssert.equal(local.presence, "online");
  NodeAssert.deepEqual(result(4, "matters"), []);
  const expectedOs = os === "win32" ? "windows" : os;
  const platform = result(6, "environment").platform;
  NodeAssert.equal(platform.os, expectedOs);
  NodeAssert.equal(platform.arch, arch);
  NodeAssert.equal(local.os, expectedOs);
  NodeAssert.equal(local.arch, arch);
  const card = result(8, "card");
  NodeAssert.ok(typeof card.viewId === "string" && card.viewId.length > 0);
  NodeAssert.equal(card.summary, "1 component ready");

  // Only native installed journeys require the bundled tools; source integration tests
  // exercise the unchanged conversation sequence without downloading search binaries.
  if (installedHome) {
    for (const name of ["write", "grep", "find"]) NodeAssert.ok(first.includes(name), name);
    NodeAssert.match(mainToolResult(body(9), "native-search-write"), /wrote/i);
    const grep = mainToolResult(body(10), "native-search-grep");
    NodeAssert.ok(grep.includes(searchFilename) && grep.includes(searchContent), grep);
    const find = mainToolResult(body(11), "native-search-find");
    NodeAssert.ok(find.includes(searchFilename), find);
    // The journey owns a fresh disposable home. Confirm the fixed native binaries
    // were actually provisioned there, so ambient runner PATH cannot make this pass.
    const suffix = os === "windows" || os === "win32" ? ".exe" : "";
    for (const tool of ["rg", "fd"] as const) {
      const file = NodePath.join(installedHome, "pi", "agent", "bin", tool + suffix);
      NodeAssert.ok(NodeFS.lstatSync(file).isFile(), "Missing installed native tool: " + tool);
      const version = NodeChildProcess.spawnSync(file, ["--version"], {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, PATH: "" },
        windowsHide: true,
      });
      NodeAssert.equal(version.status, 0, String(version.stderr));
      NodeAssert.ok(version.stdout.includes(pins.pi.nativeSearch[tool].version), version.stdout);
    }
  }
}
