import { isSecretReference, type SettingsSecretValue } from "@exodus/contracts/host";
import type { BotVoiceProfile } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { requireSettingsSecret } from "../../../../access/secrets/settingsSecretValue.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";

export class TtsUnavailableError extends Schema.TaggedError<TtsUnavailableError>()(
  "TtsUnavailableError",
  { requestId: Schema.String, reason: Schema.String },
) {}

export class TtsFailedError extends Schema.TaggedError<TtsFailedError>()("TtsFailedError", {
  requestId: Schema.String,
  reason: Schema.String,
}) {}

export type TtsAudioContentType = "audio/mpeg" | "audio/wav" | "audio/ogg";

export interface TtsAudio {
  readonly contentType: TtsAudioContentType;
  readonly audio: Uint8Array;
}

export class TtsDriver extends Context.Service<
  TtsDriver,
  {
    readonly synthesize: (input: {
      readonly profile: BotVoiceProfile;
      readonly text: string;
    }) => Effect.Effect<TtsAudio, TtsUnavailableError | TtsFailedError>;
  }
>()("@exodus/server/content/media/speech/tts/ttsDriver") {}

const unavailable = (reason: string) => new TtsUnavailableError({ requestId: "", reason });
const failed = (reason: string) => new TtsFailedError({ requestId: "", reason });

const readCredential = Effect.fn("TtsDriver.readCredential")(function* (
  value: SettingsSecretValue,
) {
  if (typeof value === "string" && value.trim() === "")
    return yield* unavailable("missing_credential");
  if (!isSecretReference(value)) return typeof value === "string" ? value.trim() : value;
  const resolver = Option.getOrUndefined(
    yield* Effect.serviceOption(SecretResolver.SecretResolver),
  );
  if (resolver === undefined) return yield* unavailable("missing_credential");
  return yield* requireSettingsSecret(resolver, value).pipe(
    Effect.mapError(() => unavailable("missing_credential")),
  );
});

const sniff = (audio: Uint8Array): TtsAudioContentType | undefined => {
  if (audio.length >= 3 && audio[0] === 0x49 && audio[1] === 0x44 && audio[2] === 0x33)
    return "audio/mpeg";
  if (audio.length >= 2 && audio[0] === 0xff && (audio[1]! & 0xe0) === 0xe0) return "audio/mpeg";
  if (
    audio.length >= 12 &&
    audio[0] === 0x52 &&
    audio[1] === 0x49 &&
    audio[2] === 0x46 &&
    audio[3] === 0x46
  ) {
    return "audio/wav";
  }
  if (
    audio.length >= 4 &&
    audio[0] === 0x4f &&
    audio[1] === 0x67 &&
    audio[2] === 0x67 &&
    audio[3] === 0x53
  ) {
    return "audio/ogg";
  }
  return undefined;
};

const collectBytes = (chunks: Iterable<Uint8Array>) => {
  let length = 0;
  for (const chunk of chunks) length += chunk.byteLength;
  const audio = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return audio;
};

const postAudio = Effect.fn("TtsDriver.postAudio")(function* (
  request: HttpClientRequest.HttpClientRequest,
) {
  const http = Option.getOrUndefined(yield* Effect.serviceOption(HttpClient.HttpClient));
  if (http === undefined) return yield* unavailable("http_unavailable");
  const response = yield* http.execute(request).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.timeout(Duration.seconds(20)),
    Effect.scoped,
    Effect.mapError(() => failed("provider_failed")),
  );
  if (response.status !== 200) return yield* unavailable("provider_rejected");
  const audio = new Uint8Array(
    yield* response.arrayBuffer.pipe(Effect.mapError(() => failed("provider_failed"))),
  );
  if (audio.byteLength === 0) return yield* failed("invalid_audio");
  return { contentType: "audio/mpeg" as const, audio };
});

