import {
  VOICE_RECORDING_LIMIT_SECONDS,
  VoiceInputController,
  type VoiceInputState,
} from "@exodus/client-runtime/content";
import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import type { SpeechTranscriptionOptions } from "@exodus/contracts/content";
import type { ExecutionQueuePause } from "@exodus/contracts/execution";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { useEnvironment } from "~/environments/environments";
import { useEnvironmentScope, usePreparedConnection } from "~/environments/access";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "~/environments/settings/clientSettings";

import { appleSpeechAvailability } from "./capture/appleSpeech";
import { listBrowserMicrophones } from "./capture/browserMicrophones";
import {
  createAppleSpeechVoiceInputPlatform,
  createBrowserVoiceInputPlatform,
} from "./capture/browserVoiceInput";
import {
  stopActiveMessageReadAloud,
  stopMessageReadAloudForRun,
} from "./playback/messageReadAloud";
import { preferredMicrophoneId } from "./microphoneOrder";
import {
  SPEECH_ACTION_FAILED,
  environmentNeedsSpeechSetup,
  suggestedSpeechModel,
} from "./speechCatalog";
import { createEnvironmentSpeechCommands } from "./speechCommands";
import { speechEngineKey, useSpeechRoute } from "./speechRoute";
import { useSpeechCatalog } from "./useSpeechCatalog";
import {
  createVoiceRunStopObserver,
  voiceRunScopeKey,
  type VoiceRunScope,
  type VoiceRunStop,
} from "./session/voiceRunStop";

import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type { VoiceDictationControlProps, VoiceDictationStatus } from "./VoiceDictationControl";

const IDLE_VOICE_STATE: VoiceInputState = {
  phase: "idle",
  error: null,
  errorAction: null,
};

function isBrowserAudioCaptureSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof AudioContext !== "undefined"
  );
}

function mapVoiceInputPhaseToDictationStatus(
  phase: VoiceInputState["phase"],
): VoiceDictationStatus {
  switch (phase) {
    case "preparing":
    case "recording":
      return "recording";
    case "transcribing":
    case "post-processing":
      return "transcribing";
    case "error":
      return "error";
    case "idle":
      return "idle";
  }
}

interface BrowserVoiceControl {
  readonly control: Omit<VoiceDictationControlProps, "onInsertTranscript">;
  readonly stopForRun: (stop: VoiceRunStop, local: boolean) => void;
}

