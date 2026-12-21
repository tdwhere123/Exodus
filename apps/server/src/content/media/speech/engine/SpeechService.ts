import {
  type EnvironmentSpeechModel,
  type EnvironmentSpeechStatus,
  type SpeechAcceleration,
  type SpeechModelUnloadTimeout,
  type SpeechTranscriptionOptions,
} from "@exodus/contracts/content";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import { removeSpeechFillerWords } from "../lexicon/fillerWords.ts";
import {
  DEFAULT_SPEECH_MODEL_ID,
  findSpeechModel,
  loadSpeechModels,
  type SpeechModel,
} from "./model.ts";
import { listNativeSpeechGpuDevices, loadNativeSpeechModel } from "./native.ts";
import { SILERO_VAD } from "../audio/silero.ts";
import { isSpeechPlatformSupported } from "../../../../platform/lifecycle/speechPlatform.ts";
import * as SpeechModelStore from "./SpeechModelStore.ts";
import { openSpeechStream, runSpeechTranscription } from "./speechExecution.ts";

import {
  type SpeechServiceShape,
  type SpeechModels,
  SpeechOperationError,
  SpeechUnsupportedPlatformError,
  SpeechBusyError,
  SpeechModelNotFoundError,
  SpeechDownloadCancelledError,
  decodeSpeechPcm,
  type SpeechError,
  MAX_SPEECH_DURATION_SECONDS,
  isSpeechError,
} from "./SpeechServiceContract.ts";
export {
  type SpeechStream,
  SpeechInvalidAudioError,
  SpeechOperationError,
  SpeechUnsupportedPlatformError,
  SpeechBusyError,
  SpeechModelNotFoundError,
  SpeechDownloadCancelledError,
  MAX_SPEECH_BYTES,
  decodeSpeechPcm,
  type SpeechError,
} from "./SpeechServiceContract.ts";

export class SpeechService extends Context.Service<SpeechService, SpeechServiceShape>()(
  "@exodus/server/content/media/speech/engine/SpeechService",
) {}

type LoadedModel = Awaited<ReturnType<typeof loadNativeSpeechModel>>;
const UNLOAD_MILLISECONDS: Record<Exclude<SpeechModelUnloadTimeout, "never">, number> = {
  immediately: 0,
  min_2: 2 * 60_000,
  min_5: 5 * 60_000,
  min_10: 10 * 60_000,
  min_15: 15 * 60_000,
  hour_1: 60 * 60_000,
};

