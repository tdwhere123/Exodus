import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { EnvironmentSpeechModel } from "@exodus/contracts/content";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
  BearerConnectionTarget,
  type PreparedConnection,
} from "../../../../src/host/connection/model/model.ts";
import {
  installEnvironmentSpeechModel,
  linkEnvironmentSpeechModels,
  postProcessEnvironmentSpeech,
  prepareEnvironmentSpeechModel,
  removeEnvironmentSpeechModel,
  updateEnvironmentSpeechAcceleration,
  updateEnvironmentSpeechUnloadTimeout,
} from "../../../../src/content/media/voice/environment.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PREPARED: PreparedConnection = {
  environmentId: ENVIRONMENT_ID,
  label: "Remote environment",
  httpBaseUrl: "https://remote.example.test",
  socketUrl: "wss://remote.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "token" },
  target: new BearerConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "Remote environment",
    connectionId: "connection-1",
  }),
};

const model = (
  state: EnvironmentSpeechModel["state"],
  active: boolean,
): EnvironmentSpeechModel => ({
  id: "voxtral-mini",
  name: "Voxtral Mini",
  description: "",
  size: 1,
  languages: ["en"],
  accuracy: 1,
  speed: 1,
  recommended: false,
  supportsStreaming: false,
  supportsLanguageDetection: false,
  supportsTranslation: false,
  active,
  state,
});

describe("installEnvironmentSpeechModel", () => {
  it.effect.each([
    {
      name: "keeps the current model after a cancelled download",
      downloaded: model("downloadable", false),
      selects: false,
    },
    {
      name: "selects the model once its download finishes",
      downloaded: model("installed", false),
      selects: true,
    },
    {
      name: "leaves a model already in use alone",
      downloaded: model("installed", true),
      selects: false,
    },
  ])("$name", ({ downloaded, selects }) =>
    Effect.gen(function* () {
      const paths: string[] = [];
      const client = HttpClient.make((request) => {
        const path = new URL(request.url).pathname;
        paths.push(path);
        const answer = path.endsWith("/select") ? model("installed", true) : downloaded;
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, Response.json({ models: [answer] })),
        );
      });

      const { models } = yield* installEnvironmentSpeechModel(PREPARED, downloaded.id).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );

      expect(paths).toEqual([
        "/api/voice/models/download",
        ...(selects ? ["/api/voice/models/select"] : []),
      ]);
      expect(models[0]?.active).toBe(selects || downloaded.active);
    }),
  );

  it.effect("keeps the current model when cancellation leaves the weights installed", () =>
    Effect.gen(function* () {
      const downloaded = model("installed", false);
      const client = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(
              new URL(request.url).pathname.endsWith("/select")
                ? { models: [model("installed", true)] }
                : { models: [downloaded], cancelled: true },
            ),
          ),
        ),
      );
      const { models } = yield* installEnvironmentSpeechModel(PREPARED, downloaded.id).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );
      expect(models).toEqual([downloaded]);
    }),
  );
});

const readyStatus = {
  supported: true,
  state: "ready",
  modelId: "voxtral-mini",
  model: "Voxtral Mini",
  size: 1,
  supportsStreaming: false,
  supportsTranslation: false,
  acceleration: "cpu",
  modelUnloadTimeout: "min_15",
  gpuDevices: [],
};

describe("speech-to-text endpoint paths", () => {
  it.effect("calls prepare, remove, link, acceleration, unload, and post-process", () =>
    Effect.gen(function* () {
      const paths: string[] = [];
      const client = HttpClient.make((request) => {
        const path = new URL(request.url).pathname;
        paths.push(`${request.method} ${path}`);
        const body = path.endsWith("/post-process")
          ? { text: "cleaned" }
          : path.endsWith("/acceleration")
            ? readyStatus
            : path.endsWith("/model-unload-timeout")
              ? { ...readyStatus, modelUnloadTimeout: "min_5" }
              : path.endsWith("/prepare")
                ? null
                : { models: [] };
        return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body)));
      });
      const provide = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
        effect.pipe(Effect.provideService(HttpClient.HttpClient, client));

      yield* provide(prepareEnvironmentSpeechModel(PREPARED));
      const removed = yield* provide(removeEnvironmentSpeechModel(PREPARED, "voxtral-mini"));
      const linked = yield* provide(linkEnvironmentSpeechModels(PREPARED, "/models/cache"));
      const accelerated = yield* provide(updateEnvironmentSpeechAcceleration(PREPARED, "cpu"));
      const unloaded = yield* provide(updateEnvironmentSpeechUnloadTimeout(PREPARED, "min_5"));
      const processed = yield* provide(
        postProcessEnvironmentSpeech(PREPARED, {
          transcript: "hello",
          draft: { text: "hello", selection: { start: 5, end: 5 } },
          options: {
            speechCustomWords: [],
            speechPostProcessingPrompt: { mode: "default", customInstructions: "" },
          },
        }),
      );

      expect(paths).toEqual([
        "POST /api/voice/models/prepare",
        "POST /api/voice/models/remove",
        "POST /api/voice/models/link",
        "POST /api/voice/acceleration",
        "POST /api/voice/model-unload-timeout",
        "POST /api/voice/post-process",
      ]);
      expect(removed.models).toEqual([]);
      expect(linked.models).toEqual([]);
      expect(accelerated).toMatchObject({ acceleration: "cpu", benchmarkTier: "cpu" });
      expect(unloaded).toMatchObject({ modelUnloadTimeout: "min_5" });
      expect(processed.text).toBe("cleaned");
    }),
  );
});
