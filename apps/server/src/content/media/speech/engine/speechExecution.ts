import {
  SPEECH_STREAM_MAX_CHUNK_BYTES,
  type SpeechAcceleration,
  type SpeechTranscriptionOptions,
} from "@exodus/contracts/content";
import * as Effect from "effect/Effect";

import {
  makeSpeechTextCorrector,
  normalizeSpeechCustomWords,
  speechRecognitionWords,
} from "../lexicon/customWords.ts";
import { effectiveSpeechLanguage, type SpeechModel } from "./model.ts";
import type { loadNativeSpeechModel } from "./native.ts";
import { nativeSpeechLanguage } from "./nativeLanguage.ts";
import {
  decodeSpeechPcm,
  MAX_SPEECH_BYTES,
  SpeechBusyError,
  SpeechInvalidAudioError,
  type SpeechError,
  type SpeechUnsupportedPlatformError,
} from "./SpeechServiceContract.ts";

export type LoadedSpeechModel = Awaited<ReturnType<typeof loadNativeSpeechModel>>;

export interface SpeechStreamContext<SettingsSnapshot> {
  readonly requireSupported: Effect.Effect<void, SpeechUnsupportedPlatformError>;
  readonly lifetimeSignal: AbortSignal;
  readonly canStart: () => boolean;
  readonly beginSlot: (gate: Promise<void>) => void;
  readonly endSlot: (gate: Promise<void>) => void;
  readonly readSettings: (operation: string) => Effect.Effect<SettingsSnapshot, SpeechError>;
  readonly selectedModel: (settings: SettingsSnapshot) => SpeechModel;
  readonly installedModelPath: (definition: SpeechModel) => Effect.Effect<string, SpeechError>;
  readonly loadModel: (
    modelPath: string,
    definition: SpeechModel,
    signal: AbortSignal,
    acceleration: string,
  ) => Promise<LoadedSpeechModel>;
  readonly getLoading: () => Promise<LoadedSpeechModel> | undefined;
  readonly forgetModel: (target: LoadedSpeechModel) => void;
  readonly setAutoCpuModel: (modelId: string) => void;
  readonly canRetryOnCpu: (acceleration: SpeechAcceleration, loaded: LoadedSpeechModel) => boolean;
  readonly silenceModelPath: (
    loaded: LoadedSpeechModel,
    options: SpeechTranscriptionOptions,
    nativeStreaming: boolean,
  ) => Effect.Effect<string | undefined>;
  readonly finalizeTranscript: (
    text: string,
    options: SpeechTranscriptionOptions,
    language: string | undefined,
  ) => string;
  readonly attempt: <A>(
    operation: string,
    run: (signal: AbortSignal) => Promise<A>,
  ) => Effect.Effect<A, SpeechError>;
}

export interface SpeechTranscriptionContext {
  readonly lifetimeSignal: AbortSignal;
  readonly acceleration: SpeechAcceleration;
  readonly definition: SpeechModel;
  readonly modelPath: string;
  readonly pcm: Float32Array;
  readonly options: SpeechTranscriptionOptions;
  readonly loadModel: (
    modelPath: string,
    definition: SpeechModel,
    signal: AbortSignal,
    acceleration: string,
  ) => Promise<LoadedSpeechModel>;
  readonly dropModel: (target: LoadedSpeechModel) => void;
  readonly setAutoCpuModel: (modelId: string) => void;
  readonly canRetryOnCpu: (acceleration: SpeechAcceleration, loaded: LoadedSpeechModel) => boolean;
  readonly silenceModelPath: (
    loaded: LoadedSpeechModel,
    options: SpeechTranscriptionOptions,
    nativeStreaming: boolean,
  ) => Effect.Effect<string | undefined>;
  readonly finalizeTranscript: (
    text: string,
    options: SpeechTranscriptionOptions,
    language: string | undefined,
  ) => string;
  readonly speechError: (operation: string, cause: unknown) => SpeechError;
}

const STREAM_OPERATION = "streaming transcription";

