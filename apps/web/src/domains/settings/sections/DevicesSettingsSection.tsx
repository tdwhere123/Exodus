import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Plus, X } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Kbd, KbdGroup } from "~/ui/primitives/kbd";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { Switch } from "~/ui/primitives/switch";
import type {
  BackgroundActivityProfilePreference,
  DevicesSettingsData,
  HostConnectionStatus,
  SpeechSettingsPatch,
  VoiceShortcutModePreference,
} from "../settingsTypes";
import "../settings.css";

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const source = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  return /Mac|iPhone|iPad|iPod/iu.test(source);
}

function renderHostStatus(status: HostConnectionStatus) {
  switch (status) {
    case "online":
      return (
        <span data-slot="settings-status-indicator" data-tone="healthy">
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          <T>Online</T>
        </span>
      );
    case "starting":
      return (
        <span data-slot="settings-status-indicator" data-tone="warning">
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          <T>Starting</T>
        </span>
      );
    case "offline":
      return (
        <span data-slot="settings-status-indicator" data-tone="error">
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          <T>Offline</T>
        </span>
      );
  }
}

export interface DevicesSettingsSectionProps {
  readonly devices: DevicesSettingsData;
  readonly deviceHostsSlot?: ReactNode;
  readonly onPairNewClient?: (() => void) | undefined;
  readonly onRevokeDevice?: ((deviceId: string) => void) | undefined;
  readonly onToggleConnectDeviceApproval?: ((enabled: boolean) => void) | undefined;
  readonly onChangeBackgroundActivityProfile?:
    | ((profile: BackgroundActivityProfilePreference) => void)
    | undefined;
  readonly onToggleSpeech?: (enabled: boolean) => void;
  readonly onChangeSpeechSettings?: ((patch: SpeechSettingsPatch) => void) | undefined;
}

function PairedClients({
  devices,
  onPairNewClient,
  onRevokeDevice,
}: Pick<DevicesSettingsSectionProps, "devices" | "onPairNewClient" | "onRevokeDevice">) {
  return (
    <FormSection
      title={<T>Paired clients</T>}
      action={
        onPairNewClient ? (
          <Button
            size="xs"
            variant="secondary"
            disabled={devices.canPairClient === false}
            onClick={onPairNewClient}
          >
            <Plus size={13} weight="regular" aria-hidden="true" />
            <T>Pair new client</T>
          </Button>
        ) : undefined
      }
    >
      <InsetGroup>
        {devices.pairedDevices.length === 0 ? (
          <FormRow
            label={<T>No paired clients</T>}
            description={<T>Connect another browser or mobile device to see it here.</T>}
          />
        ) : (
          devices.pairedDevices.map((device) => {
            const details = [device.platform, device.lastSeen].filter(Boolean).join(" · ");
            return (
              <FormRow
                key={device.id}
                label={device.name}
                description={details || undefined}
                control={
                  device.current ? (
                    <Badge size="sm" variant="secondary">
                      <T>This device</T>
                    </Badge>
                  ) : onRevokeDevice ? (
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      onClick={() => onRevokeDevice(device.id)}
                    >
                      <T>Remove</T>
                    </Button>
                  ) : undefined
                }
              />
            );
          })
        )}
      </InsetGroup>
    </FormSection>
  );
}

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

function KeyboardShortcutsReference() {
  const gt = useGT();
  const isApple = isApplePlatform();
  const mod = isApple ? "⌘" : "Ctrl";
  const shift = isApple ? "⇧" : "Shift";

  const shortcuts: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly keys: ReadonlyArray<string>;
  }> = [
    { id: "command-palette", label: gt("Command palette"), keys: [mod, "K"] },
    { id: "open-settings", label: gt("Open settings"), keys: [mod, ","] },
    { id: "toggle-sidebar", label: gt("Toggle navigation rail"), keys: [mod, "B"] },
    { id: "search-conversation", label: gt("Search in conversation"), keys: [mod, "F"] },
    { id: "new-line", label: gt("Insert new line in composer"), keys: [shift, "Enter"] },
    { id: "close-overlay", label: gt("Close dialog or overlay"), keys: ["Esc"] },
  ];

  return (
    <FormSection
      title={<T>Keyboard shortcuts</T>}
      description={<T>Workspace navigation and composer shortcuts for this platform.</T>}
    >
      <InsetGroup>
        {shortcuts.map((shortcut) => (
          <FormRow
            key={shortcut.id}
            label={shortcut.label}
            control={
              <KbdGroup>
                {shortcut.keys.map((key) => (
                  <Kbd key={key} variant="outline">
                    {key}
                  </Kbd>
                ))}
              </KbdGroup>
            }
          />
        ))}
      </InsetGroup>
    </FormSection>
  );
}