const make = Effect.gen(function* () {
  const speechModels = yield* Effect.promise(() => loadSpeechModels());
  const getModel = (modelId: string) => findSpeechModel(speechModels, modelId);
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const store = yield* SpeechModelStore.SpeechModelStore;
  const scope = yield* Effect.scope;
  const clock = yield* Clock.Clock;
  const now = () => clock.currentTimeMillisUnsafe();
  const libc = platform === "linux" ? yield* HostProcess.LinuxLibc : undefined;
  const unsupportedReason = isSpeechPlatformSupported(platform, architecture, libc)
    ? null
    : `voice transcription is not available on ${platform}-${architecture}`;

  let model: LoadedModel | undefined;
  let loadedModelId: string | undefined;
  let loadedAcceleration: string | undefined;
  let autoCpuModel: string | undefined;
  let loading: Promise<LoadedModel> | undefined;
  const discoverGpuDevices = yield* Effect.tryPromise({
    try: () => listNativeSpeechGpuDevices(),
    catch: (cause) => new SpeechOperationError({ operation: "discover GPU devices", cause }),
  }).pipe(Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? Duration.infinity : "1 minute")));
  let downloading:
    | {
        modelId: string;
        downloaded: number;
        verifying: boolean;
        fiber: Deferred.Deferred<Fiber.Fiber<string, SpeechError>>;
      }
    | undefined;
  let activeTranscriptions = 0;
  // One native request at a time; the slot is a promise so unload waits for it.
  let activeOperation: Promise<unknown> | undefined;
  const operationBusy = () => Boolean(activeOperation || downloading);
  let closing = false;
  // @effect-diagnostics-next-line abortControllerInEffect:off - Cached native workers must also stop on service shutdown.
  const lifetime = new AbortController();
  let unloadTimeout: SpeechModelUnloadTimeout = "min_15";

  // Deadlines are absolute: the consumer fiber registers its sleep a few scheduler
  // hops after the request, so a relative delay would drift.
  const unloadRequests = yield* Queue.sliding<{ deadline: number } | null>(1);
  const clearUnloadTimer = () => Queue.offerUnsafe(unloadRequests, null);
  const scheduleUnload = (minimumDelayMs = 0) => {
    clearUnloadTimer();
    if (!model || closing || unloadTimeout === "never") return;
    Queue.offerUnsafe(unloadRequests, {
      deadline: now() + Math.max(minimumDelayMs, UNLOAD_MILLISECONDS[unloadTimeout]),
    });
  };

  const forgetModel = (target: LoadedModel) => {
    if (model !== target) return;
    model = undefined;
    loadedModelId = undefined;
    loadedAcceleration = undefined;
  };
  const disposeModel = async () => {
    const target = model;
    if (!target) return;
    forgetModel(target);
    await target.dispose();
  };
  // Stops the isolated process without waiting for native work to settle.
  const dropModel = (target: LoadedModel) => {
    forgetModel(target);
    void Promise.resolve()
      .then(() => target.dispose())
      .catch(() => undefined);
  };

  // Auto placement may land on a GPU the native engine cannot actually run; one retry on
  // this host's CPU recovers it. A GPU the person chose, and CPU itself, report the error.
  const canRetryOnCpu = (acceleration: SpeechAcceleration, loaded: LoadedModel) =>
    acceleration === "auto" && loaded.backend.toLowerCase() !== "cpu";

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      closing = true;
      clearUnloadTimer();
      lifetime.abort();
      await disposeModel();
    }),
  );

  yield* Stream.fromQueue(unloadRequests).pipe(
    Stream.switchMap((request) =>
      request === null
        ? Stream.empty
        : Stream.fromEffect(
            Effect.gen(function* () {
              yield* Effect.sleep(Math.max(0, request.deadline - now()));
              if (closing) return;
              if (operationBusy() || activeTranscriptions || loading) {
                scheduleUnload(1000);
                return;
              }
              yield* Effect.promise(() => disposeModel().catch(() => undefined)).pipe(
                Effect.uninterruptible,
              );
            }),
          ),
    ),
    Stream.runDrain,
    Effect.forkScoped,
  );

  type SettingsSnapshot = Effect.Success<
    ServerSettings.ServerSettingsService["Service"]["getSettings"]
  >;

  const selectedModel = (settings: SettingsSnapshot): SpeechModel =>
    getModel(settings.speechModelId) ?? getModel(DEFAULT_SPEECH_MODEL_ID)!;

  let silenceRetryAt = 0;
  const acquireSilenceModel = Effect.fn("SpeechService.acquireSilenceModel")(function* (
    purpose: "installation" | "recording",
  ) {
    if (purpose === "recording" && now() < silenceRetryAt) return undefined;
    const path = yield* store.download(SILERO_VAD).pipe(
      Effect.timeout(purpose === "recording" ? "15 seconds" : "2 minutes"),
      Effect.orElseSucceed(() => undefined),
    );
    if (path !== undefined) {
      silenceRetryAt = 0;
      return path;
    }
    silenceRetryAt = now() + 10 * 60_000;
    yield* Effect.logWarning("Silero unavailable; using raw audio with bounded ASR processing.");
  });

  // Publish the reservation before forking: a cached transfer can finish before forkIn returns.
  const downloadFiber = Effect.fn("SpeechService.downloadFiber")(function* (modelId: string) {
    const definition = getModel(modelId);
    if (!definition) return yield* new SpeechModelNotFoundError({ modelId });
    if (closing || activeOperation || (downloading && downloading.modelId !== modelId))
      return yield* new SpeechBusyError({ operation: "model download" });
    if (downloading) return yield* Deferred.await(downloading.fiber);
    const transfer = {
      modelId,
      downloaded: 0,
      verifying: false,
      fiber: Deferred.makeUnsafe<Fiber.Fiber<string, SpeechError>>(),
    };
    downloading = transfer;
    const fiber = yield* store
      .download(definition, {
        onProgress: (downloaded) => {
          transfer.downloaded = downloaded;
          transfer.verifying = false;
        },
        onVerificationStart: () => {
          transfer.verifying = true;
        },
      })
      .pipe(
        (modelDownload) =>
          Effect.all([modelDownload, acquireSilenceModel("installation")], { concurrency: 2 }),
        Effect.map(([modelPath]) => modelPath),
        Effect.mapError((cause) => speechError("model download", cause)),
        Effect.forkIn(scope),
      );
    fiber.addObserver(() => {
      if (downloading !== transfer) return;
      downloading = undefined;
      scheduleUnload();
    });
    yield* Deferred.succeed(transfer.fiber, fiber);
    return fiber;
  }, Effect.uninterruptible);

  const download = Effect.fn("SpeechService.download")(function* (modelId: string) {
    const exit = yield* Fiber.await(yield* downloadFiber(modelId));
    if (Exit.isSuccess(exit)) return exit.value;
    return yield* Cause.hasInterruptsOnly(exit.cause)
      ? new SpeechDownloadCancelledError({ modelId })
      : Effect.failCause(exit.cause);
  });

  const installedModelPath = (definition: SpeechModel) =>
    store.installedPath(definition).pipe(
      Effect.filterOrFail(
        (modelPath) => modelPath !== undefined,
        () => new SpeechModelNotFoundError({ modelId: definition.id }),
      ),
    );

  const loadModel = async (
    modelPath: string,
    definition: SpeechModel,
    signal = lifetime.signal,
    requestedAcceleration = "auto",
  ) => {
    const acceleration =
      requestedAcceleration === "auto" && autoCpuModel === definition.id
        ? "cpu"
        : requestedAcceleration;
    if (model && loadedModelId === definition.id && loadedAcceleration === acceleration) {
      scheduleUnload();
      return model;
    }
    if (loading) return loading;
    await disposeModel();
    signal.throwIfAborted();
    const pending = loadNativeSpeechModel(modelPath, signal, undefined, acceleration).then(
      async (loaded) => {
        if (closing || signal.aborted) {
          await loaded.dispose();
          signal.throwIfAborted();
          throw new SpeechBusyError({ operation: "model preparation" });
        }
        model = loaded;
        loadedModelId = definition.id;
        loadedAcceleration = acceleration;
        scheduleUnload();
        return loaded;
      },
    );
    const release = () => {
      if (loading === pending) loading = undefined;
    };
    loading = pending;
    signal.addEventListener("abort", release, { once: true });
    try {
      return await pending;
    } finally {
      signal.removeEventListener("abort", release);
      release();
    }
  };

  const speechError = (operation: string, cause: unknown): SpeechError =>
    isSpeechError(cause) ? cause : new SpeechOperationError({ operation, cause });

  const attempt = <A>(operation: string, run: (signal: AbortSignal) => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => speechError(operation, cause) });

  // The busy slot is released by a finalizer, so interrupting the fiber frees it at
  // once instead of waiting for native work that may never settle.
  const exclusive = <A, E, R>(operation: string, effect: Effect.Effect<A, E, R>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.suspend<A, E | SpeechBusyError, R>(() => {
        if (closing || operationBusy()) return Effect.fail(new SpeechBusyError({ operation }));
        const gate = Promise.withResolvers<void>();
        activeOperation = gate.promise;
        return restore(effect).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (activeOperation === gate.promise) activeOperation = undefined;
              scheduleUnload(
                operation === "model preparation" ? MAX_SPEECH_DURATION_SECONDS * 1000 : 0,
              );
              gate.resolve();
            }),
          ),
        );
      }),
    );

  const readSettings = (operation: string) =>
    serverSettings.getSettings.pipe(
      Effect.tap((settings) =>
        Effect.sync(() => {
          if (settings.speechModelId !== autoCpuModel || settings.speechAcceleration !== "auto")
            autoCpuModel = undefined;
          if (unloadTimeout !== settings.speechModelUnloadTimeout) {
            unloadTimeout = settings.speechModelUnloadTimeout;
            scheduleUnload();
          }
        }),
      ),
      Effect.mapError((cause) => new SpeechOperationError({ operation, cause })),
    );

  const writeSettings = (
    operation: string,
    patch: Parameters<ServerSettings.ServerSettingsService["Service"]["updateSettings"]>[0],
  ) =>
    serverSettings
      .updateSettings(patch)
      .pipe(Effect.mapError((cause) => new SpeechOperationError({ operation, cause })));

  const currentStatus = Effect.fn("SpeechService.currentStatus")(function* (
    settings: SettingsSnapshot,
  ): Effect.fn.Return<EnvironmentSpeechStatus> {
    if (unsupportedReason) return { supported: false, reason: unsupportedReason };
    const definition = selectedModel(settings);
    const ready = yield* store.isReady(definition);
    const gpuDevices = yield* discoverGpuDevices.pipe(Effect.orElseSucceed(() => []));
    const autoUsesCpu =
      gpuDevices.length === 0 ||
      autoCpuModel === definition.id ||
      (loadedModelId === definition.id &&
        loadedAcceleration === "auto" &&
        model?.backend.toLowerCase() === "cpu");
    return {
      supported: true,
      state: activeTranscriptions > 0 ? "transcribing" : ready ? "ready" : "missing-model",
      modelId: definition.id,
      model: definition.name,
      size: definition.size,
      supportsStreaming: definition.supportsStreaming,
      supportsBufferedStreaming: true,
      supportsModelLinking: true,
      supportsTranslation: definition.supportsTranslation,
      languages: definition.languages,
      supportsLanguageDetection: definition.supportsLanguageDetection,
      acceleration: settings.speechAcceleration,
      benchmarkTier:
        settings.speechAcceleration === "cpu" ||
        (settings.speechAcceleration === "auto" && autoUsesCpu)
          ? "cpu"
          : "accelerated",
      modelUnloadTimeout: settings.speechModelUnloadTimeout,
      gpuDevices,
    };
  });

  const listModels = Effect.fn("SpeechService.listModels")(function* (
    settings: SettingsSnapshot,
    includeBenchmarks: boolean,
  ): Effect.fn.Return<SpeechModels> {
    const selected = selectedModel(settings);
    const models = yield* Effect.forEach(
      speechModels,
      (definition) =>
        Effect.all([store.isReady(definition), store.linkedFrom(definition)]).pipe(
          Effect.map(([ready, linkedFrom]): EnvironmentSpeechModel => {
            const operation = downloading?.modelId === definition.id ? downloading : undefined;
            return {
              id: definition.id,
              name: definition.name,
              description: definition.description,
              size: definition.size,
              languages: definition.languages,
              accuracy: definition.accuracy,
              speed: definition.speed,
              ...(includeBenchmarks ? { benchmark: definition.benchmark } : {}),
              recommended: definition.recommended,
              supportsStreaming: definition.supportsStreaming,
              supportsLanguageDetection: definition.supportsLanguageDetection,
              supportsTranslation: definition.supportsTranslation,
              active: ready && selected.id === definition.id,
              state: operation
                ? operation.verifying
                  ? "verifying"
                  : "downloading"
                : ready
                  ? "installed"
                  : "downloadable",
              ...(operation ? { downloaded: operation.downloaded } : {}),
              ...(ready && linkedFrom ? { linkedFrom } : {}),
            };
          }),
        ),
      { concurrency: "unbounded" },
    );
    return { models };
  });

  const freshStatus = (operation: string) =>
    readSettings(operation).pipe(Effect.flatMap(currentStatus));
  const readModels = (includeBenchmarks: boolean) =>
    readSettings("model listing").pipe(
      Effect.flatMap((settings) => listModels(settings, includeBenchmarks)),
    );
  const modelsEffect = readModels(false);

  const requireSupported = Effect.suspend(() =>
    unsupportedReason
      ? Effect.fail(new SpeechUnsupportedPlatformError({ platform, architecture }))
      : Effect.void,
  );

  const finalizeTranscript = (
    text: string,
    options: SpeechTranscriptionOptions,
    language: string | undefined,
  ) => {
    return (
      options.speechRemoveFillerWords
        ? removeSpeechFillerWords(text, language, options.speechCorrectionWord)
        : text
    ).trim();
  };

  const prepareModel = readSettings("model preparation").pipe(
    Effect.flatMap((settings) =>
      exclusive(
        "model preparation",
        requireSupported.pipe(
          Effect.andThen(installedModelPath(selectedModel(settings))),
          Effect.flatMap((modelPath) =>
            attempt("model preparation", (signal) =>
              loadModel(
                modelPath,
                selectedModel(settings),
                AbortSignal.any([signal, lifetime.signal]),
                settings.speechAcceleration,
              ),
            ).pipe(
              Effect.timeout("2 minutes"),
              Effect.catchTags({
                TimeoutError: (cause) =>
                  Effect.fail(new SpeechOperationError({ operation: "model preparation", cause })),
              }),
            ),
          ),
        ),
      ),
    ),
  );

  const silenceModelPath = Effect.fn("SpeechService.silenceModelPath")(function* (
    loaded: LoadedModel,
    options: SpeechTranscriptionOptions,
    nativeStreaming: boolean,
  ) {
    if (!options.speechSilenceFiltering && (nativeStreaming || loaded.supportsLongForm))
      return undefined;
    return yield* acquireSilenceModel("recording");
  });

  const transcribe: SpeechService["Service"]["transcribe"] = Effect.fn("SpeechService.transcribe")(
    function* (pcmBytes, options) {
      const settings = yield* readSettings("transcription");
      return yield* exclusive(
        "transcription",
        Effect.gen(function* () {
          yield* requireSupported;
          const pcm = yield* Effect.try({
            try: () => decodeSpeechPcm(pcmBytes),
            catch: (cause) => speechError("transcription", cause),
          });
          if (pcm.length === 0) return "";
          activeTranscriptions += 1;
          return yield* Effect.suspend(() => {
            const definition = selectedModel(settings);
            return installedModelPath(definition).pipe(
              Effect.flatMap((modelPath) =>
                runSpeechTranscription({
                  lifetimeSignal: lifetime.signal,
                  acceleration: settings.speechAcceleration,
                  definition,
                  modelPath,
                  pcm,
                  options,
                  loadModel,
                  dropModel,
                  setAutoCpuModel: (modelId) => {
                    autoCpuModel = modelId;
                  },
                  canRetryOnCpu,
                  silenceModelPath,
                  finalizeTranscript,
                  speechError,
                }),
              ),
            );
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                activeTranscriptions -= 1;
              }),
            ),
          );
        }),
      );
    },
  );

  const openStream = (options: SpeechTranscriptionOptions) =>
    openSpeechStream(
      {
        requireSupported,
        lifetimeSignal: lifetime.signal,
        canStart: () => !closing && !operationBusy(),
        beginSlot: (gate) => {
          activeOperation = gate;
          activeTranscriptions += 1;
        },
        endSlot: (gate) => {
          activeTranscriptions -= 1;
          if (activeOperation === gate) activeOperation = undefined;
          scheduleUnload();
        },
        readSettings,
        selectedModel,
        installedModelPath,
        loadModel,
        getLoading: () => loading,
        forgetModel,
        setAutoCpuModel: (modelId) => {
          autoCpuModel = modelId;
        },
        canRetryOnCpu,
        silenceModelPath,
        finalizeTranscript,
        attempt,
      },
      options,
    );

  return SpeechService.of({
    status: freshStatus("status"),
    models: readModels,
    prepareModel,
    transcribe,
    startStream: Effect.fn("SpeechService.startStream")(function* (options) {
      const session = yield* Scope.fork(yield* Effect.scope);
      return yield* openStream(options).pipe(
        Scope.provide(session),
        Effect.onError((cause) => Scope.close(session, Exit.failCause(cause))),
      );
    }),
    downloadModel: Effect.fn("SpeechService.downloadModel")(function* (modelId) {
      yield* requireSupported;
      const cancelled = yield* download(modelId).pipe(
        Effect.as(false),
        Effect.catchTags({ SpeechDownloadCancelledError: () => Effect.succeed(true) }),
      );
      return { ...(yield* modelsEffect), cancelled };
    }),
    selectModel: Effect.fn("SpeechService.selectModel")((modelId) =>
      exclusive(
        "model selection",
        Effect.gen(function* () {
          const definition = getModel(modelId);
          if (!definition || !(yield* store.isReady(definition)))
            return yield* new SpeechModelNotFoundError({ modelId });
          yield* attempt("model selection", () => disposeModel());
          yield* writeSettings("model selection", { speechModelId: modelId });
        }),
      ).pipe(Effect.andThen(modelsEffect)),
    ),
    cancelDownload: Effect.fn("SpeechService.cancelDownload")((modelId) =>
      Effect.suspend(() =>
        downloading?.modelId === modelId
          ? Deferred.await(downloading.fiber).pipe(Effect.flatMap(Fiber.interrupt))
          : Effect.void,
      ).pipe(Effect.andThen(modelsEffect)),
    ),
    removeModel: Effect.fn("SpeechService.removeModel")((modelId) =>
      exclusive(
        "model removal",
        Effect.gen(function* () {
          const settings = yield* readSettings("model removal");
          const definition = getModel(modelId);
          if (!definition) return yield* new SpeechModelNotFoundError({ modelId });
          yield* attempt("model removal", async () => {
            await loading?.catch(() => undefined);
            if (loadedModelId === modelId) await disposeModel();
          });
          yield* store
            .remove(definition)
            .pipe(Effect.mapError((cause) => speechError("model removal", cause)));
          if (selectedModel(settings).id !== modelId) return;
          const candidates = yield* Effect.forEach(
            speechModels.filter((candidate) => candidate.id !== modelId),
            (candidate) =>
              store.isReady(candidate).pipe(Effect.map((ready) => ({ candidate, ready }))),
            { concurrency: "unbounded" },
          );
          const replacement = candidates.find(({ ready }) => ready)?.candidate;
          if (replacement) yield* writeSettings("model removal", { speechModelId: replacement.id });
        }),
      ).pipe(Effect.andThen(modelsEffect)),
    ),
    linkModels: Effect.fn("SpeechService.linkModels")(function* (source) {
      yield* requireSupported;
      const settings = yield* readSettings("model linking");
      const linked = yield* exclusive(
        "model linking",
        store
          .link(speechModels, source)
          .pipe(Effect.mapError((cause) => speechError("model linking", cause))),
      );
      const first = linked[0];
      if (first === undefined) return yield* new SpeechModelNotFoundError({ modelId: source });
      if (!(yield* store.isReady(selectedModel(settings))))
        yield* writeSettings("model linking", { speechModelId: first });
      return yield* modelsEffect;
    }),
    updateAcceleration: Effect.fn("SpeechService.updateAcceleration")((acceleration) =>
      writeSettings("acceleration update", { speechAcceleration: acceleration }).pipe(
        Effect.andThen(freshStatus("acceleration update")),
      ),
    ),
    updateModelUnloadTimeout: Effect.fn("SpeechService.updateModelUnloadTimeout")((timeout) =>
      writeSettings("model unload timeout update", { speechModelUnloadTimeout: timeout }).pipe(
        Effect.andThen(freshStatus("model unload timeout update")),
      ),
    ),
  });
});

