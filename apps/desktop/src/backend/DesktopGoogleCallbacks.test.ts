// @effect-diagnostics nodeBuiltinImport:off - Test real loopback Host headers, including duplicates.
import * as NodeHttp from "node:http";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { DesktopBackendBootstrap } from "@exodus/contracts/host";
import {
  CONTROL_MARKER,
  signFrame,
  stateDigest,
  verifyFrame,
} from "@exodus/shared/desktopGoogleCallback";
import { createGoogleRelay, makeDesktopBootstrap } from "./DesktopGoogleCallbacks.ts";

const decodeBootstrap = Schema.decodeEffect(Schema.fromJsonString(DesktopBackendBootstrap));
const key = "a".repeat(64);
const encode = (id: number, data: string, secret = key) =>
  Buffer.from(String.fromCharCode(CONTROL_MARKER) + signFrame(secret, "host", id, data) + "\n");

const request = (port: number, path: string, host = `127.0.0.1:${port}`) =>
  Effect.callback<{ status: number | undefined; body: string }>((resume) => {
    const req = NodeHttp.get(
      { hostname: "127.0.0.1", port, path, headers: { host }, agent: false },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (part) => {
          body += part;
        });
        response.on("end", () => resume(Effect.succeed({ status: response.statusCode, body })));
      },
    );
    req.once("error", () => resume(Effect.succeed({ status: undefined, body: "" })));
    return Effect.sync(() => {
      req.destroy();
    });
  });

const makeRelay = Effect.fn("test.makeRelay")(function* (lifetime?: () => AbortSignal) {
  const replies = yield* Queue.unbounded<string>();
  const relay = yield* Effect.acquireRelease(
    Effect.sync(() =>
      createGoogleRelay(key, (line) => Queue.offerUnsafe(replies, line.trim()), lifetime),
    ),
    (bridge) => Effect.sync(bridge.shutdown),
  );
  const next = Queue.take(replies).pipe(Effect.map((line) => verifyFrame(key, "desktop", line)!));
  const open = Effect.fn("test.open")(function* (id: number) {
    relay.filterOutput(encode(id, "open"));
    const message = yield* next;
    assert.equal(message.id, id);
    assert.match(message.data, /^port:\d+$/);
    return Number(message.data.slice(5));
  });
  return { ...relay, replies, next, open };
});

it.effect(
  "authenticates the launch, binds one exact redirect and keeps authorization data out of output",
  () =>
    Effect.gen(function* () {
      const relay = yield* makeRelay();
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
      ]) {
        assert.equal((yield* request(port, bad)).status, 400);
      }
      const browser = yield* Effect.forkScoped(request(port, path));
      const callback = yield* relay.next;
      assert.deepEqual(callback, {
        id: 1,
        data: `callback:${port}:${Buffer.from("test-state").toString("base64url")}:${Buffer.from("fake-only").toString("base64url")}`,
      });
      assert.equal((yield* request(port, path)).status, 409);
      relay.filterOutput(encode(1, "finish:200"));
      const result = yield* Fiber.join(browser);
      assert.equal(result.status, 200);
      assert.notInclude(result.body, "fake-only");
      assert.notInclude(result.body, "test-state");
      relay.filterOutput(encode(1, "open"));
      const nextPort = yield* relay.open(2);
      relay.shutdown();
      assert.isUndefined((yield* request(nextPort, path)).status);
      assert.equal(yield* Queue.size(relay.replies), 0);
    }),
);

it.effect("reclaims an abandoned listener after its deadline", () =>
  Effect.gen(function* () {
    const deadline = yield* Scope.fork(yield* Effect.scope);
    const signal = yield* Effect.abortSignal.pipe(Scope.provide(deadline));
    const relay = yield* makeRelay(() => signal);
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