export function useBrowserVoiceControl(input: {
  readonly mainVersion?: number | null | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly conversationId: ConversationId | null;
  readonly store: InteractionTargetStore;
  readonly voiceScope: VoiceRunScope | null;
  readonly voicePause: ExecutionQueuePause | null;
  readonly onTranscriptInserted?: (() => void) | undefined;
}): BrowserVoiceControl {
  const gt = useGT();
  const resolveMessages = useMessages();
  const preparedOption = usePreparedConnection(input.environmentId);
  const prepared = Option.getOrNull(preparedOption);
  const transcriptionOptions = useClientSettings((settings): SpeechTranscriptionOptions => ({
    speechLanguage: settings.speechLanguage,
    speechTranslateToEnglish: settings.speechTranslateToEnglish,
    speechCustomWords: settings.speechCustomWords,
    speechRemoveFillerWords: settings.speechRemoveFillerWords,
    speechSilenceFiltering: settings.speechSilenceFiltering,
    speechCorrectionWord: settings.speechCorrectionWord,
  }));
  const speechStreaming = useClientSettings((settings) => settings.speechStreaming);
  const microphoneOrder = useClientSettings((settings) => settings.voiceMicrophones);
  const speechLanguage = useClientSettings((settings) => settings.speechLanguage);
  const promptSettings = useClientSettings((settings) => settings.speechPostProcessingPrompt);
  const correctionWord = useClientSettings((settings) => settings.speechCorrectionWord);
  const route = useSpeechRoute();
  const { snapshot: speechCatalog, controller: speechController } = useSpeechCatalog(
    route.engine.kind === "environment" ? input.environmentId : null,
  );
  const canManageSpeech = useEnvironmentScope(input.environmentId, AuthSettingsWriteScope);
  const environmentLabel = useEnvironment(input.environmentId)?.label;
  const [appleAvailable, setAppleAvailable] = useState<boolean | null>(null);

  const [voiceState, setVoiceState] = useState<VoiceInputState>(IDLE_VOICE_STATE);
  const [level, setLevel] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const controllerRef = useRef<VoiceInputController | null>(null);
  const cancelCaptureRef = useRef<(() => void) | null>(null);
  const consentRef = useRef(true);
  const activeOwnerRef = useRef<string | null>(null);
  const captureScope = useRef<string | null>(null);
  const [runStopObserver] = useState(createVoiceRunStopObserver);
  const scopeKey = voiceRunScopeKey(input.voiceScope);
  const draftOwnerKey = JSON.stringify([
    input.environmentId,
    input.conversationId,
    scopeKey,
    input.mainVersion,
  ]);

  const stopForRun = (stop: VoiceRunStop, local: boolean) => {
    if (local) runStopObserver.noteLocalStop(stop);
    if (captureScope.current === voiceRunScopeKey(stop.scope)) {
      captureScope.current = null;
      consentRef.current = false;
      controllerRef.current?.cancel();
    }
    stopMessageReadAloudForRun(stop);
  };
  const observeRunStop = useEffectEvent(
    (scope: typeof input.voiceScope, pause: typeof input.voicePause) => {
      const stop = runStopObserver.observe(scope, pause);
      if (stop !== null) stopForRun(stop, false);
    },
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- live Host interruption edges cancel media before paint
  useLayoutEffect(
    () => observeRunStop(input.voiceScope, input.voicePause),
    [input.voiceScope, input.voicePause],
  );

  const audioSupported = isBrowserAudioCaptureSupported();
  const appleReady = route.engine.kind === "apple" && appleAvailable === true;
  const canRecord =
    audioSupported && input.conversationId !== null && (appleReady || prepared !== null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- learns once whether this desktop can transcribe with Apple Speech
  useEffect(() => {
    let active = true;
    void appleSpeechAvailability().then((available) => {
      if (active) setAppleAvailable(available);
    });
    return () => {
      active = false;
    };
  }, []);

  const readTranscriptionOptions = useEffectEvent(() => transcriptionOptions);
  const readStreamingEnabled = useEffectEvent(() => speechStreaming);
  const readEngine = useEffectEvent(() => route.engine);
  const readCleanup = useEffectEvent(() => ({
    enabled: route.cleanupEnabled,
    customWords: transcriptionOptions.speechCustomWords,
    prompt: promptSettings,
    correction: correctionWord.trim(),
  }));
  const resolveMicrophoneId = useEffectEvent(async () => {
    try {
      const devices = await listBrowserMicrophones();
      return preferredMicrophoneId(microphoneOrder, devices);
    } catch {
      return "";
    }
  });
  const readActiveDraft = useEffectEvent(() => {
    const activeId = input.conversationId;
    if (activeId === null) return null;
    const text = input.store.getDraft(activeId)?.text ?? "";
    return {
      ownerKey: draftOwnerKey,
      text,
      selection: { start: text.length, end: text.length },
    };
  });
  const commitActiveDraft = useEffectEvent((nextText: string) => {
    const activeId = input.conversationId;
    if (activeId === null) return;
    input.store.setDraftText(activeId, nextText, undefined, input.mainVersion);
    input.onTranscriptInserted?.();
  });

  const ensureController = useEffectEvent(() => {
    if (controllerRef.current) return controllerRef.current;

    const engine = readEngine();
    if (
      engine.kind === "off" ||
      (engine.kind === "cloud" && engine.provider === "openrouter" && !engine.model)
    )
      return null;
    if (engine.kind !== "apple" && !prepared) return null;
    const capture = {
      hasAudioConsent: () => consentRef.current,
      getMicrophoneId: resolveMicrophoneId,
      onLevel: (nextLevel: number) => setLevel(nextLevel),
      onDurationLimit: () => {
        void controllerRef.current?.stop();
      },
      onError: (message: string, code?: VoiceInputState["errorCode"]) => {
        void controllerRef.current?.interruptRecording(message, null, code);
      },
    };
    const platform =
      engine.kind === "apple"
        ? createAppleSpeechVoiceInputPlatform({
            ...capture,
            getTranscriptionOptions: readTranscriptionOptions,
          })
        : prepared === null
          ? null
          : createBrowserVoiceInputPlatform({
              ...capture,
              prepared,
              getTranscriptionOptions: readTranscriptionOptions,
              getStreamingEnabled: readStreamingEnabled,
              ...(engine.kind === "cloud"
                ? {
                    cloudProvider: engine.provider,
                    ...(engine.provider === "openrouter" && engine.model
                      ? { cloudModel: engine.model }
                      : {}),
                  }
                : {}),
              onText: () => {},
            });
    if (!platform) return null;
    cancelCaptureRef.current = platform.cancelRecording;

    const controller = new VoiceInputController({
      recorder: platform.recorder,
      getTranscriber: () => platform.transcriber,
      requestPermission: async () => ({ granted: true, canAskAgain: true }),
      configureRecording: async () => {},
      releaseRecording: async () => {
        platform.cancelRecording();
      },
      deleteRecording: platform.deleteRecording,
      postProcess: (transcript, { signal, draft }) => {
        const cleanup = readCleanup();
        if (!cleanup.enabled || !prepared) return null;
        return createEnvironmentSpeechCommands(prepared).postProcess(
          {
            transcript,
            draft,
            options: {
              speechCustomWords: cleanup.customWords,
              speechPostProcessingPrompt: cleanup.prompt,
              ...(cleanup.correction ? { speechCorrectionWord: cleanup.correction } : {}),
            },
          },
          signal,
        );
      },
      readDraft: readActiveDraft,
      commitDraft: commitActiveDraft,
      onStateChange: (nextState) => {
        setVoiceState(nextState);
        if (nextState.phase === "idle") captureScope.current = null;
        if (nextState.phase !== "recording") {
          setLevel(0);
          setElapsedSeconds(0);
        }
      },
      resolve: resolveMessages,
    });
    controllerRef.current = controller;
    return controller;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- disposes the active capture session when the environment or speech engine changes
  useEffect(() => {
    if (prepared === null && route.engine.kind !== "apple") {
      consentRef.current = false;
      captureScope.current = null;
      controllerRef.current?.dispose();
      cancelCaptureRef.current?.();
      controllerRef.current = null;
      cancelCaptureRef.current = null;
    }
    return () => {
      consentRef.current = false;
      captureScope.current = null;
      controllerRef.current?.dispose();
      cancelCaptureRef.current?.();
      controllerRef.current = null;
      cancelCaptureRef.current = null;
    };
  }, [prepared, route.engine.kind, speechEngineKey(route.engine)]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- async dictation must not survive replacement of its target binding
  useLayoutEffect(() => {
    if (activeOwnerRef.current !== draftOwnerKey) {
      activeOwnerRef.current = draftOwnerKey;
      captureScope.current = null;
      controllerRef.current?.ownerChanged();
    }
  }, [draftOwnerKey]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- ticks elapsed seconds while recording audio
  useEffect(() => {
    if (voiceState.phase !== "recording") return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1_000));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [voiceState.phase]);

  if (route.engine.kind === "apple" && appleAvailable !== true) {
    return {
      stopForRun,
      control: {
        status: "unavailable",
        unavailableTooltip:
          appleAvailable === false
            ? gt("Apple Speech is not available on this Mac.")
            : gt("Checking Apple Speech…"),
        onStart: () => {},
        onStop: () => {},
        onCancel: () => {},
      },
    };
  }

  const off = route.engine.kind === "off";
  const missingModel =
    route.engine.kind === "cloud" && route.engine.provider === "openrouter" && !route.engine.model;
  if (off || missingModel || !canRecord) {
    return {
      stopForRun,
      control: {
        status: "unavailable",
        unavailableTooltip: off
          ? gt("Transcription is off")
          : missingModel
            ? gt("Choose an OpenRouter model")
            : audioSupported
              ? gt("Connect an environment to use voice input")
              : gt("Voice input is unavailable in this browser"),
        onStart: () => {},
        onStop: () => {},
        onCancel: () => {},
      },
    };
  }

  const handleStart = () => {
    consentRef.current = true;
    const controller = ensureController();
    if (
      !controller ||
      (controller.currentState.phase !== "idle" && controller.currentState.phase !== "error")
    )
      return;
    captureScope.current = scopeKey;
    stopActiveMessageReadAloud();
    void controller.start();
  };

  const handleStop = () => {
    if (controllerRef.current?.currentState.phase === "preparing") return handleCancel();
    return controllerRef.current?.stop();
  };

  const handleCancel = () => {
    consentRef.current = false;
    controllerRef.current?.cancel();
  };

  const localStatus = speechCatalog.status;
  if (
    route.engine.kind === "environment" &&
    localStatus?.supported === false &&
    voiceState.phase === "idle"
  ) {
    return {
      stopForRun,
      control: {
        status: "unavailable",
        unavailableTooltip: localStatus.reason,
        onStart: () => {},
        onStop: handleStop,
        onCancel: handleCancel,
      },
    };
  }

  if (
    route.engine.kind === "environment" &&
    voiceState.phase === "idle" &&
    environmentNeedsSpeechSetup(localStatus?.supported === true ? localStatus : null)
  ) {
    const model = suggestedSpeechModel(
      speechCatalog.models,
      speechLanguage === "auto" ? null : speechLanguage,
    );
    const setupError =
      speechCatalog.error === null
        ? null
        : speechCatalog.error.kind === "offline"
          ? gt("Connect an environment to use voice input")
          : speechCatalog.error.text === SPEECH_ACTION_FAILED
            ? gt("Could not load speech models.")
            : speechCatalog.error.text;
    return {
      stopForRun,
      control: {
        status: "setup_required",
        setup: {
          step: 0,
          status: localStatus,
          model,
          language: speechLanguage === "auto" ? null : speechLanguage,
          downloading: speechCatalog.download !== null,
          error: setupError,
          ...(environmentLabel === undefined ? {} : { environmentLabel }),
          canManage: canManageSpeech,
          microphoneOrder,
          onMicrophoneOrderChange: (update) => {
            void updateClientSettings({
              voiceMicrophones: [...update(getClientSettings().voiceMicrophones)],
            });
          },
          listMicrophones: listBrowserMicrophones,
          onRetryCatalog: speechCatalog.error ? () => void speechController?.reload() : null,
          onDownload: () => {
            if (model) void speechController?.download(model.id);
          },
          onCancelDownload: () => {
            const modelId = speechCatalog.download?.modelId ?? model?.id;
            if (modelId) void speechController?.cancel(modelId);
          },
          onStartRecording: handleStart,
        },
        onStart: handleStart,
        onStop: handleStop,
        onCancel: handleCancel,
      },
    };
  }

  return {
    stopForRun,
    control: {
      status: mapVoiceInputPhaseToDictationStatus(voiceState.phase),
      level,
      elapsedSeconds,
      recordingLimitSeconds: VOICE_RECORDING_LIMIT_SECONDS,
      error:
        voiceState.phase === "error"
          ? {
              message: voiceState.error,
              action: voiceState.errorAction,
              code: voiceState.errorCode,
            }
          : null,
      onStart: handleStart,
      onStop: handleStop,
      onCancel: handleCancel,
      onRetry: handleStart,
      onDismissError: handleCancel,
    },
  };
}