const makeOnDemand = Effect.gen(function* () {
  const context = yield* Effect.context<Effect.Services<typeof make>>();
  const layerScope = yield* Effect.scope;
  type State =
    | { readonly kind: "idle" }
    | { readonly kind: "loading"; readonly deferred: Deferred.Deferred<SpeechService["Service"]> }
    | { readonly kind: "ready"; readonly service: SpeechService["Service"] };
  const state = yield* Ref.make<State>({ kind: "idle" });
  const realize = Effect.fn("SpeechService.realize")(() =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const deferred = yield* Deferred.make<SpeechService["Service"]>();
        const loading = { kind: "loading", deferred } as const;
        const current = yield* Ref.modify(state, (current) =>
          current.kind === "idle" ? [loading, loading] : [current, current],
        );
        if (current.kind === "ready") return current.service;
        if (current.kind === "loading" && current.deferred !== deferred) {
          return yield* restore(Deferred.await(current.deferred));
        }
        yield* make.pipe(
          Effect.provideContext(context),
          Effect.interruptible,
          Effect.onExit((exit) =>
            Ref.set(
              state,
              Exit.isSuccess(exit) ? { kind: "ready", service: exit.value } : { kind: "idle" },
            ).pipe(Effect.andThen(Deferred.done(deferred, exit))),
          ),
          Effect.forkIn(layerScope, { startImmediately: true }),
        );
        return yield* restore(Deferred.await(deferred));
      }),
    ),
  );
  return SpeechService.of({
    status: realize().pipe(Effect.flatMap((service) => service.status)),
    models: Effect.fn("SpeechService.models")((includeBenchmarks) =>
      realize().pipe(Effect.flatMap((service) => service.models(includeBenchmarks))),
    ),
    downloadModel: Effect.fn("SpeechService.downloadModel")((modelId) =>
      realize().pipe(Effect.flatMap((service) => service.downloadModel(modelId))),
    ),
    selectModel: Effect.fn("SpeechService.selectModel")((modelId) =>
      realize().pipe(Effect.flatMap((service) => service.selectModel(modelId))),
    ),
    cancelDownload: Effect.fn("SpeechService.cancelDownload")((modelId) =>
      realize().pipe(Effect.flatMap((service) => service.cancelDownload(modelId))),
    ),
    removeModel: Effect.fn("SpeechService.removeModel")((modelId) =>
      realize().pipe(Effect.flatMap((service) => service.removeModel(modelId))),
    ),
    linkModels: Effect.fn("SpeechService.linkModels")((source) =>
      realize().pipe(Effect.flatMap((service) => service.linkModels(source))),
    ),
    prepareModel: realize().pipe(Effect.flatMap((service) => service.prepareModel)),
    transcribe: Effect.fn("SpeechService.transcribe")((pcmBytes, options) =>
      realize().pipe(Effect.flatMap((service) => service.transcribe(pcmBytes, options))),
    ),
    startStream: Effect.fn("SpeechService.startStream")((options) =>
      realize().pipe(Effect.flatMap((service) => service.startStream(options))),
    ),
    updateAcceleration: Effect.fn("SpeechService.updateAcceleration")((acceleration) =>
      realize().pipe(Effect.flatMap((service) => service.updateAcceleration(acceleration))),
    ),
    updateModelUnloadTimeout: Effect.fn("SpeechService.updateModelUnloadTimeout")((timeout) =>
      realize().pipe(Effect.flatMap((service) => service.updateModelUnloadTimeout(timeout))),
    ),
  });
});

export const layer = Layer.effect(SpeechService, makeOnDemand);
