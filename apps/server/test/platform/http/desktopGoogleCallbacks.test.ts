// @effect-diagnostics nodeBuiltinImport:off - Simulated private bootstrap pipe.
import * as NodeStream from "node:stream";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as Fiber from "effect/Fiber";
import { signFrame, verifyFrame, stateDigest } from "@exodus/shared/desktopGoogleCallback";
import { withDesktopGoogleCallbacks } from "../../../src/platform/http/desktopGoogleCallbacks.ts";
import {
  type GoogleCallback,
  listenGoogleCallback,
  respondToGoogleCallback,
} from "../../../src/platform/http/googleOAuthLoopback.ts";

const secret = "e".repeat(64);
const state = "authorized-state";
const key = Redacted.make(secret);

it.effect(
  "revalidates the issued state, port and attempt in the Host before accepting a code",
  () =>
    Effect.gen(function* () {
      const input = new NodeStream.PassThrough();
      const controls: string[] = [];
      const reply = (id: number, data: string) =>
        input.write(signFrame(secret, "desktop", id, data) + "\n");
      const transact = (line: string) => {
        assert.notInclude(line, "controlled-code");
        assert.notInclude(line, secret);
        assert.notInclude(line, state);
        const { id, data } = verifyFrame(secret, "host", line.slice(1).trim())!;
        controls.push(data);
        if (data === "open") reply(id, "port:45231");
        if (data.startsWith("bind:")) reply(id, "bound:45231");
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
              `callback:${port}:${Buffer.from(value).toString("base64url")}:${Buffer.from("controlled-code").toString("base64url")}`;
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
