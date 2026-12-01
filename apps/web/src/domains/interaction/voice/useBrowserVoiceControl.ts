import {
  VOICE_RECORDING_LIMIT_SECONDS,
  VoiceInputController,
  type VoiceInputState,
} from "@exodus/client-runtime/content";
import type { SpeechTranscriptionOptions } from "@exodus/contracts/content";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { listBrowserMicrophones } from "~/domains/interaction/voice/capture/browserMicrophones";
import { createBrowserVoiceInputPlatform } from "~/domains/interaction/voice/capture/browserVoiceInput";
import { preferredMicrophoneId } from "~/domains/interaction/voice/microphoneOrder";
import { usePreparedConnection } from "~/state/session";
import { useClientSettings } from "~/state/settings/clientSettings";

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

export function useBrowserVoiceControl(input: {
  readonly environmentId: EnvironmentId | null;
  readonly conversationId: ConversationId | null;
  readonly store: InteractionTargetStore;
  readonly onTranscriptInserted?: (() => void) | undefined;
}): Omit<VoiceDictationControlProps, "onInsertTranscript"> {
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

  const [voiceState, setVoiceState] = useState<VoiceInputState>(IDLE_VOICE_STATE);
  const [level, setLevel] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const controllerRef = useRef<VoiceInputController | null>(null);
  const cancelCaptureRef = useRef<(() => void) | null>(null);
  const consentRef = useRef(true);
  const activeOwnerRef = useRef<ConversationId | null>(null);

  const audioSupported = isBrowserAudioCaptureSupported();
  const canRecord = audioSupported && prepared !== null && input.conversationId !== null;

  const readTranscriptionOptions = useEffectEvent(() => transcriptionOptions);
  const readStreamingEnabled = useEffectEvent(() => speechStreaming);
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
      ownerKey: activeId,
      text,
      selection: { start: text.length, end: text.length },
    };
  });
  const commitActiveDraft = useEffectEvent((nextText: string) => {
    const activeId = input.conversationId;
    if (activeId === null) return;
    input.store.setDraftText(activeId, nextText);
    input.onTranscriptInserted?.();
  });

  const ensureController = useEffectEvent(() => {
    if (controllerRef.current) return controllerRef.current;
    if (!prepared) return null;

    const platform = createBrowserVoiceInputPlatform({
      prepared,
      hasAudioConsent: () => consentRef.current,
      getTranscriptionOptions: readTranscriptionOptions,
      getStreamingEnabled: readStreamingEnabled,
      getMicrophoneId: resolveMicrophoneId,
      onLevel: (nextLevel) => setLevel(nextLevel),
      onDurationLimit: () => {
        void controllerRef.current?.stop();
      },
      onText: () => {},
      onError: (message, code) => {
        void controllerRef.current?.interruptRecording(message, null, code);
      },
    });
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
      readDraft: readActiveDraft,
      commitDraft: commitActiveDraft,
      onStateChange: (nextState) => {
        setVoiceState(nextState);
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

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- disposes the active browser audio capture session when switching environment or unmounting
  useEffect(() => {
    if (prepared === null) {
      consentRef.current = false;
      controllerRef.current?.dispose();
      cancelCaptureRef.current?.();
      controllerRef.current = null;
      cancelCaptureRef.current = null;
      return;
    }
    return () => {
      consentRef.current = false;
      controllerRef.current?.dispose();
      cancelCaptureRef.current?.();
      controllerRef.current = null;
      cancelCaptureRef.current = null;
    };
  }, [prepared]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancels active dictation when the target conversation changes
  useEffect(() => {
    if (activeOwnerRef.current !== input.conversationId) {
      activeOwnerRef.current = input.conversationId;
      controllerRef.current?.ownerChanged();
    }
  }, [input.conversationId]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- ticks elapsed seconds while recording audio
  useEffect(() => {
    if (voiceState.phase !== "recording") return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1_000));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [voiceState.phase]);

  if (!canRecord) {
    return {
      status: "unavailable",
      unavailableTooltip: audioSupported
        ? gt("Connect an environment to use voice input")
        : gt("Voice input is unavailable in this browser"),
      onStart: () => {},
      onStop: () => {},
      onCancel: () => {},
    };
  }

  const handleStart = () => {
    consentRef.current = true;
    const controller = ensureController();
    if (!controller) return;
    void controller.start();
  };

  const handleStop = () => controllerRef.current?.stop();

  const handleCancel = () => {
    consentRef.current = false;
    controllerRef.current?.cancel();
  };

  return {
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
  };
}
