// @effect-diagnostics nodeBuiltinImport:off - Test real loopback Host headers, including duplicates.
import * as NodeHttp from "node:http";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { DesktopBackendBootstrap } from "@exodus/contracts/host";
import {
  CONTROL_MARKER,
  encodeCallbackFrame,
  encodeOpenFrame,
  signFrame,
  stateDigest,
  verifyFrame,
} from "@exodus/shared/desktopGoogleCallback";
import { createHostOAuthProxy, makeDesktopBootstrap } from "./DesktopGoogleCallbacks.ts";

const decodeBootstrap = Schema.decodeEffect(Schema.fromJsonString(DesktopBackendBootstrap));
const key = "a".repeat(64);
const encode = (id: number, data: string, secret = key) =>
  Buffer.from(String.fromCharCode(CONTROL_MARKER) + signFrame(secret, "host", id, data) + "\n");

const request = (port: number, path: string, host = `127.0.0.1:${port}`) =>
  Effect.callback<{
    status: number | undefined;
    body: string;
    headers: NodeHttp.IncomingHttpHeaders;
  }>((resume) => {
    const req = NodeHttp.get(
      { hostname: "127.0.0.1", port, path, headers: { host }, agent: false },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (part) => {
          body += part;
        });
        response.on("end", () =>
          resume(Effect.succeed({ status: response.statusCode, body, headers: response.headers })),
        );
      },
    );
    req.once("error", () => resume(Effect.succeed({ status: undefined, body: "", headers: {} })));
    return Effect.sync(() => {
      req.destroy();
    });
  });

const makeProxy = Effect.fn("test.makeProxy")(function* (lifetime?: () => AbortSignal) {
  const replies = yield* Queue.unbounded<string>();
  const proxy = yield* Effect.acquireRelease(
    Effect.sync(() =>
      createHostOAuthProxy(key, (line) => Queue.offerUnsafe(replies, line.trim()), lifetime),
    ),
    (bridge) => Effect.sync(bridge.shutdown),
  );
  const next = Queue.take(replies).pipe(Effect.map((line) => verifyFrame(key, "desktop", line)!));
  const open = Effect.fn("test.open")(function* (
    id: number,
    callbackPath?: string,
    provider?: string,
  ) {
    proxy.filterOutput(encode(id, encodeOpenFrame(callbackPath, provider)));
    const message = yield* next;
    assert.equal(message.id, id);
    assert.match(message.data, /^port:\d+$/);
    return Number(message.data.slice(5));
  });
  return { ...proxy, replies, next, open };
});

it.effect(
  "authenticates the launch, binds one exact redirect and keeps authorization data out of output",
  () =>
    Effect.gen(function* () {
      const relay = yield* makeProxy();
      const invalid = encode(8, "open", "b".repeat(64));
      const frame = encode(1, "open");
      assert.equal(
        Buffer.from(
          relay.filterOutput(Buffer.concat([Buffer.from("left"), invalid, frame.subarray(0, 15)])),
        ).toString(),
        "left",
      );
      assert.equal(
        Buffer.from(
          relay.filterOutput(Buffer.concat([frame.subarray(15), Buffer.from("right")])),
        ).toString(),
        "right",
      );
      const message = yield* relay.next;
      assert.equal(message.id, 1);
      const port = Number(message.data.slice(5));
      assert.isAtLeast(port, 1024);
      const path = "/callback?state=test-state&code=fake-only";
      assert.equal((yield* request(port, path)).status, 400);
      relay.filterOutput(encode(1, `bind:${port + 1}:${stateDigest("incorrect")}`));
      relay.filterOutput(encode(1, `bind:${port}:${stateDigest("test-state")}`));
      assert.deepEqual(yield* relay.next, { id: 1, data: `bound:${port}` });
      assert.equal((yield* request(port, path, "untrusted.example")).status, 404);
      assert.equal((yield* request(port, "/other?state=test-state&code=x")).status, 404);
      for (const bad of [
        path + "&state=x",
        path + "&error=x",
        path + "&code=y",
        path.replace("test-state", "wrong"),
        "/callback?state=test-state&error=x&error=y",
        `/callback?state=test-state&code=${"c".repeat(2049)}`,
      ]) {
        assert.equal((yield* request(port, bad)).status, 400);
      }
      const browser = yield* Effect.forkScoped(request(port, path));
      const callback = yield* relay.next;
      assert.deepEqual(callback, {
        id: 1,
        data: encodeCallbackFrame(port, "test-state", "fake-only"),
      });
      assert.equal((yield* request(port, path)).status, 409);
      relay.filterOutput(encode(1, "finish:200"));
      const result = yield* Fiber.join(browser);
      assert.equal(result.status, 200);
      assert.include(result.headers["content-type"], "text/html");
      assert.equal(result.headers["cache-control"], "no-store");
      assert.equal(result.headers["referrer-policy"], "no-referrer");
      assert.include(result.headers["content-security-policy"], "default-src 'none'");
      assert.notInclude(result.body, "fake-only");
      assert.notInclude(result.body, "test-state");
      relay.filterOutput(encode(1, "open"));
      const nextPort = yield* relay.open(2);
      relay.shutdown();
      assert.isUndefined((yield* request(nextPort, path)).status);
      assert.equal(yield* Queue.size(relay.replies), 0);
    }),
);

