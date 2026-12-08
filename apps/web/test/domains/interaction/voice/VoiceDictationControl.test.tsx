import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  commitDictationTranscript,
  VoiceDictationControl,
  type VoiceDictationControlProps,
  type VoiceDictationSetupState,
} from "~/domains/interaction/voice/VoiceDictationControl";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

// Render the portal's contents for server-side assertions.
vi.mock("~/ui/overlays/dialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/ui/overlays/dialog")>()),
  DialogPopup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const baseProps: Omit<VoiceDictationControlProps, "status"> = {
  onStart: () => {},
  onStop: () => {},
  onCancel: () => {},
  onInsertTranscript: () => {},
};

const sampleSetup: VoiceDictationSetupState = {
  open: false,
  step: 0,
  status: {
    supported: true,
    state: "missing-model",
    modelId: "whisper-base",
    model: "Whisper Base",
    size: 142 * 1024 * 1024,
    supportsStreaming: true,
    supportsTranslation: false,
    acceleration: "auto",
    benchmarkTier: "accelerated",
    modelUnloadTimeout: "min_10",
    gpuDevices: [],
  },
  model: {
    id: "whisper-base",
    name: "Whisper Base",
    description: "Multilingual speech recognition model",
    size: 142 * 1024 * 1024,
    languages: ["en", "zh"],
    accuracy: 0.9,
    speed: 0.8,
    recommended: true,
    supportsStreaming: true,
    supportsLanguageDetection: true,
    supportsTranslation: false,
    active: false,
    state: "downloadable",
  },
  language: "zh",
  downloading: false,
  error: null,
  environmentLabel: "Local workspace",
  onRetryCatalog: null,
  onDownload: () => {},
  onCancelDownload: () => {},
  onStartRecording: () => {},
};

describe("VoiceDictationControl", () => {
  it("renders nothing when unavailable by default and renders a quiet setup trigger when allowed", () => {
    expect(render(<VoiceDictationControl {...baseProps} status="unavailable" />)).toBe("");

    const withSetupTrigger = render(
      <VoiceDictationControl
        {...baseProps}
        status="unavailable"
        allowSetupWhenUnavailable
        setup={sampleSetup}
      />,
    );
    expect(withSetupTrigger).toContain('data-slot="voice-dictation-setup-trigger"');
    expect(withSetupTrigger).toContain('data-state="unavailable"');
    expect(withSetupTrigger).toContain('aria-label="Set up voice input"');
    expect(withSetupTrigger).not.toContain(" title=");
  });

  it("renders a quiet microphone trigger in the idle state", () => {
    const html = render(<VoiceDictationControl {...baseProps} status="idle" />);
    expect(html).toContain('data-slot="voice-dictation-trigger"');
    expect(html).toContain('data-state="idle"');
    expect(html).toContain('aria-label="Start dictation"');
    expect(html).toContain("<svg");
    expect(html).not.toContain('data-slot="voice-input-pill"');
    expect(html).not.toContain(" title=");
  });

  it("renders VoiceInputPill with elapsed time, waveform, and stop/cancel actions when recording", () => {
    const html = render(
      <VoiceDictationControl
        {...baseProps}
        status="recording"
        level={0.65}
        elapsedSeconds={12}
        recordingLimitSeconds={300}
      />,
    );
    expect(html).toContain('data-slot="voice-input-pill"');
    expect(html).toContain('data-slot="voice-dictation-status"');
    expect(html).toContain('data-state="recording"');
    expect(html).toContain('aria-label="Recording"');
    expect(html).toContain("0:12 / 5:00");
    expect(html).toContain('data-slot="voice-dictation-cancel"');
    expect(html).toContain('aria-label="Cancel dictation"');
    expect(html).toContain('data-slot="voice-dictation-finish"');
    expect(html).toContain('aria-label="Finish dictation"');
  });

  it("renders transcribing status with a spinner and no finish button", () => {
    const html = render(
      <VoiceDictationControl {...baseProps} status="transcribing" size="compact" />,
    );
    expect(html).toContain('data-slot="voice-input-pill"');
    expect(html).toContain('data-state="transcribing"');
    expect(html).toContain('data-slot="spinner"');
    expect(html).toContain("Transcribing…");
    expect(html).toContain('data-slot="voice-dictation-cancel"');
    expect(html).not.toContain('data-slot="voice-dictation-finish"');
  });

  it("renders the setup trigger and VoiceInputSetup dialog in setup_required state", () => {
    const html = render(
      <VoiceDictationControl
        {...baseProps}
        status="setup_required"
        setup={{ ...sampleSetup, open: true }}
      />,
    );
    expect(html).toContain('data-slot="voice-dictation-setup-trigger"');
    expect(html).toContain('data-state="setup_required"');
    expect(html).toContain('aria-label="Set up voice input"');
    expect(html).toContain("Set up voice input");
    expect(html).toContain("Whisper Base");
    expect(html).toContain("Download model");
    expect(html).toContain("Download a speech model once");
  });

  it("shows the not-ready guidance while models are loading and when the catalog fails", () => {
    const loading = render(
      <VoiceDictationControl
        {...baseProps}
        status="setup_required"
        setup={{ ...sampleSetup, open: true, model: null, status: null }}
      />,
    );
    expect(loading).toContain("Set up voice input");
    expect(loading).toContain("Loading transcription models…");

    const failed = render(
      <VoiceDictationControl
        {...baseProps}
        status="setup_required"
        setup={{
          ...sampleSetup,
          open: true,
          model: null,
          status: null,
          error: "Catalog unavailable",
          onRetryCatalog: () => {},
        }}
      />,
    );
    expect(failed).toContain("Catalog unavailable");
    expect(failed).toContain("Retry loading models");
  });

  it("renders VoiceInputErrorPill with retry, settings, and dismiss actions in error state", () => {
    const retryHtml = render(
      <VoiceDictationControl
        {...baseProps}
        status="error"
        error={{
          message: "No speech detected",
          action: "retry",
          code: "no-speech",
        }}
      />,
    );
    expect(retryHtml).toContain('data-slot="voice-input-pill"');
    expect(retryHtml).toContain("No speech heard");
    expect(retryHtml).toContain('aria-label="Dismiss voice input error"');
    expect(retryHtml).toContain('aria-label="Record again"');

    const settingsHtml = render(
      <VoiceDictationControl
        {...baseProps}
        status="error"
        error={{
          message: "Microphone permission is blocked",
          action: "settings",
          code: "microphone-blocked",
        }}
        onOpenSettings={() => {}}
      />,
    );
    expect(settingsHtml).toContain("Mic blocked");
    expect(settingsHtml).toContain('aria-label="Open voice settings"');
  });

  it("inserts non-empty transcribed text strictly into the active composer handler", () => {
    const onInsertTranscript = vi.fn();
    expect(commitDictationTranscript("  Hello @Ada  ", onInsertTranscript)).toBe(true);
    expect(onInsertTranscript).toHaveBeenCalledExactlyOnceWith("Hello @Ada");

    onInsertTranscript.mockClear();
    expect(commitDictationTranscript("   ", onInsertTranscript)).toBe(false);
    expect(commitDictationTranscript(undefined, onInsertTranscript)).toBe(false);
    expect(onInsertTranscript).not.toHaveBeenCalled();
  });
});