const cloudSpeech = Effect.fn("TtsDriver.cloudSpeech")(function* (input: {
  readonly profile: BotVoiceProfile;
  readonly text: string;
  readonly credential: SettingsSecretValue;
  readonly url: string;
  readonly body: unknown;
  readonly header?: { readonly name: string; readonly value: string };
}) {
  const key = yield* readCredential(input.credential);
  const request = yield* HttpClientRequest.post(input.url).pipe(
    HttpClientRequest.bodyJson(input.body),
    Effect.map((prepared) =>
      input.header === undefined
        ? prepared.pipe(HttpClientRequest.bearerToken(key))
        : prepared.pipe(
            HttpClientRequest.setHeader(
              input.header.name,
              input.header.value.replace("{key}", key),
            ),
          ),
    ),
    Effect.mapError(() => failed("invalid_request")),
  );
  return yield* postAudio(request);
});

const runSidecar = Effect.fn("TtsDriver.runSidecar")(function* (input: {
  readonly command: string;
  readonly profile: BotVoiceProfile;
  readonly text: string;
}) {
  const command = input.command.trim();
  if (command.length === 0) return yield* unavailable("command_unconfigured");
  const spawner = Option.getOrUndefined(
    yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner),
  );
  if (spawner === undefined) return yield* unavailable("process_unavailable");
  const audio = yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(command, [input.profile.voiceId, String(input.profile.rate)], {
          stdin: { stream: Stream.make(new TextEncoder().encode(input.text)), endOnDone: true },
          stderr: "ignore",
        }),
      );
      const stdout = yield* child.stdout.pipe(Stream.runCollect);
      const exitCode = yield* child.exitCode;
      if (exitCode !== 0) return yield* failed("process_failed");
      return collectBytes(stdout);
    }),
  ).pipe(
    Effect.timeout(Duration.seconds(15)),
    Effect.mapError(() => failed("process_failed")),
  );
  const contentType = sniff(audio);
  if (contentType === undefined || audio.byteLength === 0) return yield* failed("invalid_audio");
  return { contentType, audio };
});

const synthesizeRequest = Effect.fn("TtsDriver.synthesize")(function* (input: {
  readonly profile: BotVoiceProfile;
  readonly text: string;
}) {
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  if (settingsService === undefined) return yield* unavailable("settings_unavailable");
  const settings = yield* settingsService.getSettings.pipe(
    Effect.mapError(() => unavailable("settings_unavailable")),
  );
  const { profile, text } = input;
  if (profile.provider === "system" || profile.provider === "local") {
    return yield* runSidecar({ command: settings.ttsSystemCommand, profile, text });
  }
  if (profile.provider === "openai") {
    return yield* cloudSpeech({
      profile,
      text,
      credential: settings.cloudSpeechCredentials.openai,
      url: "https://api.openai.com/v1/audio/speech",
      body: {
        model: "gpt-4o-mini-tts",
        voice: profile.voiceId,
        input: text,
        speed: profile.rate,
        response_format: "mp3",
      },
    });
  }
  if (profile.provider === "elevenlabs") {
    return yield* cloudSpeech({
      profile,
      text,
      credential: settings.cloudTtsCredentials.elevenlabs,
      url: `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(profile.voiceId)}`,
      body: { text, model_id: "eleven_flash_v2_5" },
      header: { name: "xi-api-key", value: "{key}" },
    });
  }
  return yield* cloudSpeech({
    profile,
    text,
    credential: settings.cloudSpeechCredentials.openrouter,
    url: "https://openrouter.ai/api/v1/audio/speech",
    body: {
      model: "openai/gpt-4o-mini-tts",
      voice: profile.voiceId,
      input: text,
      speed: profile.rate,
      response_format: "mp3",
    },
  });
});

const synthesize = (input: { readonly profile: BotVoiceProfile; readonly text: string }) =>
  synthesizeRequest(input).pipe(
    Effect.catchIf(
      (error) => error._tag !== "TtsUnavailableError" && error._tag !== "TtsFailedError",
      () => Effect.fail(failed("provider_failed")),
    ),
  );

export const driverLayer = Layer.succeed(TtsDriver, { synthesize });
