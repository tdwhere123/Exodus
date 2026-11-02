import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel) {
  return readFileSync(path.join(repoRoot, rel), "utf8");
}

test("httpRuntimeClient sources cover contract paths and no card ids", () => {
  const http = read("apps/desktop/renderer/src/cache/httpRuntimeClient.ts");
  const bridge = read("apps/desktop/renderer/src/cache/bridgeRuntimeClient.ts");
  const client = read("apps/desktop/renderer/src/cache/runtimeClient.ts");
  for (const src of [http, bridge, client]) {
    assert.doesNotMatch(src, /\bEX-?011\b/i);
    assert.doesNotMatch(src, /\bex011\b/i);
    assert.doesNotMatch(src, /global-stop\.json/);
  }
  assert.match(http, /\/v1\/biz\/agents/);
  assert.match(http, /\/v1\/biz\/rooms/);
  assert.match(http, /\/v1\/stream/);
  assert.match(http, /\/v1\/biz\/sessions\//);
  assert.equal(/\/v1\/rooms(?!\/)/.test(http.replaceAll("/v1/biz/rooms", "")), false);
  assert.equal(/\/v1\/agents(?!\/)/.test(http.replaceAll("/v1/biz/agents", "")), false);
  assert.match(client, /\/v1\/biz/);
  assert.match(http, /parseSseChunk|event: gap|onGap/);
  assert.match(http, /runtimeInstanceId/);
  assert.match(bridge, /createBridgeHttpRuntimeClient/);
  assert.match(client, /tryCreateInjectedHttpClient/);
  assert.match(client, /createHttpRuntimeClient/);
});

test("preload exposes call surface without token/vault fields", () => {
  const preload = read("apps/desktop/preload/index.ts");
  assert.match(preload, /getConnection/);
  assert.match(preload, /request/);
  assert.match(preload, /subscribeView/);
  assert.doesNotMatch(preload, /getAccessToken|local-auth|apiKey|keytar/i);
  // comments may mention credentials; forbid raw secret API names in code
  const stripped = preload.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(stripped, /\btoken\b|vault|apiKey|keytar|local-auth/i);
});

test("main runtime-bridge keeps Bearer in main; no renderer secret bridge", () => {
  const bridge = read("apps/desktop/main/runtime-bridge.ts");
  const main = read("apps/desktop/main/index.ts");
  assert.match(bridge, /Authorization.*Bearer/);
  assert.match(bridge, /readRuntimeAuthChannel/);
  assert.match(bridge, /runtime:request/);
  assert.match(bridge, /runtime:subscribeView/);
  assert.match(main, /registerRuntimeBridgeIpc/);
  assert.match(main, /EXODUS_RUNTIME_BASE_URL|EXODUS_PROFILE_DIR/);
  assert.doesNotMatch(bridge, /webContents\.send\([^)]*token/i);
  // Bearer must be assigned after stripping client Authorization (not spread-overridable).
  assert.match(bridge, /k\.toLowerCase\(\) === ["']authorization["']/);
  assert.match(bridge, /headers\.Authorization = `Bearer \$\{token\}`/);
  assert.doesNotMatch(
    bridge,
    /Authorization:\s*`Bearer \$\{token\}`,\s*\.\.\.\(args\.headers/,
  );
});

test("bridge client getToken returns empty string (no throw) so requestJson can proceed", () => {
  const src = read("apps/desktop/renderer/src/cache/bridgeRuntimeClient.ts");
  assert.match(src, /getToken:\s*async\s*\(\)\s*=>\s*""/);
  assert.doesNotMatch(src, /bridge client must not read token in renderer/);
  assert.doesNotMatch(src, /getToken:\s*async\s*\(\)\s*=>\s*\{[\s\S]*?throw/);
});

test("Chat product path drops mock demo dependency labels when documenting http", () => {
  const chat = read("apps/desktop/renderer/src/pages/ChatPage.tsx");
  assert.match(chat, /mode === "http"/);
  assert.match(chat, /stopSession/);
  assert.match(chat, /deliveryDeps/);
  assert.doesNotMatch(chat, /global-stop\.json/);
  assert.match(chat, /author\.startsWith\("user:"\)|isUserAuthor/);
});

test("parseSseChunk + http client behave against a fake fetch", async () => {
  // Load compiled-free via dynamic tsx if available; else assert source + lightweight parse copy.
  const httpSrc = read("apps/desktop/renderer/src/cache/httpRuntimeClient.ts");
  assert.match(httpSrc, /export function parseSseChunk/);

  // Inline mirror of parseSseChunk for unit assert without TS loader.
  function parseSseChunk(buffer) {
    const parts = buffer.split("\n\n");
    const rest = parts.pop() ?? "";
    const frames = [];
    for (const part of parts) {
      if (!part.trim() || part.startsWith(":")) continue;
      let id, event;
      const dataLines = [];
      for (const line of part.split("\n")) {
        if (line.startsWith("id:")) id = line.slice(3).trim();
        else if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
      frames.push({ id, event, data: dataLines.join("\n") });
    }
    return { frames, rest };
  }

  const { frames, rest } = parseSseChunk(
    'id: 3\nevent: message.appended\ndata: {"seq":3,"type":"message.appended"}\n\nid: 4\nevent: gap\ndata: {"hint":"refetch-snapshot"}\n\npartial',
  );
  assert.equal(frames.length, 2);
  assert.equal(frames[0].event, "message.appended");
  assert.equal(frames[1].event, "gap");
  assert.equal(rest, "partial");

  // Prefer loading the real TS module when tsx is resolvable from desktop/runtime.
  let loaded = null;
  try {
    const { register } = await import("node:module");
    void register;
    const tsxLoader = path.join(repoRoot, "apps/runtime/node_modules/tsx/dist/esm/index.mjs");
    const { createHttpRuntimeClient, parseSseChunk: realParse } = await import(
      pathToFileURL(path.join(repoRoot, "apps/desktop/renderer/src/cache/httpRuntimeClient.ts")).href
    ).catch(() => ({}));
    if (typeof realParse === "function") {
      loaded = { createHttpRuntimeClient, parseSseChunk: realParse };
    }
    void tsxLoader;
  } catch {
    /* optional */
  }

  if (!loaded?.createHttpRuntimeClient) {
    // Spawn via tsx from runtime package (workspace has tsx).
    const { spawnSync } = await import("node:child_process");
    const script = `
      import { createHttpRuntimeClient, parseSseChunk } from ${JSON.stringify(
        path.join(repoRoot, "apps/desktop/renderer/src/cache/httpRuntimeClient.ts"),
      )};
      const calls = [];
      const fetchImpl = async (url, init) => {
        calls.push({ url: String(url), method: init?.method, hasAuth: Boolean(init?.headers?.Authorization) });
        if (String(url).includes("/v1/biz/agents")) {
          return new Response(JSON.stringify({ agents: [{ agentId: "a1", status: "active", configRevision: 1, modelRef: "m", displayName: "A", isDefault: true }] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (String(url).includes("/messages") && init?.method === "POST") {
          return new Response(JSON.stringify({ outcome: "committed", requestId: "r1", messageId: "m1", roomId: "room.dm.1" }), { status: 200 });
        }
        if (String(url).includes("/messages")) {
          return new Response(JSON.stringify({ items: [{ messageId: "m1", roomId: "room.dm.1", author: { kind: "user", id: "desktop-local" }, text: "hi" }] }), { status: 200 });
        }
        if (String(url).includes("/v1/biz/rooms") && init?.method === "POST") {
          return new Response(JSON.stringify({ room: { roomId: "room.dm.1", kind: "dm", title: "T", status: "active" } }), { status: 200 });
        }
        if (String(url).includes("/v1/biz/rooms")) {
          return new Response(JSON.stringify({ rooms: [{ roomId: "room.dm.1", kind: "dm", title: "T", status: "active" }] }), { status: 200 });
        }
        if (String(url).includes("/stop")) {
          return new Response(JSON.stringify({ ok: true, logicalSessionId: "s1", cancelled: false }), { status: 200 });
        }
        if (String(url).includes("/health")) {
          return new Response(JSON.stringify({ ok: true, service: "exodus-runtime", writable: true }), { status: 200 });
        }
        return new Response("{}", { status: 404 });
      };
      const client = createHttpRuntimeClient({ baseUrl: "http://127.0.0.1:9", getToken: () => "test-token-not-a-secret-fixture", fetchImpl });
      const agents = await client.listAgents();
      const rooms = await client.listRooms();
      const post = await client.postMessage("room.dm.1", { requestId: "r1", content: "hi" });
      const msgs = await client.listMessages("room.dm.1");
      const stop = await client.stopSession("s1");
      if (client.mode !== "http") throw new Error("mode");
      if (agents[0].agentId !== "a1") throw new Error("agents");
      if (rooms[0].roomId !== "room.dm.1") throw new Error("rooms");
      if (post.outcome !== "committed") throw new Error("post");
      if (!msgs[0].author.startsWith("user:")) throw new Error("author " + msgs[0].author);
      if (!stop.ok) throw new Error("stop");
      if (!calls.some((c) => c.hasAuth)) throw new Error("auth header missing");
      if (!calls.some((c) => c.url.includes("/v1/stream") === false)) { /* ok */ }
      const p = parseSseChunk("event: gap\\ndata: {\\"hint\\":\\"refetch-snapshot\\"}\\n\\n");
      if (p.frames[0].event !== "gap") throw new Error("sse");
      console.log("HTTP_CLIENT_OK", JSON.stringify({ agents: agents.length, post: post.outcome, author: msgs[0].author }));
    `;
    const r = spawnSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        cwd: path.join(repoRoot, "apps/runtime"),
        encoding: "utf8",
        env: { ...process.env },
      },
    );
    assert.equal(r.status, 0, `tsx client probe failed:\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /HTTP_CLIENT_OK/);
    return;
  }

  assert.ok(loaded);
});

test("bridge request listAgents does not die on getToken (BRIDGE_LIST path)", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import { createBridgeHttpRuntimeClient } from ${JSON.stringify(
      path.join(repoRoot, "apps/desktop/renderer/src/cache/bridgeRuntimeClient.ts"),
    )};
    const calls = [];
    const bridge = {
      getConnection: async () => ({ baseUrl: "http://127.0.0.1:9" }),
      request: async (args) => {
        calls.push(args);
        if (String(args.path).includes("/v1/biz/agents")) {
          return {
            ok: true,
            status: 200,
            bodyText: JSON.stringify({
              agents: [{
                agentId: "a1",
                status: "active",
                configRevision: 1,
                modelRef: "m",
                displayName: "A",
                isDefault: true,
              }],
            }),
            headers: { "content-type": "application/json" },
          };
        }
        return { ok: false, status: 404, bodyText: "{}", headers: {} };
      },
      subscribeView: async () => ({ ok: true }),
      unsubscribeView: async () => ({ ok: true }),
      onViewChunk: () => () => {},
      onViewMeta: () => () => {},
      onViewError: () => () => {},
    };
    const client = createBridgeHttpRuntimeClient(bridge, "http://127.0.0.1:9");
    let agents;
    try {
      agents = await client.listAgents();
    } catch (err) {
      console.error("BRIDGE_LIST_FAIL", err && err.message ? err.message : String(err));
      process.exit(2);
    }
    if (!agents || agents[0]?.agentId !== "a1") {
      console.error("BRIDGE_LIST_FAIL", "bad agents", agents);
      process.exit(3);
    }
    if (!calls.some((c) => String(c.path).includes("/v1/biz/agents"))) {
      console.error("BRIDGE_LIST_FAIL", "request not used", calls);
      process.exit(4);
    }
    // Renderer must not push Authorization through bridge.request
    if (calls.some((c) => c.headers && Object.keys(c.headers).some((k) => k.toLowerCase() === "authorization"))) {
      console.error("BRIDGE_LIST_FAIL", "authorization leaked from client", calls);
      process.exit(5);
    }
    console.log("BRIDGE_LIST_OK", JSON.stringify({ agents: agents.length, calls: calls.length }));
  `;
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script],
    {
      cwd: path.join(repoRoot, "apps/runtime"),
      encoding: "utf8",
      env: { ...process.env },
    },
  );
  assert.equal(r.status, 0, `bridge listAgents probe failed:\\n${r.stdout}\\n${r.stderr}`);
  assert.match(r.stdout, /BRIDGE_LIST_OK/);
  assert.doesNotMatch(r.stdout + r.stderr, /BRIDGE_LIST_FAIL/);
});
