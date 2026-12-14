import {
  CLOUD_SPEECH_LABELS,
  CloudSpeechProvider,
  type CloudSpeechProvider as CloudSpeechProviderId,
} from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import type {
  DevicesSettingsData,
  SpeechSettingsPatch,
  VoiceShortcutModePreference,
} from "~/domains/settings/settingsTypes";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { X } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { Switch } from "~/ui/primitives/switch";
import { Textarea } from "~/ui/primitives/textarea";

import { appleSpeechAvailability } from "./capture/appleSpeech";
import { EnvironmentSpeechSettings } from "./environmentSpeechSettings";
import {
  setSpeechCleanupEnabled,
  setSpeechEngine,
  useSpeechRoute,
  type SpeechEngine,
} from "./speechRoute";

const SPEECH_LANGUAGE_OPTIONS = [
  { value: "auto", label: msg("Auto-detect") },
  { value: "en", label: msg("English") },
  { value: "zh", label: msg("中文") },
  { value: "ja", label: msg("日本語") },
  { value: "ko", label: msg("한국어") },
  { value: "es", label: msg("Español") },
  { value: "fr", label: msg("Français") },
  { value: "de", label: msg("Deutsch") },
] as const;

function engineValue(engine: SpeechEngine): string {
  return engine.kind === "cloud" ? engine.provider : engine.kind;
}

export interface VoiceSettingsSectionProps {
  readonly title?: ReactNode;
  readonly devices: DevicesSettingsData;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly environmentLabel?: string | undefined;
  readonly onToggleSpeech?: ((enabled: boolean) => void) | undefined;
  readonly onChangeSpeechSettings?: ((patch: SpeechSettingsPatch) => void) | undefined;
}