interface SpeechStreamState {
  finished: boolean;
  closed: boolean;
  started: boolean;
  loaded: LoadedSpeechModel | undefined;
  streamModel: LoadedSpeechModel;
  correct: (text: string) => string;
  translateToEnglish: boolean;
  readonly received: Float32Array[];
  retriedOnCpu: boolean;
  byteLength: number;
  busy: boolean;
  // Client revisions stay monotonic across a native restart, whose own counter resets.
  revisionBase: number;
  lastNativeRevision: number;
}

interface SpeechStreamSetup {
  readonly definition: SpeechModel;
  readonly modelPath: string;
  readonly acceleration: SpeechAcceleration;
  readonly options: SpeechTranscriptionOptions;
  readonly language: string;
  readonly dictionary: ReturnType<typeof normalizeSpeechCustomWords>;
  readonly customWords: readonly string[];
  readonly recognitionWords: readonly string[];
  readonly vadPath: string | undefined;
}

const loadModelWithSignal = (
  loadModel: SpeechTranscriptionContext["loadModel"],
  modelPath: string,
  definition: SpeechModel,
  lifetimeSignal: AbortSignal,
  acceleration: string,
  speechError: (operation: string, cause: unknown) => SpeechError,
) =>
  Effect.tryPromise({
    try: (signal) =>
      loadModel(modelPath, definition, AbortSignal.any([signal, lifetimeSignal]), acceleration),
    catch: (cause) => speechError("model preparation", cause),
  });

export const runSpeechTranscription = Effect.fnUntraced(function* (
  context: SpeechTranscriptionContext,
) {
  const language = effectiveSpeechLanguage(context.definition, context.options.speechLanguage);
  const translateToEnglish =
    context.options.speechTranslateToEnglish &&
    context.definition.supportsTranslation &&
    language !== "en";
  const loaded = yield* loadModelWithSignal(
    context.loadModel,
    context.modelPath,
    context.definition,
    context.lifetimeSignal,
    context.acceleration,
    context.speechError,
  );
  const vadPath = yield* context.silenceModelPath(loaded, context.options, false);
  const dictionary = normalizeSpeechCustomWords(context.options.speechCustomWords);
  const customWords = dictionary.map(({ term }) => term);
  const recognitionWords = speechRecognitionWords(context.options.speechHints, customWords);
  // The vocabulary capability guarantees plain transcription, not translation.
  const vocabularyFor = (inference: LoadedSpeechModel) =>
    inference.supportsVocabulary && !translateToEnglish ? recognitionWords : [];
  const transcribeWith = (inference: LoadedSpeechModel) =>
    Effect.tryPromise({
      try: (signal) => {
        // Interruption kills the isolated process; the next request reloads the model.
        signal.addEventListener("abort", () => context.dropModel(inference), { once: true });
        const hint = nativeSpeechLanguage(inference.languages, language);
        return inference.transcribe(
          context.pcm,
          {
            timestamps: "none",
            ...(hint ? { language: hint } : {}),
            ...(translateToEnglish
              ? { task: "translate" as const, targetLanguage: "en" as const }
              : {}),
            ...(vocabularyFor(inference).length > 0 ? { vocabulary: recognitionWords } : {}),
          },
          context.options.speechSilenceFiltering,
          vadPath,
        );
      },
      catch: (cause) => {
        context.dropModel(inference);
        return context.speechError("inference", cause);
      },
    });
  let inference = loaded;
  const result = yield* transcribeWith(loaded).pipe(
    Effect.catch((error) => {
      if (!context.canRetryOnCpu(context.acceleration, loaded)) return Effect.fail(error);
      return loadModelWithSignal(
        context.loadModel,
        context.modelPath,
        context.definition,
        context.lifetimeSignal,
        "cpu",
        context.speechError,
      ).pipe(
        Effect.flatMap((cpu) => {
          context.setAutoCpuModel(context.definition.id);
          inference = cpu;
          return transcribeWith(cpu);
        }),
      );
    }),
  );
  const correct = makeSpeechTextCorrector(
    vocabularyFor(inference).length > 0 ? [] : customWords,
    dictionary,
  );
  return context.finalizeTranscript(
    correct(result.text),
    context.options,
    translateToEnglish ? "en" : language === "auto" ? undefined : language,
  );
});