it.effect(
  "routes concurrent multi-provider sessions independently, enforces 16-session cap, rejects bad paths and escapes HTML",
  () =>
    Effect.gen(function* () {
      const proxy = yield* makeProxy();

      // Reject path traversal / invalid callback paths without opening a port.
      const badPathFrame = `open:${Buffer.from("/../evil").toString("base64url")}:${Buffer.from("Evil").toString("base64url")}`;
      proxy.filterOutput(encode(1, badPathFrame));
      assert.deepEqual(yield* proxy.next, { id: 1, data: "failed" });

      // Unknown session id frames are ignored.
      proxy.filterOutput(encode(999, `bind:45000:${stateDigest("ghost")}`));
      proxy.filterOutput(encode(999, "finish:200"));
      assert.equal(yield* Queue.size(proxy.replies), 0);

      // Two concurrent providers with custom callback paths & XSS-bearing provider label.
      const googlePort = yield* proxy.open(2, "/callback", "Google");
      const mcpPort = yield* proxy.open(3, "/oauth/mcp/callback", "<script>alert(1)</script>");
      assert.notEqual(googlePort, mcpPort);

      proxy.filterOutput(encode(2, `bind:${googlePort}:${stateDigest("state-google")}`));
      assert.deepEqual(yield* proxy.next, { id: 2, data: `bound:${googlePort}` });
      proxy.filterOutput(encode(3, `bind:${mcpPort}:${stateDigest("state-mcp")}`));
      assert.deepEqual(yield* proxy.next, { id: 3, data: `bound:${mcpPort}` });

      // Cross-provider state does not validate on the other listener.
      assert.equal(
        (yield* request(mcpPort, "/oauth/mcp/callback?state=state-google&code=x")).status,
        400,
      );
      assert.equal((yield* request(googlePort, "/callback?state=state-mcp&code=x")).status, 400);

      // Deliver MCP callback first (with RFC 9207 iss) while Google remains pending.
      const mcpBrowser = yield* Effect.forkScoped(
        request(
          mcpPort,
          "/oauth/mcp/callback?state=state-mcp&code=mcp-secret-code&iss=https%3A%2F%2Fissuer.example",
        ),
      );
      assert.deepEqual(yield* proxy.next, {
        id: 3,
        data: encodeCallbackFrame(
          mcpPort,
          "state-mcp",
          "mcp-secret-code",
          "https://issuer.example",
        ),
      });
      proxy.filterOutput(encode(3, "finish:200"));
      const mcpResult = yield* Fiber.join(mcpBrowser);
      assert.equal(mcpResult.status, 200);
      assert.notInclude(mcpResult.body, "<script>");
      assert.include(mcpResult.body, "&lt;script&gt;alert(1)&lt;/script&gt;");
      assert.notInclude(mcpResult.body, "mcp-secret-code");
      assert.notInclude(mcpResult.body, "state-mcp");

      // Google session is completely unaffected and finishes cleanly.
      const googleBrowser = yield* Effect.forkScoped(
        request(googlePort, "/callback?state=state-google&code=google-secret-code"),
      );
      assert.deepEqual(yield* proxy.next, {
        id: 2,
        data: encodeCallbackFrame(googlePort, "state-google", "google-secret-code"),
      });
      proxy.filterOutput(encode(2, "finish:200"));
      const googleResult = yield* Fiber.join(googleBrowser);
      assert.equal(googleResult.status, 200);
      assert.notInclude(googleResult.body, "google-secret-code");

      // Fill up to 16 concurrent attempts; the 17th must fail.
      for (let id = 10; id < 26; id++) {
        yield* proxy.open(id, "/callback", `Provider-${id}`);
      }
      proxy.filterOutput(encode(26, encodeOpenFrame("/callback", "Overflow")));
      assert.deepEqual(yield* proxy.next, { id: 26, data: "failed" });
    }),
);

it.effect("reclaims an abandoned listener after its deadline", () =>
  Effect.gen(function* () {
    const deadline = yield* Scope.fork(yield* Effect.scope);
    const signal = yield* Effect.abortSignal.pipe(Scope.provide(deadline));
    const relay = yield* makeProxy(() => signal);
    const port = yield* relay.open(1);
    yield* Scope.close(deadline, Exit.void);
    assert.isUndefined((yield* request(port, "/callback?state=x&code=y")).status);
  }),
);

it.effect("only a pinned WSL launch negotiates a fresh process key", () =>
  Effect.gen(function* () {
    const launch = Effect.fn("test.launch")(function* (delivery: "stdin" | "fd3", distro?: string) {
      const { bootstrapStream } = yield* makeDesktopBootstrap({
        bootstrap: {
          mode: "desktop",
          noBrowser: true,
          port: 3773,
          host: "127.0.0.1",
          desktopBootstrapToken: "fake",
          tailscaleServeEnabled: false,
          tailscaleServePort: 443,
        },
        bootstrapDelivery: delivery,
        captureOutput: true,
        ...(distro ? { runningDistro: distro } : {}),
      });
      const first = yield* Stream.runHead(bootstrapStream).pipe(Effect.flatMap(Effect.fromOption));
      const envelope = yield* decodeBootstrap(new TextDecoder().decode(first));
      return envelope.desktopGoogleCallbackKey;
    });
    assert.isUndefined(yield* launch("fd3"));
    assert.isUndefined(yield* launch("stdin"));
    const first = yield* launch("stdin", "Ubuntu");
    assert.match(first!, /^[a-f0-9]{64}$/);
    assert.notEqual(first, yield* launch("stdin", "Ubuntu"));
  }),
);
