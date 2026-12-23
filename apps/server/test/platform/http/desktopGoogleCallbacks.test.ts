// @effect-diagnostics nodeBuiltinImport:off - In-memory pipe fixture for the WSL callback channel.
import * as NodeHttp from "node:http";
import * as NodeStream from "node:stream";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import {
  encodeCallbackFrame,
  encodeOpenFrame,
  openOAuthLoopback,
  signFrame,
  stateDigest,
  verifyFrame,
} from "@exodus/shared/desktopGoogleCallback";
import { withDesktopGoogleCallbacks } from "../../../src/platform/http/desktopGoogleCallbacks.ts";
import {
  type GoogleCallback,
  type OAuthCallback,
  listenGoogleCallback,
  listenOAuthCallback,
  respondToGoogleCallback,
  respondToOAuthCallback,
} from "../../../src/platform/http/googleOAuthLoopback.ts";

const secret = "f".repeat(64);
const key = Redacted.make(secret);
const state = "host-state";

const httpGet = (url: string) =>
  Effect.callback<{ status: number | undefined; body: string }>((resume) => {
    const req = NodeHttp.get(url, { agent: false }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.on("end", () => resume(Effect.succeed({ status: response.statusCode, body })));
    });
    req.once("error", () => resume(Effect.succeed({ status: undefined, body: "" })));
    return Effect.sync(() => {
      req.destroy();
    });
  });

it.effect(
  "requires authenticated Desktop replies, ignores spoofed frames and closes cleanly on exit",
  () =>
    Effect.gen(function* () {
      const input = new NodeStream.PassThrough();
      const controls: string[] = [];
      const reply = (id: number, data: string) =>
        input.write(signFrame(secret, "desktop", id, data) + "\n");
      const transact = (line: string) => {
        assert.equal(line.charCodeAt(0), 0x1e);
        const frame = verifyFrame(secret, "host", line.slice(1).trim());
        assert.isDefined(frame);
        controls.push(frame!.data);
        if (frame!.data === "open") reply(frame!.id, "port:45231");
        else if (frame!.data === `bind:45231:${stateDigest(state)}`)
          reply(frame!.id, "bound:45231");
      };
      yield* withDesktopGoogleCallbacks(
        Effect.scoped(
          Effect.gen(function* () {
            const callback = yield* Deferred.make<GoogleCallback>();
            const attempt = yield* listenGoogleCallback(() => state, callback);
            assert.equal(attempt.redirectUri, "http://127.0.0.1:45231/callback");
            assert.equal(
              yield* attempt.bindState("other").pipe(Effect.flip),
              "callback_unavailable",
            );
            yield* attempt.bindState(state);
            const payload = (port: number, value: string) =>
              encodeCallbackFrame(port, value, "controlled-code");
            reply(2, payload(45231, state));
            reply(1, payload(45232, state));
            reply(1, payload(45231, "other"));
            input.write(signFrame("a".repeat(64), "desktop", 1, payload(45231, state)) + "\n");
            assert.isFalse(yield* Deferred.isDone(callback));
            reply(1, payload(45231, state));
            reply(1, payload(45231, state));
            const { code, response } = yield* Deferred.await(callback);
            assert.equal(code, "controlled-code");
            respondToGoogleCallback(response, 200, "controlled-code");
          }),
        ),
        key,
        input,
        transact,
      );
      assert.isTrue(input.destroyed);
      assert.deepEqual(controls, ["open", `bind:45231:${stateDigest(state)}`, "finish:200"]);
    }),
);

