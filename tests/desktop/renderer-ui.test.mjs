import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);

function read(rel) {
  return readFileSync(path.join(repoRoot, rel), "utf8");
}

test("tokens.css defines light/dark and status color vars", () => {
  const css = read("apps/desktop/renderer/src/styles/tokens.css");
  assert.match(css, /\[data-theme="light"\]|--ex-color-bg/);
  assert.match(css, /\[data-theme="dark"\]/);
  assert.match(css, /--ex-status-available/);
  assert.match(css, /--ex-status-error/);
  assert.match(css, /--ex-space-4/);
});

test("token color values are valid hex and have no will-fix placeholders", () => {
  const css = read("apps/desktop/renderer/src/styles/tokens.css");
  assert.equal(/will fix/i.test(css), false);
  const colorVars = [
    "--ex-color-warning",
    "--ex-color-danger",
    "--ex-color-success",
    "--ex-color-info",
    "--ex-color-accent",
    "--ex-color-bubble-user",
    "--ex-color-bubble-user-fg",
    "--ex-color-bubble-assistant",
    "--ex-color-bubble-assistant-fg",
    "--ex-status-available",
    "--ex-status-busy",
    "--ex-status-offline",
    "--ex-status-error",
    "--ex-status-pending",
  ];
  for (const name of colorVars) {
    const re = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*:\\s*([^;]+);", "g");
    const matches = [...css.matchAll(re)];
    assert.ok(matches.length >= 1, `missing ${name}`);
    for (const m of matches) {
      const value = m[1].trim();
      assert.match(
        value,
        /^#[0-9a-fA-F]{3,8}$/,
        `${name} invalid color: ${value}`,
      );
    }
  }
});

test("base.css defines focus-visible", () => {
  const css = read("apps/desktop/renderer/src/styles/base.css");
  assert.match(css, /:focus-visible/);
});

test("status helper exposes glyph + label non-color cues", async () => {
  // Compile-free check: source contains describeStatus and glyph table
  const src = read("apps/desktop/renderer/src/lib/status.ts");
  assert.match(src, /describeStatus/);
  assert.match(src, /glyph/);
  assert.match(src, /srLabel/);
  assert.match(src, /PresenceAxes/);
});

test("breakpoint helper uses drawer max width", () => {
  const src = read("apps/desktop/renderer/src/lib/breakpoints.ts");
  assert.match(src, /INSPECTOR_DRAWER_MAX\s*=\s*1100/);
  assert.match(src, /isNarrowLayout/);
});

test("mock banner and memory note wording present", () => {
  const fix = read("apps/desktop/renderer/src/fixtures/snapshot.ts");
  assert.match(fix, /假数据原型/);
  assert.match(fix, /长期记忆：未连接/);
  assert.doesNotMatch(fix, /记忆图谱|memory graph/i);
});

test("cache decision: single QueryClient, no optimistic approve", () => {
  const q = read("apps/desktop/renderer/src/cache/queryClient.ts");
  const api = read("apps/desktop/renderer/src/cache/mockApi.ts");
  const approvals = read("apps/desktop/renderer/src/pages/ApprovalsPage.tsx");
  assert.match(q, /SINGLE server-data cache/);
  assert.match(api, /Optimistic pending send only/);
  assert.match(approvals, /不会乐观写入「已批准」/);
});

test("runtimeClient adapter surface exists; pages do not import mockApi directly", () => {
  const client = read("apps/desktop/renderer/src/cache/runtimeClient.ts");
  const http = read("apps/desktop/renderer/src/cache/httpRuntimeClient.ts");
  assert.match(client, /export type RuntimeClient/);
  assert.match(client, /listAgents/);
  assert.match(client, /postMessage/);
  assert.match(client, /subscribeView/);
  assert.match(client, /stopSession/);
  assert.match(client, /createHttpRuntimeClient/);
  assert.match(client, /tryCreateInjectedHttpClient/);
  assert.match(http, /\/v1\/biz\/agents/);
  assert.match(http, /\/v1\/biz\/rooms/);
  assert.match(http, /\/v1\/stream/);
  assert.equal(/\/v1\/rooms(?!\/)/.test(http.replaceAll("/v1/biz/rooms", "")), false);
  assert.equal(/\/v1\/agents(?!\/)/.test(http.replaceAll("/v1/biz/agents", "")), false);
  assert.doesNotMatch(client, /HTTP runtime client not mounted yet/);
  for (const rel of [
    "apps/desktop/renderer/src/App.tsx",
    "apps/desktop/renderer/src/pages/ChatPage.tsx",
    "apps/desktop/renderer/src/pages/AgentDetailPage.tsx",
    "apps/desktop/renderer/src/pages/SettingsPage.tsx",
  ]) {
    const src = read(rel);
    assert.match(src, /getRuntimeClient/);
    assert.doesNotMatch(src, /from ["'].*mockApi["']/);
  }
});

test("renderer package.json deps stay free of pi/electron runtime deps", () => {
  const pkg = JSON.parse(read("apps/desktop/package.json"));
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const name of Object.keys(all)) {
    assert.notEqual(name, "@earendil-works/pi-durable");
    assert.ok(!String(name).includes("pi-durable"));
  }
  // electron is desktop shell dep (main), allowed at package level; renderer sources still banned by boundary walk
  assert.ok(all.react);
  assert.ok(all["@tanstack/react-query"]);
});

test("vite config documents why bundler exists", () => {
  const vite = read("apps/desktop/vite.config.ts");
  assert.match(vite, /Why Vite/);
});

test("bubble tokens are teal-green user / gray assistant and ChatPage consumes them", () => {
  const css = read("apps/desktop/renderer/src/styles/tokens.css");
  // Sampled from session-page reference: user teal-green, not success green, not accent blue
  assert.match(css, /--ex-color-bubble-user:\s*#149484/);
  assert.match(css, /--ex-color-bubble-user-fg:\s*#ffffff/);
  assert.match(css, /--ex-color-bubble-assistant:\s*#e8e8e8/);
  assert.match(css, /--ex-color-bubble-assistant-fg:\s*#[0-9a-fA-F]{3,8}/);
  // Accent remains blue for buttons/focus; bubble-user is separate teal
  assert.match(css, /--ex-color-accent:\s*#2f6fed/);
  assert.equal(/--ex-color-bubble-user:\s*#2e7d32/.test(css), false);
  const chat = read("apps/desktop/renderer/src/pages/ChatPage.tsx");
  assert.match(chat, /author\.startsWith\("user:"\)|isUserAuthor/);
  assert.match(chat, /--ex-color-bubble-user/);
  assert.match(chat, /--ex-color-bubble-assistant/);
});

test("App surfaces snapshotQuery isError explicitly (not silent empty success)", () => {
  const app = read("apps/desktop/renderer/src/App.tsx");
  assert.match(app, /snapshotQuery\.isError/);
  assert.match(app, /快照加载失败/);
  assert.match(app, /snapshotQuery\.refetch/);
  // Loading path must not swallow error as "still loading" without isError branch first.
  const errIdx = app.indexOf("snapshotQuery.isError");
  const loadIdx = app.indexOf("snapshotQuery.isLoading");
  assert.ok(errIdx >= 0 && loadIdx >= 0 && errIdx < loadIdx, "isError must be checked before isLoading");
});
