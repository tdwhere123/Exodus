import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { TtsIdleOverride, TtsService, layer } from "../../../../../src/content/media/speech/tts/TtsService.ts";
import { TtsDriver } from "../../../../../src/content/media/speech/tts/ttsDriver.ts";

const profile = { provider: "system" as const, voiceId: "local", rate: 1, autoSpeak: false };
const audio = { contentType: "audio/mpeg" as const, audio: Uint8Array.of(1, 2, 3) };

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
        service.synthesize({ text: "hello", requestId: "req-1", profile }),
      );
      yield* Deferred.await(started);
      assert.strictEqual((yield* service.status).active, 1);
      assert.strictEqual((yield* service.status).loaded, true);
      assert.isTrue(yield* service.cancel("req-1"));
      assert.isTrue(Exit.isFailure(yield* Fiber.await(task)));
      assert.isFalse(yield* service.cancel("req-1"));

      const spoken = yield* service.synthesize({ text: "again", requestId: "req-2", profile });
      assert.strictEqual(spoken.contentType, "audio/mpeg");
      assert.deepEqual(Array.from(spoken.audio), [1, 2, 3]);
      assert.strictEqual((yield* service.status).loaded, true);
      yield* TestClock.adjust(Duration.seconds(5));
      assert.strictEqual((yield* service.status).loaded, false);
      assert.strictEqual((yield* service.status).active, 0);
    }).pipe(
      Effect.provide(testLayer),
      Effect.provideService(TtsIdleOverride, Duration.seconds(5)),
    );
  }),
);