it.effect(
  "supports concurrent multi-provider HostOAuthProxy sessions with custom paths and RFC 9207 iss",
  () =>
    Effect.gen(function* () {
      const input = new NodeStream.PassThrough();
      const ports = new Map<number, number>([
        [1, 46101],
        [2, 46102],
      ]);
      const seenFrames: Array<{ id: number; data: string }> = [];
      const reply = (id: number, data: string) =>
        input.write(signFrame(secret, "desktop", id, data) + "\n");
      const transact = (line: string) => {
        const frame = verifyFrame(secret, "host", line.slice(1).trim())!;
        seenFrames.push(frame);
        const port = ports.get(frame.id)!;
        if (frame.data === "open" || frame.data.startsWith("open:")) {
          reply(frame.id, `port:${port}`);
        } else if (frame.data.startsWith(`bind:${port}:`)) {
          reply(frame.id, `bound:${port}`);
        }
      };

      yield* withDesktopGoogleCallbacks(
        Effect.scoped(
          Effect.gen(function* () {
            const googleCb = yield* Deferred.make<OAuthCallback>();
            const mcpCb = yield* Deferred.make<OAuthCallback>();
            const googleState = "state-google-1";
            const mcpState = "state-mcp-2";

            const googleAttempt = yield* listenOAuthCallback({
              provider: "Google",
              state: () => googleState,
              callback: googleCb,
            });
            const mcpAttempt = yield* listenOAuthCallback({
              provider: "External MCP",
              callbackPath: "/oauth/mcp",
              state: () => mcpState,
              callback: mcpCb,
            });

            assert.equal(googleAttempt.redirectUri, "http://127.0.0.1:46101/callback");
            assert.equal(mcpAttempt.redirectUri, "http://127.0.0.1:46102/oauth/mcp");

            yield* googleAttempt.bindState(googleState);
            yield* mcpAttempt.bindState(mcpState);

            // Reject invalid callback paths fail-closed without sending any control frame.
            const badPath = yield* listenOAuthCallback({
              provider: "Bad",
              callbackPath: "/../escape",
              state: () => "s",
              callback: yield* Deferred.make<OAuthCallback>(),
            }).pipe(Effect.flip);
            assert.equal(badPath, "callback_unavailable");

            // Deliver MCP (id 2) before Google (id 1), including iss.
            reply(2, encodeCallbackFrame(46102, mcpState, "mcp-code", "https://issuer.example"));
            assert.isFalse(yield* Deferred.isDone(googleCb));
            const mcpResult = yield* Deferred.await(mcpCb);
            assert.equal(mcpResult.code, "mcp-code");
            assert.equal(mcpResult.iss, "https://issuer.example");
            respondToOAuthCallback(mcpResult.response, 200, "ok");

            reply(1, encodeCallbackFrame(46101, googleState, "google-code"));
            const googleResult = yield* Deferred.await(googleCb);
            assert.equal(googleResult.code, "google-code");
            assert.isUndefined(googleResult.iss);
            respondToOAuthCallback(googleResult.response, 200, "ok");
          }),
        ),
        key,
        input,
        transact,
      );

      assert.equal(seenFrames[0]?.data, "open");
      assert.equal(seenFrames[1]?.data, encodeOpenFrame("/oauth/mcp", "External MCP"));
      assert.isTrue(seenFrames.some((f) => f.id === 2 && f.data === "finish:200"));
      assert.isTrue(seenFrames.some((f) => f.id === 1 && f.data === "finish:200"));
    }),
);

it.effect("fails closed on missing Desktop acknowledgement and cancels the remote listener", () =>
  Effect.gen(function* () {
    const input = new NodeStream.PassThrough();
    const controls: string[] = [];
    const callback = yield* Deferred.make<GoogleCallback>();
    const attempt = withDesktopGoogleCallbacks(
      Effect.scoped(listenGoogleCallback(() => state, callback)),
      key,
      input,
      (line) => {
        controls.push(verifyFrame(secret, "host", line.slice(1).trim())!.data);
      },
    );
    const fiber = yield* Effect.forkScoped(attempt.pipe(Effect.flip));
    yield* TestClock.adjust("6 seconds");
    assert.equal(yield* Fiber.join(fiber), "callback_unavailable");
    assert.isTrue(input.destroyed);
    assert.deepEqual(controls, ["open", "finish:409"]);
  }),
);

it.live(
  "local loopback rejects invalid paths, auto-closes on timeout, and releases ports on scope close",
  () =>
    Effect.gen(function* () {
      const invalid = yield* Effect.scoped(
        listenOAuthCallback({
          callbackPath: "/bad/../path",
          state: () => "s",
          callback: yield* Deferred.make<OAuthCallback>(),
        }),
      ).pipe(Effect.flip);
      assert.equal(invalid, "callback_unavailable");

      // Scope cancellation immediately closes listener and frees port.
      const cancelScope = yield* Scope.make();
      const cancelAttempt = yield* listenOAuthCallback({
        provider: "CancelTest",
        callbackPath: "/cb",
        state: () => "cancel-state",
        callback: yield* Deferred.make<OAuthCallback>(),
      }).pipe(Scope.provide(cancelScope));
      yield* Scope.close(cancelScope, Exit.void);
      assert.isUndefined(
        (yield* httpGet(`${cancelAttempt.redirectUri}?state=cancel-state&code=x`)).status,
      );

      // Timeout automatically closes listener without leaking socket handles.
      const readyPort = yield* Deferred.make<number>();
      const timedOut = yield* Deferred.make<void>();
      const stop = openOAuthLoopback({
        provider: "TimeoutTest",
        callbackPath: "/cb",
        timeoutMs: 25,
        validState: (value) => value === "timeout-state",
        receive: () => {},
        ready: (port) => Deferred.doneUnsafe(readyPort, Effect.succeed(port)),
        failed: () => Deferred.doneUnsafe(timedOut, Effect.void),
        closed: () => Deferred.doneUnsafe(timedOut, Effect.void),
      });
      const port = yield* Deferred.await(readyPort);
      yield* Deferred.await(timedOut);
      stop();
      assert.isUndefined(
        (yield* httpGet(`http://127.0.0.1:${port}/cb?state=timeout-state&code=x`)).status,
      );
    }),
);