const acquireSpeechStreamLifecycle = Effect.fnUntraced(function* <SettingsSnapshot>(
  context: SpeechStreamContext<SettingsSnapshot>,
  state: SpeechStreamState,
  controller: AbortController,
) {
  const released = Promise.withResolvers<void>();
  yield* Effect.acquireRelease(
    Effect.suspend(() => {
      if (!context.canStart())
        return Effect.fail(new SpeechBusyError({ operation: STREAM_OPERATION }));
      context.beginSlot(released.promise);
      return Effect.void;
    }),
    () =>
      Effect.sync(() => {
        context.endSlot(released.promise);
        released.resolve();
      }),
  );
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      state.closed = true;
      if (state.finished) return;
      const dispose = Effect.promise(async () => {
        const pending = context.getLoading();
        controller.abort();
        await pending?.catch(() => undefined);
        if (state.loaded) {
          context.forgetModel(state.loaded);
          await state.loaded.dispose();
        }
      });
      if (state.loaded && state.started) {
        const loaded = state.loaded;
        yield* context
          .attempt("reset stream", () => loaded.reset())
          .pipe(
            Effect.timeout("2500 millis"),
            Effect.catch(() => dispose),
          );
      } else {
        yield* dispose;
      }
    }),
  );
});

async function beginSpeechStream(state: SpeechStreamState, setup: SpeechStreamSetup) {
  const { streamModel } = state;
  state.translateToEnglish =
    setup.options.speechTranslateToEnglish &&
    !streamModel.supportsStreaming &&
    streamModel.supportsTranslation &&
    setup.language !== "en";
  const vocabulary =
    streamModel.supportsVocabulary && !state.translateToEnglish && setup.recognitionWords.length
      ? setup.recognitionWords
      : undefined;
  const hint = nativeSpeechLanguage(streamModel.languages, setup.language);
  await streamModel.begin(
    {
      timestamps: "none",
      ...(hint ? { language: hint } : {}),
      ...(state.translateToEnglish ? { task: "translate", targetLanguage: "en" } : {}),
      ...(vocabulary ? { vocabulary } : {}),
    },
    setup.options.speechSilenceFiltering,
    setup.vadPath,
  );
  state.correct = makeSpeechTextCorrector(vocabulary ? [] : setup.customWords, setup.dictionary);
  state.started = true;
}

async function recoverSpeechStreamOnCpu<SettingsSnapshot>(
  context: SpeechStreamContext<SettingsSnapshot>,
  state: SpeechStreamState,
  setup: SpeechStreamSetup,
  signal: AbortSignal,
  cause: unknown,
) {
  state.started = false;
  if (state.closed || signal.aborted || state.retriedOnCpu) throw cause;
  if (!context.canRetryOnCpu(setup.acceleration, state.streamModel)) throw cause;
  state.retriedOnCpu = true;
  context.forgetModel(state.streamModel);
  await state.streamModel.dispose();
  if (state.closed || signal.aborted) throw cause;
  state.streamModel = await context.loadModel(setup.modelPath, setup.definition, signal, "cpu");
  context.setAutoCpuModel(setup.definition.id);
  state.loaded = state.streamModel;
  await beginSpeechStream(state, setup);
  let update: Awaited<ReturnType<LoadedSpeechModel["feed"]>> | undefined;
  for (const chunk of state.received) {
    if (state.closed || signal.aborted) throw new Error("Speech stream is closed.");
    update = await state.streamModel.feed(chunk);
  }
  return update;
}

const createStreamRunner =
  <SettingsSnapshot>(
    context: SpeechStreamContext<SettingsSnapshot>,
    state: SpeechStreamState,
    signal: AbortSignal,
  ) =>
  <A>(work: () => Promise<A>) =>
    context.attempt(STREAM_OPERATION, async () => {
      if (state.busy || state.finished || state.closed || !state.started || signal.aborted)
        throw new Error("Speech stream is not ready.");
      state.busy = true;
      try {
        return await work();
      } finally {
        state.busy = false;
      }
    });

