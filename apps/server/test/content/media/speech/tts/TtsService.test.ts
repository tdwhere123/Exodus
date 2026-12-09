import { BotId } from "@exodus/contracts/protocol/identity";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import {
  TtsIdleOverride,
  TtsService,
  TtsVoiceProfileReader,
  layer,
} from "../../../../../src/content/media/speech/tts/TtsService.ts";
import { TtsDriver } from "../../../../../src/content/media/speech/tts/ttsDriver.ts";

const profile = { provider: "system" as const, voiceId: "local", rate: 1, autoSpeak: false };
const audio = { contentType: "audio/mpeg" as const, audio: Uint8Array.of(1, 2, 3) };

it.effect(
  "uses a host-provided Bot voice unless the caller supplies one, and stays silent without either",
  () =>
    Effect.gen(function* () {
      const known = BotId.make("known");
      const lookedUp: BotId[] = [];
      const voices: string[] = [];
      const testLayer = layer.pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(TtsDriver, {
              synthesize: (input) =>
                Effect.sync(() => {
                  voices.push(input.profile.voiceId);
                  return audio;
                }),
            }),
            Layer.succeed(TtsVoiceProfileReader, (botId) =>
              Effect.sync(() => {
                lookedUp.push(botId);
                return botId === known ? profile : undefined;
              }),
            ),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const tts = yield* TtsService;
        const unknown = BotId.make("unknown");
        yield* tts.synthesize({ text: "inherited voice", botId: known }, "fixture");
        yield* tts.synthesize(
          {
            text: "explicit voice",
            botId: unknown,
            profile: { ...profile, voiceId: "explicit" },
          },
          "fixture",
        );
        const unavailable = yield* tts
          .synthesize({ text: "no profile", botId: unknown }, "fixture")
          .pipe(Effect.flip);
        assert.strictEqual(unavailable._tag, "TtsUnavailableError");
        if (unavailable._tag === "TtsUnavailableError")
          assert.strictEqual(unavailable.reason, "no_profile");
        assert.deepEqual(lookedUp, [known, unknown]);
        assert.deepEqual(voices, ["local", "explicit"]);
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect("cancels an in-flight synthesis and unloads after idle", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let calls = 0;
    const testLayer = layer.pipe(
      Layer.provide(
        Layer.succeed(TtsDriver, {
          synthesize: () =>
            Effect.gen(function* () {
              calls += 1;
              if (calls === 1) {
                yield* Deferred.succeed(started, undefined);
                return yield* Deferred.await(release).pipe(Effect.as(audio));
              }
              return audio;
            }),
        }),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* TtsService;
      const task = yield* Effect.forkChild(
        service.synthesize({ text: "hello", requestId: "req-1", profile }, "session-a"),
      );
      yield* Deferred.await(started);
      assert.strictEqual((yield* service.status).active, 1);
      assert.strictEqual((yield* service.status).loaded, true);
      assert.isTrue(yield* service.cancel("session-a", "req-1"));
      assert.isTrue(Exit.isFailure(yield* Fiber.await(task)));
      assert.isFalse(yield* service.cancel("session-a", "req-1"));

      const spoken = yield* service.synthesize(
        { text: "again", requestId: "req-2", profile },
        "session-a",
      );
      assert.strictEqual(spoken.contentType, "audio/mpeg");
      assert.deepEqual(Array.from(spoken.audio), [1, 2, 3]);
      assert.strictEqual((yield* service.status).loaded, true);
      yield* TestClock.adjust(Duration.seconds(5));
      assert.strictEqual((yield* service.status).loaded, false);
      assert.strictEqual((yield* service.status).active, 0);
    }).pipe(Effect.provide(testLayer), Effect.provideService(TtsIdleOverride, Duration.seconds(5)));
  }),
);

it.effect("keeps two connections with the same request id apart", () =>
  Effect.gen(function* () {
    const startedA = yield* Deferred.make<void>();
    const startedB = yield* Deferred.make<void>();
    const releaseA = yield* Deferred.make<void>();
    const releaseB = yield* Deferred.make<void>();
    let calls = 0;
    const testLayer = layer.pipe(
      Layer.provide(
        Layer.succeed(TtsDriver, {
          synthesize: () =>
            Effect.gen(function* () {
              calls += 1;
              if (calls === 1) {
                yield* Deferred.succeed(startedA, undefined);
                return yield* Deferred.await(releaseA).pipe(Effect.as(audio));
              }
              yield* Deferred.succeed(startedB, undefined);
              return yield* Deferred.await(releaseB).pipe(Effect.as(audio));
            }),
        }),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* TtsService;
      const first = yield* Effect.forkChild(
        service.synthesize({ text: "hello", requestId: "shared", profile }, "session-a"),
      );
      yield* Deferred.await(startedA);
      const duplicate = yield* service
        .synthesize({ text: "hello", requestId: "shared", profile }, "session-a")
        .pipe(Effect.flip);
      if (duplicate._tag !== "TtsFailedError") return yield* Effect.die(duplicate);
      assert.strictEqual(duplicate.reason, "duplicate_request");
      assert.strictEqual((yield* service.status).active, 1);

      const second = yield* Effect.forkChild(
        service.synthesize({ text: "hello", requestId: "shared", profile }, "session-b"),
      );
      yield* Deferred.await(startedB);
      assert.strictEqual((yield* service.status).active, 2);
      assert.isTrue(yield* service.cancel("session-a", "shared"));
      assert.isTrue(Exit.isFailure(yield* Fiber.await(first)));
      assert.strictEqual((yield* service.status).active, 1);
      assert.isFalse(yield* service.cancel("session-a", "shared"));
      assert.isTrue(yield* service.cancel("session-b", "shared"));
      assert.isTrue(Exit.isFailure(yield* Fiber.await(second)));
      yield* Deferred.succeed(releaseA, undefined);
      yield* Deferred.succeed(releaseB, undefined);
    }).pipe(Effect.provide(testLayer));
  }),
);
