import type { BotVoiceProfile } from "@exodus/contracts/protocol/identity";
import type { BotId } from "@exodus/contracts/protocol/identity";
import type { SpeechModelUnloadTimeout } from "@exodus/contracts/content";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { readBotById } from "../../../../bot/identity/botStore.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import {
  driverLayer,
  TtsDriver,
  TtsFailedError,
  TtsUnavailableError,
  type TtsAudio,
} from "./ttsDriver.ts";

export { TtsFailedError, TtsUnavailableError };

const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_CHARS = 4000;

const UNLOAD_MILLISECONDS: Record<Exclude<SpeechModelUnloadTimeout, "never">, number> = {
  immediately: 0,
  min_2: 2 * 60_000,
  min_5: 5 * 60_000,
  min_10: 10 * 60_000,
  min_15: 15 * 60_000,
  hour_1: 60 * 60_000,
};

export class TtsCancelledError extends Schema.TaggedError<TtsCancelledError>()("TtsCancelledError", {
  requestId: Schema.String,
}) {}

export type TtsError = TtsUnavailableError | TtsFailedError | TtsCancelledError;

export interface TtsStatus {
  readonly loaded: boolean;
  readonly active: number;
}

export interface TtsSynthesisResult extends TtsAudio {
  readonly requestId: string;
}

export interface TtsRequest {
  readonly text: string;
  readonly requestId?: string;
  readonly botId?: BotId;
  readonly profile?: BotVoiceProfile | null;
}

export class TtsIdleOverride extends Context.Reference<Duration.Duration | undefined>(
  "@exodus/server/content/media/speech/tts/TtsIdleOverride",
  { defaultValue: () => undefined },
) {}

export class TtsService extends Context.Service<
  TtsService,
  {
    readonly synthesize: (input: TtsRequest) => Effect.Effect<TtsSynthesisResult, TtsError>;
    readonly cancel: (requestId: string) => Effect.Effect<boolean>;
    readonly status: Effect.Effect<TtsStatus>;
  }
>()("@exodus/server/content/media/speech/tts/TtsService") {}

const resolveIdle = Effect.gen(function* () {
  const override = yield* TtsIdleOverride;
  if (override !== undefined) return override;
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettings.ServerSettingsService));
  if (settings === undefined) return Duration.seconds(30);
  const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
  if (current === undefined) return Duration.seconds(30);
  const timeout = current.speechModelUnloadTimeout;
  // A speech setting of "never" must not leave a TTS model resident.
  if (timeout === "never") return Duration.minutes(15);
  return Duration.millis(UNLOAD_MILLISECONDS[timeout]);
});

const make = Effect.gen(function* () {
  const driver = yield* TtsDriver;
  const scope = yield* Scope.Scope;
  const gate = yield* Semaphore.make(1);
  const activity = yield* Ref.make<TtsStatus>({ loaded: false, active: 0 });
  const inflight = yield* Ref.make(new Map<string, Fiber.Fiber<TtsAudio, TtsUnavailableError | TtsFailedError>>());
  const idleFiber = yield* Ref.make<Fiber.Fiber<void> | null>(null);

  const scheduleIdle = Effect.gen(function* () {
    const duration = yield* resolveIdle;
    yield* gate.withPermits(1)(
      Effect.gen(function* () {
        const previous = yield* Ref.getAndSet(idleFiber, null);
        if (previous !== null) yield* Fiber.interrupt(previous);
        const fiber = yield* Effect.forkIn(
          Effect.gen(function* () {
            yield* Effect.sleep(duration);
            yield* Ref.update(activity, (state) =>
              state.active === 0 ? { loaded: false, active: 0 } : state,
            );
          }),
          scope,
        );
        yield* Ref.set(idleFiber, fiber);
      }),
    );
  });

  const resolveProfile = Effect.fn("TtsService.resolveProfile")(function* (input: TtsRequest) {
    if (input.profile !== undefined && input.profile !== null) return input.profile;
    if (input.botId === undefined) return undefined;
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    if (sql === undefined) return undefined;
    const bot = yield* readBotById(input.botId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.orElseSucceed(() => undefined),
    );
    if (bot?.voiceProfile === undefined || bot.voiceProfile === null) return undefined;
    return bot.voiceProfile;
  });

  const synthesize = Effect.fn("TtsService.synthesize")(function* (input: TtsRequest) {
    const requestId = input.requestId ?? uuidV4Unsafe();
    if (input.text.trim().length === 0 || input.text.length > MAX_TEXT_CHARS) {
      return yield* new TtsFailedError({ requestId, reason: "invalid_text" });
    }
    const profile = yield* resolveProfile(input);
    if (profile === undefined) return yield* new TtsUnavailableError({ requestId, reason: "no_profile" });
    yield* gate.withPermits(1)(
      Effect.gen(function* () {
        const previous = yield* Ref.getAndSet(idleFiber, null);
        if (previous !== null) yield* Fiber.interrupt(previous);
        yield* Ref.update(activity, (state) => ({ loaded: true, active: state.active + 1 }));
      }),
    );
    const fiber = yield* driver.synthesize({ profile, text: input.text }).pipe(
      Effect.ensuring(
        Ref.update(activity, (state) => ({ ...state, active: Math.max(0, state.active - 1) })),
      ),
      Effect.forkChild,
    );
    yield* Ref.update(inflight, (current) => {
      const next = new Map(current);
      next.set(requestId, fiber);
      return next;
    });
    return yield* Fiber.join(fiber).pipe(
      Effect.flatMap((audio) =>
        audio.audio.byteLength === 0 || audio.audio.byteLength > MAX_AUDIO_BYTES
          ? Effect.fail(new TtsFailedError({ requestId, reason: "invalid_audio" }))
          : Effect.succeed({ requestId, ...audio }),
      ),
      Effect.catchTags({
        TtsUnavailableError: (error) => Effect.fail(new TtsUnavailableError({ requestId, reason: error.reason })),
        TtsFailedError: (error) => Effect.fail(new TtsFailedError({ requestId, reason: error.reason })),
      }),
      Effect.catchCauseIf(Cause.hasInterruptsOnly, () =>
        Effect.fail(new TtsCancelledError({ requestId })),
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Ref.update(inflight, (current) => {
            const next = new Map(current);
            next.delete(requestId);
            return next;
          });
          yield* scheduleIdle;
        }),
      ),
    );
  });

  const cancel = Effect.fn("TtsService.cancel")(function* (requestId: string) {
    const fiber = yield* gate.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(inflight);
        const found = current.get(requestId);
        if (found === undefined) return undefined;
        yield* Ref.update(inflight, (map) => {
          const next = new Map(map);
          next.delete(requestId);
          return next;
        });
        return found;
      }),
    );
    if (fiber === undefined) return false;
    yield* Fiber.interrupt(fiber);
    return true;
  });

  return TtsService.of({
    synthesize,
    cancel,
    status: Ref.get(activity),
  });
});

export const layer = Layer.effect(TtsService, make);
export const liveLayer = layer.pipe(Layer.provide(driverLayer));