function createSpeechStreamHandle<SettingsSnapshot>(
  context: SpeechStreamContext<SettingsSnapshot>,
  state: SpeechStreamState,
  setup: SpeechStreamSetup,
  signal: AbortSignal,
) {
  const run = createStreamRunner(context, state, signal);
  const recover = (cause: unknown) =>
    recoverSpeechStreamOnCpu(context, state, setup, signal, cause);
  return {
    feed: (bytes: Uint8Array) =>
      run(async () => {
        if (
          bytes.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES ||
          state.byteLength + bytes.byteLength > MAX_SPEECH_BYTES
        )
          throw new SpeechInvalidAudioError({
            byteLength: bytes.byteLength,
            message: "Speech stream audio limit exceeded.",
          });
        const pcm = decodeSpeechPcm(bytes);
        state.byteLength += bytes.byteLength;
        state.received.push(pcm);
        let update: Awaited<ReturnType<LoadedSpeechModel["feed"]>> | undefined;
        try {
          update = await state.streamModel.feed(pcm);
        } catch (cause) {
          update = await recover(cause);
          state.revisionBase += state.lastNativeRevision;
          state.lastNativeRevision = 0;
        }
        if (update) state.lastNativeRevision = update.revision;
        return {
          revision: state.revisionBase + (update?.revision ?? state.lastNativeRevision),
          text: update?.text
            ? {
                committed: state.correct(update.text.committed),
                tentative: state.correct(update.text.tentative),
              }
            : null,
        };
      }),
    finish: run(async () => {
      let text: string;
      try {
        text = await state.streamModel.finish().catch(async (cause: unknown) => {
          await recover(cause);
          if (state.closed || signal.aborted) throw cause;
          return state.streamModel.finish();
        });
      } catch (cause) {
        state.started = false;
        throw cause;
      }
      state.finished = true;
      return context.finalizeTranscript(
        state.correct(text),
        setup.options,
        state.translateToEnglish ? "en" : setup.language === "auto" ? undefined : setup.language,
      );
    }),
  };
}

// Stream setup shares the public startStream span.
export const openSpeechStream = Effect.fnUntraced(function* <
  SettingsSnapshot extends { readonly speechAcceleration: SpeechAcceleration },
>(context: SpeechStreamContext<SettingsSnapshot>, options: SpeechTranscriptionOptions) {
  yield* context.requireSupported;
  // @effect-diagnostics-next-line abortControllerInEffect:off - Stream cancellation must abort native work independently of the caller fiber.
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, context.lifetimeSignal]);
  const state: SpeechStreamState = {
    finished: false,
    closed: false,
    started: false,
    loaded: undefined,
    // Assigned immediately after loadModel succeeds, before any finalizer can observe started/feed/finish.
    streamModel: undefined as unknown as LoadedSpeechModel,
    correct: (text) => text,
    translateToEnglish: false,
    received: [],
    retriedOnCpu: false,
    byteLength: 0,
    busy: false,
    revisionBase: 0,
    lastNativeRevision: 0,
  };
  yield* acquireSpeechStreamLifecycle(context, state, controller);

  const settings = yield* context.readSettings(STREAM_OPERATION);
  const definition = context.selectedModel(settings);
  const language = effectiveSpeechLanguage(definition, options.speechLanguage);
  const dictionary = normalizeSpeechCustomWords(options.speechCustomWords);
  const customWords = dictionary.map(({ term }) => term);
  const recognitionWords = speechRecognitionWords(options.speechHints, customWords);
  state.correct = makeSpeechTextCorrector(customWords, dictionary);
  const modelPath = yield* context.installedModelPath(definition);
  const initialModel = yield* context.attempt(STREAM_OPERATION, () =>
    context.loadModel(modelPath, definition, signal, settings.speechAcceleration),
  );
  state.loaded = initialModel;
  state.streamModel = initialModel;
  const vadPath = yield* context.silenceModelPath(
    initialModel,
    options,
    initialModel.supportsStreaming,
  );
  const setup: SpeechStreamSetup = {
    definition,
    modelPath,
    acceleration: settings.speechAcceleration,
    options,
    language,
    dictionary,
    customWords,
    recognitionWords,
    vadPath,
  };
  yield* context.attempt(STREAM_OPERATION, async () => {
    try {
      await beginSpeechStream(state, setup);
    } catch (cause) {
      await recoverSpeechStreamOnCpu(context, state, setup, signal, cause);
    }
  });
  return createSpeechStreamHandle(context, state, setup, signal);
});
