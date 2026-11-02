import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initProfile } from "../profile/init.js";
import { profilePaths } from "../profile/paths.js";
import { createGenerationCancelRegistry } from "../biz/generation-cancel.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(root, "bootstrap.ts");

function spawnTs(args: string[], env: NodeJS.ProcessEnv = {}): ChildProcess {
  return spawn(process.execPath, ["--import", "tsx", entry, ...args], {
    env: { ...process.env, EXODUS_RUNTIME_PORT: "0", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function waitReady(child: ChildProcess, timeoutMs = 15_000): Promise<string> {
  let out = "";
  child.stdout!.setEncoding("utf8");
  child.stderr!.setEncoding("utf8");
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout\n${out}`)), timeoutMs);
    const onData = (c: string) => {
      out += c;
      const m = out.match(/exodus-runtime ready on (http:\/\/\S+)/);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`early exit ${code}\n${out}`));
    });
  });
}

function readToken(profileDir: string): string {
  const doc = JSON.parse(
    readFileSync(profilePaths(profileDir).localAuthToken, "utf8"),
  ) as { token: string };
  return doc.token;
}

function authHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...extra };
}

test("clean-profile: default agent, post+list messages, hostActor bound", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-biz-clean-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    const child = spawnTs(["--profile", dir]);
    try {
      const url = await waitReady(child);
      const token = readToken(dir);
      const headers = authHeaders(token);

      const agentsRes = await fetch(`${url}/v1/biz/agents`, { headers });
      assert.equal(agentsRes.status, 200);
      const agentsBody = (await agentsRes.json()) as {
        agents: Array<{ agentId: string; isDefault: boolean; displayName: string }>;
      };
      assert.ok(agentsBody.agents.length >= 1);
      assert.ok(agentsBody.agents.some((a) => a.isDefault));

      const defRes = await fetch(`${url}/v1/biz/agents/default`, { headers });
      assert.equal(defRes.status, 200);
      const defBody = (await defRes.json()) as { agent: { agentId: string; isDefault: boolean } };
      assert.equal(defBody.agent.isDefault, true);

      const roomRes = await fetch(`${url}/v1/biz/rooms`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ roomId: "room.dm.1", kind: "dm", title: "Chat" }),
      });
      assert.equal(roomRes.status, 200);
      const roomBody = (await roomRes.json()) as { room: { roomId: string } };
      assert.equal(roomBody.room.roomId, "room.dm.1");

      const postRes = await fetch(`${url}/v1/biz/rooms/room.dm.1/messages`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          requestId: "req-1",
          content: "你好世界",
          author: { kind: "agent", id: "spoofed" },
        }),
      });
      assert.equal(postRes.status, 200);
      const postBody = (await postRes.json()) as {
        outcome: string;
        messageId: string;
        author: { kind: string; id: string };
      };
      assert.equal(postBody.outcome, "committed");
      assert.equal(postBody.author.kind, "user");
      assert.equal(postBody.author.id, "desktop-local");

      const listRes = await fetch(`${url}/v1/biz/rooms/room.dm.1/messages?limit=20`, {
        headers,
      });
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as {
        items: Array<{ messageId: string; text?: string; author: { id: string } }>;
      };
      assert.ok(listBody.items.some((m) => m.messageId === postBody.messageId));
      const found = listBody.items.find((m) => m.messageId === postBody.messageId)!;
      assert.equal(found.author.id, "desktop-local");
      assert.equal(found.text, "你好世界");

      // biz.sqlite persisted
      assert.equal(existsSync(profilePaths(dir).bizDb), true);
    } finally {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sse reconnect: abort subscriber then cursor catch-up; disconnect ≠ stop", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-biz-sse-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    const child = spawnTs(["--profile", dir]);
    try {
      const url = await waitReady(child);
      const token = readToken(dir);
      const headers = authHeaders(token);

      await fetch(`${url}/v1/biz/rooms`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ roomId: "r-sse", kind: "dm" }),
      });

      const ac1 = new AbortController();
      const stream1 = await fetch(`${url}/v1/stream`, { headers, signal: ac1.signal });
      assert.equal(stream1.status, 200);
      assert.ok(stream1.headers.get("x-runtime-instance-id"));
      const reader1 = stream1.body!.getReader();
      const first = await reader1.read();
      assert.equal(first.done, false);
      const text1 = new TextDecoder().decode(first.value);
      assert.match(text1, /event: snapshot/);
      const seqMatch = text1.match(/"seq"\s*:\s*(\d+)/);
      const lastSeq = seqMatch ? Number(seqMatch[1]) : 0;
      ac1.abort();
      try {
        await reader1.cancel();
      } catch {
        /* ignore */
      }

      const postRes = await fetch(`${url}/v1/biz/rooms/r-sse/messages`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ requestId: "sse-msg-1", content: "after-disconnect" }),
      });
      assert.equal(postRes.status, 200);

      const ac2 = new AbortController();
      const killTimer = setTimeout(() => ac2.abort(), 3000);
      try {
        const resumeCursor = Math.max(1, lastSeq);
        const stream2 = await fetch(`${url}/v1/stream?cursor=${resumeCursor}`, {
          headers,
          signal: ac2.signal,
        });
        assert.equal(stream2.status, 200);
        const reader2 = stream2.body!.getReader();
        let buf = "";
        for (let i = 0; i < 12; i++) {
          const chunk = await Promise.race([
            reader2.read(),
            new Promise<{ done: true; value?: undefined }>((resolve) =>
              setTimeout(() => resolve({ done: true }), 800),
            ),
          ]);
          if (chunk.done) break;
          buf += new TextDecoder().decode(chunk.value);
          if (buf.includes("message.appended") || buf.includes("event: gap") || buf.includes("snapshot")) {
            break;
          }
        }
        assert.ok(
          buf.includes("message.appended") || buf.includes("event: gap") || buf.includes("snapshot"),
          `expected catch-up or snapshot, got: ${buf.slice(0, 500)}`,
        );
        try {
          await reader2.cancel();
        } catch {
          /* ignore */
        }
      } finally {
        clearTimeout(killTimer);
        try {
          ac2.abort();
        } catch {
          /* ignore */
        }
      }

      // Post still works after SSE disconnect (断≠停)
      const again = await fetch(`${url}/v1/biz/rooms/r-sse/messages`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ requestId: "sse-msg-2", content: "still-writable" }),
      });
      assert.equal(again.status, 200);
    } finally {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stop-reply: cancels active generation; does not write global-stop", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-biz-stop-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    // Hang faux generation so register stays live for HTTP stop.
    const child = spawnTs(["--profile", dir], { EXODUS_PI_FAUX: "hang" });
    try {
      const url = await waitReady(child);
      const token = readToken(dir);
      const headers = authHeaders(token);

      // No active generation → ok, cancelled false
      const idle = await fetch(`${url}/v1/biz/sessions/sess-1/stop`, {
        method: "POST",
        headers,
      });
      assert.equal(idle.status, 200);
      const idleBody = (await idle.json()) as {
        ok: boolean;
        cancelled: boolean;
        logicalSessionId: string;
      };
      assert.equal(idleBody.ok, true);
      assert.equal(idleBody.cancelled, false);
      assert.equal(idleBody.logicalSessionId, "sess-1");
      assert.equal(existsSync(profilePaths(dir).globalStop), false);

      await fetch(`${url}/v1/biz/rooms`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ roomId: "r-stop", kind: "dm" }),
      });

      // Fire post with deliveries; hang tool keeps generation registered after submit returns.
      const postP = fetch(`${url}/v1/biz/rooms/r-stop/messages`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          requestId: "stop-req-1",
          content: "please hang",
          deliveries: [{ logicalSessionId: "sess-live" }],
        }),
      });

      let cancelled = false;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const stopRes = await fetch(`${url}/v1/biz/sessions/sess-live/stop`, {
          method: "POST",
          headers,
        });
        assert.equal(stopRes.status, 200);
        const stopBody = (await stopRes.json()) as { cancelled: boolean; ok: boolean };
        assert.equal(stopBody.ok, true);
        if (stopBody.cancelled) {
          cancelled = true;
          break;
        }
      }
      assert.equal(cancelled, true, "expected HTTP stop to cancel registered generation");
      assert.equal(existsSync(profilePaths(dir).globalStop), false);

      const postRes = await postP;
      assert.equal(postRes.status, 200);
      const postBody = (await postRes.json()) as {
        outcome: string;
        deliveryOutcomes?: Array<{ outcome: string }>;
      };
      assert.equal(postBody.outcome, "committed");
      // Secrets must not appear in delivery response
      const raw = JSON.stringify(postBody);
      assert.doesNotMatch(raw, /api[_-]?key/i);
      assert.doesNotMatch(raw, /sk-/);
    } finally {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => undefined);
    }
    assert.equal(existsSync(profilePaths(dir).globalStop), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deliveries without Pi key: explicit failure state; no global-stop; no secrets", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-biz-nokey-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    // No EXODUS_PI_FAUX → host opens without provider keys; submit must not fake success.
    const child = spawnTs(["--profile", dir]);
    try {
      const url = await waitReady(child);
      const token = readToken(dir);
      const headers = authHeaders(token);

      await fetch(`${url}/v1/biz/rooms`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ roomId: "r-nokey", kind: "dm" }),
      });

      const postRes = await fetch(`${url}/v1/biz/rooms/r-nokey/messages`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          requestId: "nokey-1",
          content: "no key path",
          deliveries: [{ logicalSessionId: "sess-nokey" }],
        }),
      });
      assert.equal(postRes.status, 200);
      const postBody = (await postRes.json()) as {
        outcome: string;
        deliveryState: {
          total: number;
          byStatus: { pending: number; delivered: number; failed: number; blocked: number };
        };
        deliveryOutcomes?: Array<{ outcome: string; error?: string }>;
      };
      assert.equal(postBody.outcome, "committed");
      // Must not invent delivered success without a key.
      assert.equal(postBody.deliveryState.byStatus.delivered, 0);
      const outcomes = postBody.deliveryOutcomes ?? [];
      assert.ok(outcomes.length >= 1, "expected deliveryOutcomes");
      assert.ok(
        outcomes.every((o) => o.outcome !== "delivered"),
        `expected non-delivered outcomes, got ${JSON.stringify(outcomes)}`,
      );
      const bs = postBody.deliveryState.byStatus;
      assert.ok(bs.blocked + bs.failed + bs.pending >= 1);
      assert.equal(existsSync(profilePaths(dir).globalStop), false);

      const stopRes = await fetch(`${url}/v1/biz/sessions/sess-nokey/stop`, {
        method: "POST",
        headers,
      });
      assert.equal(stopRes.status, 200);
      const stopBody = (await stopRes.json()) as { cancelled: boolean };
      // No lasting generation after failed submit.
      assert.equal(stopBody.cancelled, false);
      assert.equal(existsSync(profilePaths(dir).globalStop), false);

      const raw = JSON.stringify(postBody) + JSON.stringify(stopBody);
      assert.doesNotMatch(raw, /api[_-]?key/i);
      assert.doesNotMatch(raw, /sk-/);
      assert.doesNotMatch(raw, /Bearer\s+/i);
    } finally {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("biz routes require bearer; secrets stay out of agent/message responses", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-biz-sec-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    const child = spawnTs(["--profile", dir]);
    try {
      const url = await waitReady(child);
      const unauth = await fetch(`${url}/v1/biz/agents`);
      assert.equal(unauth.status, 401);

      const token = readToken(dir);
      const headers = authHeaders(token);
      const agents = await fetch(`${url}/v1/biz/agents`, { headers });
      const text = await agents.text();
      assert.equal(agents.status, 200);
      assert.doesNotMatch(text, /api[_-]?key/i);
      assert.doesNotMatch(text, /Bearer\s+/i);
      assert.doesNotMatch(text, /sk-/);
    } finally {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reopen same profile: messages still listed from biz.sqlite", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-biz-reopen-"));
  try {
    assert.equal(initProfile(dir).ok, true);

    {
      const child = spawnTs(["--profile", dir]);
      try {
        const url = await waitReady(child);
        const token = readToken(dir);
        const headers = authHeaders(token);
        await fetch(`${url}/v1/biz/rooms`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ roomId: "persist-room", kind: "dm" }),
        });
        const post = await fetch(`${url}/v1/biz/rooms/persist-room/messages`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ requestId: "persist-1", content: "survives-restart" }),
        });
        assert.equal(post.status, 200);
      } finally {
        child.kill("SIGTERM");
        await once(child, "exit").catch(() => undefined);
      }
    }

    {
      const child = spawnTs(["--profile", dir]);
      try {
        const url = await waitReady(child);
        const token = readToken(dir);
        const list = await fetch(`${url}/v1/biz/rooms/persist-room/messages?limit=10`, {
          headers: authHeaders(token),
        });
        assert.equal(list.status, 200);
        const body = (await list.json()) as { items: Array<{ text?: string }> };
        assert.ok(body.items.some((m) => m.text === "survives-restart"));
      } finally {
        child.kill("SIGTERM");
        await once(child, "exit").catch(() => undefined);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no bare /v1/agents or /v1/rooms aliases", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-biz-alias-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    const child = spawnTs(["--profile", dir]);
    try {
      const url = await waitReady(child);
      const token = readToken(dir);
      const headers = authHeaders(token);
      assert.equal((await fetch(`${url}/v1/agents`, { headers })).status, 404);
      assert.equal((await fetch(`${url}/v1/rooms`, { headers })).status, 404);
    } finally {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