export function DevicesSettingsSection({
  deviceHostsSlot,
  devices,
  onPairNewClient,
  onRevokeDevice,
  onToggleConnectDeviceApproval,
  onChangeBackgroundActivityProfile,
  onToggleSpeech,
  onChangeSpeechSettings,
}: DevicesSettingsSectionProps) {
  const gt = useGT();
  const translate = useMessages();
  const speechSwitchId = useId();
  const approvalSwitchId = useId();
  const fillerSwitchId = useId();

  const [audioInputs, setAudioInputs] = useState<
    ReadonlyArray<{ readonly deviceId: string; readonly label: string }>
  >([]);
  const [newCustomWord, setNewCustomWord] = useState("");

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- queries available browser audio input devices once on mount when mediaDevices is available
  useEffect(() => {
    if (
      typeof navigator === "undefined" ||
      typeof navigator.mediaDevices?.enumerateDevices !== "function"
    ) {
      return;
    }
    let cancelled = false;
    void navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        if (cancelled) return;
        const mics = list
          .filter((entry) => entry.kind === "audioinput" && entry.deviceId)
          .map((entry, idx) => ({
            deviceId: entry.deviceId,
            label: entry.label?.trim() || gt("Microphone {index}", { index: String(idx + 1) }),
          }));
        setAudioInputs(mics);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [gt]);

  const showHostPolicies =
    devices.requireConnectDeviceApproval !== undefined ||
    devices.backgroundActivityProfile !== undefined ||
    onToggleConnectDeviceApproval !== undefined ||
    onChangeBackgroundActivityProfile !== undefined;

  const showExtendedSpeech =
    onChangeSpeechSettings !== undefined ||
    devices.voiceShortcutMode !== undefined ||
    devices.speechModelId !== undefined ||
    devices.speechRemoveFillerWords !== undefined ||
    devices.speechCustomWords !== undefined;

  const activityProfileItems: ReadonlyArray<
    SegmentedControlItem<BackgroundActivityProfilePreference>
  > = [
    { id: "balanced", label: <T>Balanced</T>, disabled: !onChangeBackgroundActivityProfile },
    { id: "performance", label: <T>Performance</T>, disabled: !onChangeBackgroundActivityProfile },
    {
      id: "battery-saver",
      label: <T>Battery saver</T>,
      disabled: !onChangeBackgroundActivityProfile,
    },
  ];

  const shortcutModeItems: ReadonlyArray<SegmentedControlItem<VoiceShortcutModePreference>> = [
    { id: "auto", label: <T>Auto</T>, disabled: !onChangeSpeechSettings },
    { id: "hold", label: <T>Hold</T>, disabled: !onChangeSpeechSettings },
    { id: "toggle", label: <T>Toggle</T>, disabled: !onChangeSpeechSettings },
  ];

  const currentSpeechLang = devices.speechLanguage ?? "auto";
  const speechLangOption = SPEECH_LANGUAGE_OPTIONS.find((opt) => opt.value === currentSpeechLang);
  const currentMic = devices.voiceMicrophone ?? "";
  const customWords = devices.speechCustomWords ?? [];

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

  return (
    <>
      <FormSection title={<T>Local host</T>}>
        <InsetGroup>
          <FormRow
            label={devices.hostName}
            description={
              <span data-slot="settings-mono-value">
                {devices.serverVersion
                  ? `${devices.hostAddress} · v${devices.serverVersion}`
                  : devices.hostAddress}
              </span>
            }
            control={renderHostStatus(devices.hostStatus)}
          />
          {showHostPolicies ? (
            <>
              <FormRow
                label={<T>Require approval for new devices</T>}
                description={
                  <T>New remote device keys wait for approval from an already trusted session.</T>
                }
                htmlFor={approvalSwitchId}
                control={
                  <Switch
                    id={approvalSwitchId}
                    disabled={!onToggleConnectDeviceApproval}
                    checked={Boolean(devices.requireConnectDeviceApproval)}
                    onCheckedChange={onToggleConnectDeviceApproval}
                  />
                }
              />
              <FormRow
                label={<T>Background activity</T>}
                description={
                  <T>
                    Balances periodic Git fetches and provider health checks against battery use.
                  </T>
                }
                control={
                  <SegmentedControl
                    ariaLabel={gt("Background activity")}
                    items={activityProfileItems}
                    value={devices.backgroundActivityProfile ?? "balanced"}
                    onValueChange={(profile) => onChangeBackgroundActivityProfile?.(profile)}
                  />
                }
              />
            </>
          ) : null}
        </InsetGroup>
      </FormSection>

      <PairedClients
        devices={devices}
        onPairNewClient={onPairNewClient}
        onRevokeDevice={onRevokeDevice}
      />

      {deviceHostsSlot}

      <FormSection title={<T>Voice & dictation</T>}>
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
                    if (!onToggleSpeech) {
                      onChangeSpeechSettings?.({ speechEnabled: checked });
                    }
                  }}
                />
              </>
            }
          />
          {showExtendedSpeech ? (
            <>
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
                      if (typeof value === "string") {
                        onChangeSpeechSettings?.({ speechLanguage: value });
                      }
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
                      {SPEECH_LANGUAGE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {translate(opt.label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                }
              />
              {devices.speechModelId !== undefined ? (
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
                label={<T>Custom vocabulary</T>}
                description={
                  <T>Names and technical terms recognized accurately during dictation.</T>
                }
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
      </FormSection>

      <KeyboardShortcutsReference />
    </>
  );
}