export function VoiceSettingsSection({
  title,
  devices,
  environmentId = null,
  environmentLabel,
  onToggleSpeech,
  onChangeSpeechSettings,
}: VoiceSettingsSectionProps) {
  const gt = useGT();
  const translate = useMessages();
  const speechSwitchId = useId();
  const fillerSwitchId = useId();
  const translateSwitchId = useId();
  const cleanupSwitchId = useId();
  const route = useSpeechRoute();
  const translateToEnglish = useClientSettings((settings) => settings.speechTranslateToEnglish);
  const promptSettings = useClientSettings((settings) => settings.speechPostProcessingPrompt);
  const storedCorrection = useClientSettings((settings) => settings.speechCorrectionWord);
  const [appleAvailable, setAppleAvailable] = useState<boolean | null>(null);
  const [engineChoice, setEngineChoice] = useState<string | null>(null);
  const [audioInputs, setAudioInputs] = useState<
    ReadonlyArray<{ readonly deviceId: string; readonly label: string }>
  >([]);
  const [newCustomWord, setNewCustomWord] = useState("");
  const [promptDraft, setPromptDraft] = useState(promptSettings.customInstructions);
  const [correctionDraft, setCorrectionDraft] = useState(storedCorrection);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- asks the desktop bridge once whether Apple Speech can transcribe
  useEffect(() => {
    let active = true;
    void appleSpeechAvailability().then((available) => {
      if (active) setAppleAvailable(available);
    });
    return () => {
      active = false;
    };
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- lists browser microphones once for the dictation device picker
  useEffect(() => {
    if (typeof navigator.mediaDevices?.enumerateDevices !== "function") return;
    let cancelled = false;
    void navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        if (cancelled) return;
        setAudioInputs(
          list
            .filter((entry) => entry.kind === "audioinput" && entry.deviceId)
            .map((entry, index) => ({
              deviceId: entry.deviceId,
              label: entry.label?.trim() || gt("Microphone {index}", { index: String(index + 1) }),
            })),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [gt]);

  const showExtendedSpeech =
    onChangeSpeechSettings !== undefined ||
    devices.voiceShortcutMode !== undefined ||
    devices.speechModelId !== undefined ||
    devices.speechRemoveFillerWords !== undefined ||
    devices.speechCustomWords !== undefined;
  const shortcutModeItems: ReadonlyArray<SegmentedControlItem<VoiceShortcutModePreference>> = [
    { id: "auto", label: <T>Auto</T>, disabled: !onChangeSpeechSettings },
    { id: "hold", label: <T>Hold</T>, disabled: !onChangeSpeechSettings },
    { id: "toggle", label: <T>Toggle</T>, disabled: !onChangeSpeechSettings },
  ];
  const currentSpeechLang = devices.speechLanguage ?? "auto";
  const speechLangOption = SPEECH_LANGUAGE_OPTIONS.find(
    (option) => option.value === currentSpeechLang,
  );
  const currentMic = devices.voiceMicrophone ?? "";
  const customWords = devices.speechCustomWords ?? [];
  const selectedEngine = engineChoice ?? engineValue(route.engine);

  const chooseEngine = (value: string | null) => {
    if (value === "environment" || value === "apple") {
      setEngineChoice(null);
      setSpeechEngine({ kind: value });
      return;
    }
    if (value === "openai" || value === "xai") {
      setEngineChoice(null);
      setSpeechEngine({ kind: "cloud", provider: value });
      return;
    }
    if (value === "openrouter") {
      setEngineChoice("openrouter");
      if (route.engine.kind === "cloud" && route.engine.provider === "openrouter") {
        setSpeechEngine(route.engine);
      }
    }
  };

  const handleAddCustomWord = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = newCustomWord.trim();
    if (!trimmed || !onChangeSpeechSettings) return;
    if (customWords.some((word) => word.toLowerCase() === trimmed.toLowerCase())) {
      setNewCustomWord("");
      return;
    }
    onChangeSpeechSettings({ speechCustomWords: [...customWords, trimmed] });
    setNewCustomWord("");
  };

  const commitPrompt = () => {
    if (promptDraft.length > 10_000) return;
    onChangeSpeechSettings?.({
      speechPostProcessingPrompt: {
        mode: promptSettings.mode,
        customInstructions: promptDraft,
      },
    });
  };

  return (
    <FormSection title={title ?? <T>Voice & dictation</T>}>
      <InsetGroup>
        <FormRow
          label={<T>Dictation</T>}
          description={<T>Transcribe voice input directly into the message composer.</T>}
          htmlFor={speechSwitchId}
          control={
            <>
              {!showExtendedSpeech && devices.speechLanguage ? (
                <span data-slot="settings-mono-value">{devices.speechLanguage}</span>
              ) : null}
              <Switch
                id={speechSwitchId}
                disabled={!onToggleSpeech && !onChangeSpeechSettings}
                checked={devices.speechEnabled}
                onCheckedChange={(checked) => {
                  onToggleSpeech?.(checked);
                  if (!onToggleSpeech) onChangeSpeechSettings?.({ speechEnabled: checked });
                }}
              />
            </>
          }
        />
        {showExtendedSpeech ? (
          <>
            <FormRow
              label={<T>Speech engine</T>}
              description={
                appleAvailable === false && route.engine.kind === "apple" ? (
                  <T>Apple Speech is not available on this Mac.</T>
                ) : (
                  <T>
                    Local models stay on this environment. Cloud engines send finished recordings
                    onward.
                  </T>
                )
              }
              control={
                <Select value={selectedEngine} onValueChange={chooseEngine}>
                  <SelectTrigger
                    size="sm"
                    data-slot="settings-select-trigger"
                    aria-label={gt("Speech engine")}
                  >
                    <SelectValue>
                      {selectedEngine === "apple"
                        ? gt("Apple Speech")
                        : selectedEngine === "environment"
                          ? gt("Local model")
                          : CLOUD_SPEECH_LABELS[selectedEngine as CloudSpeechProviderId]}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="environment">
                      <T>Local model</T>
                    </SelectItem>
                    {appleAvailable ? (
                      <SelectItem value="apple">
                        <T>Apple Speech</T>
                      </SelectItem>
                    ) : null}
                    {CloudSpeechProvider.literals.map((provider) => (
                      <SelectItem key={provider} value={provider}>
                        {CLOUD_SPEECH_LABELS[provider]}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />
            <FormRow
              label={<T>Microphone</T>}
              control={
                <Select
                  value={currentMic || "__default__"}
                  disabled={!onChangeSpeechSettings}
                  onValueChange={(value) => {
                    if (typeof value !== "string") return;
                    onChangeSpeechSettings?.({
                      voiceMicrophone: value === "__default__" ? "" : value,
                    });
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    data-slot="settings-select-trigger"
                    aria-label={gt("Microphone")}
                  >
                    <SelectValue>
                      {currentMic
                        ? (audioInputs.find((mic) => mic.deviceId === currentMic)?.label ??
                          currentMic)
                        : gt("System default")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="__default__">
                      <T>System default</T>
                    </SelectItem>
                    {audioInputs.map((mic) => (
                      <SelectItem key={mic.deviceId} value={mic.deviceId}>
                        {mic.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />
            <FormRow
              label={<T>Speech language</T>}
              control={
                <Select
                  value={currentSpeechLang}
                  disabled={!onChangeSpeechSettings}
                  onValueChange={(value) => {
                    if (typeof value === "string")
                      onChangeSpeechSettings?.({ speechLanguage: value });
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    data-slot="settings-select-trigger"
                    aria-label={gt("Speech language")}
                  >
                    <SelectValue>
                      {speechLangOption ? translate(speechLangOption.label) : currentSpeechLang}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {SPEECH_LANGUAGE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {translate(option.label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />
            <FormRow
              label={<T>Translate to English</T>}
              description={<T>Ask the speech model to translate the recording into English.</T>}
              htmlFor={translateSwitchId}
              control={
                <Switch
                  id={translateSwitchId}
                  disabled={!onChangeSpeechSettings}
                  checked={translateToEnglish}
                  onCheckedChange={(speechTranslateToEnglish) =>
                    onChangeSpeechSettings?.({ speechTranslateToEnglish })
                  }
                />
              }
            />
            {environmentId ? null : devices.speechModelId !== undefined ? (
              <FormRow
                label={<T>Dictation engine</T>}
                description={<span data-slot="settings-mono-value">{devices.speechModelId}</span>}
                control={
                  <SegmentedControl
                    ariaLabel={gt("Dictation acceleration")}
                    items={[
                      { id: "auto", label: <T>Auto</T>, disabled: !onChangeSpeechSettings },
                      { id: "cpu", label: <T>CPU</T>, disabled: !onChangeSpeechSettings },
                    ]}
                    value={devices.speechAcceleration === "cpu" ? "cpu" : "auto"}
                    onValueChange={(speechAcceleration) =>
                      onChangeSpeechSettings?.({ speechAcceleration })
                    }
                  />
                }
              />
            ) : null}
            <FormRow
              label={<T>Voice shortcut mode</T>}
              control={
                <SegmentedControl
                  ariaLabel={gt("Voice shortcut mode")}
                  items={shortcutModeItems}
                  value={devices.voiceShortcutMode ?? "auto"}
                  onValueChange={(voiceShortcutMode) =>
                    onChangeSpeechSettings?.({ voiceShortcutMode })
                  }
                />
              }
            />
            <FormRow
              label={<T>Remove filler words</T>}
              description={<T>Trim hesitation sounds from transcribed dictation.</T>}
              htmlFor={fillerSwitchId}
              control={
                <Switch
                  id={fillerSwitchId}
                  disabled={!onChangeSpeechSettings}
                  checked={devices.speechRemoveFillerWords ?? true}
                  onCheckedChange={(speechRemoveFillerWords) =>
                    onChangeSpeechSettings?.({ speechRemoveFillerWords })
                  }
                />
              }
            />
            <FormRow
              label={<T>Clean up with a model</T>}
              description={
                <T>Send the transcript through the environment model before inserting it.</T>
              }
              htmlFor={cleanupSwitchId}
              control={
                <Switch
                  id={cleanupSwitchId}
                  checked={route.cleanupEnabled}
                  onCheckedChange={setSpeechCleanupEnabled}
                />
              }
            />
            {route.cleanupEnabled ? (
              <>
                <FormRow
                  label={<T>Cleanup instructions</T>}
                  control={
                    <SegmentedControl
                      ariaLabel={gt("Cleanup instructions")}
                      items={[
                        { id: "default", label: <T>Default</T> },
                        { id: "custom", label: <T>Custom</T> },
                      ]}
                      value={promptSettings.mode}
                      onValueChange={(mode) => {
                        if (mode !== "default" && mode !== "custom") return;
                        onChangeSpeechSettings?.({
                          speechPostProcessingPrompt: {
                            mode,
                            customInstructions: promptSettings.customInstructions,
                          },
                        });
                      }}
                    />
                  }
                />
                {promptSettings.mode === "custom" ? (
                  <FormRow
                    label={<T>Custom prompt</T>}
                    layout="stacked"
                    control={
                      <Textarea
                        rows={4}
                        value={promptDraft}
                        aria-label={gt("Custom prompt")}
                        onChange={(event) => setPromptDraft(event.currentTarget.value)}
                        onBlur={commitPrompt}
                      />
                    }
                  />
                ) : null}
                <FormRow
                  label={<T>Spoken correction</T>}
                  description={<T>A word you say to mark a correction, such as sorry.</T>}
                  control={
                    <Input
                      size="compact"
                      value={correctionDraft}
                      maxLength={50}
                      aria-label={gt("Spoken correction")}
                      placeholder={gt("sorry")}
                      onValueChange={setCorrectionDraft}
                      onBlur={() =>
                        onChangeSpeechSettings?.({ speechCorrectionWord: correctionDraft.trim() })
                      }
                    />
                  }
                />
              </>
            ) : null}
            <FormRow
              label={<T>Custom vocabulary</T>}
              description={<T>Names and technical terms recognized accurately during dictation.</T>}
              layout="stacked"
              control={
                <div data-slot="speech-custom-words">
                  {customWords.length > 0 ? (
                    <div data-slot="speech-word-chips">
                      {customWords.map((word) => (
                        <span key={word} data-slot="speech-word-chip">
                          <span>{word}</span>
                          {onChangeSpeechSettings ? (
                            <button
                              type="button"
                              data-slot="speech-word-remove"
                              aria-label={gt("Remove {word}", { word })}
                              onClick={() =>
                                onChangeSpeechSettings({
                                  speechCustomWords: customWords.filter((item) => item !== word),
                                })
                              }
                            >
                              <X size={11} weight="regular" aria-hidden="true" />
                            </button>
                          ) : null}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {onChangeSpeechSettings ? (
                    <form data-slot="settings-inline-form" onSubmit={handleAddCustomWord}>
                      <Input
                        size="compact"
                        value={newCustomWord}
                        aria-label={gt("Add custom word")}
                        placeholder={gt("Add term (e.g. Exodus, Effect)")}
                        onValueChange={setNewCustomWord}
                      />
                      <Button
                        type="submit"
                        size="xs"
                        variant="secondary"
                        disabled={!newCustomWord.trim()}
                      >
                        <T>Add</T>
                      </Button>
                    </form>
                  ) : null}
                </div>
              }
            />
          </>
        ) : null}
      </InsetGroup>
      {environmentId ? (
        <EnvironmentSpeechSettings
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          showOpenRouterModels={selectedEngine === "openrouter"}
          openRouterModel={
            route.engine.kind === "cloud" && route.engine.provider === "openrouter"
              ? route.engine.model
              : ""
          }
          onOpenRouterModel={(model) => {
            setEngineChoice(null);
            setSpeechEngine({ kind: "cloud", provider: "openrouter", model });
          }}
        />
      ) : null}
    </FormSection>
  );
}
