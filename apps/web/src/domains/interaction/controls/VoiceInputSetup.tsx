import { T, Var, msg, useGT, useLocale } from "gt-react";
import { m } from "~/i18n/messages";
import type { EnvironmentSpeechModel, EnvironmentSpeechStatus } from "@exodus/contracts/content";
import {
  WarningCircle as CircleAlertIcon,
  Microphone as MicIcon,
  ArrowClockwise as RefreshCwIcon,
} from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import {
  isSystemDefaultDeviceId,
  type MicrophoneEntry,
  preferMicrophone,
  preferredMicrophoneId,
} from "~/domains/interaction/voice/microphoneOrder";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { Button } from "~/ui/primitives/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "~/ui/overlays/dialog";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

const languageNamesByLocale = new Map<string, Intl.DisplayNames>();
function languageLabel(code: string, locale = "en"): string {
  let languageNames = languageNamesByLocale.get(locale);
  if (!languageNames) {
    languageNames = new Intl.DisplayNames([locale], { type: "language" });
    languageNamesByLocale.set(locale, languageNames);
  }
  return languageNames.of(code) ?? code;
}

type BrowserMicrophone = Pick<MediaDeviceInfo, "deviceId" | "label">;

export function VoiceInputSetup(props: {
  environmentLabel?: string | undefined;
  canManage: boolean;
  microphoneOrder: ReadonlyArray<MicrophoneEntry>;
  onMicrophoneOrderChange: (
    update: (order: ReadonlyArray<MicrophoneEntry>) => ReadonlyArray<MicrophoneEntry>,
  ) => void;
  listMicrophones: () => Promise<BrowserMicrophone[]>;
  onOpenSettings?: (section: "speech-models" | "") => void;
  open: boolean;
  step: number;
  status: EnvironmentSpeechStatus | null;
  model: EnvironmentSpeechModel | null;
  /** The language the offered model was chosen for. */
  language: string | null;
  downloading: boolean;
  error: string | null;
  onOpenChange(open: boolean): void;
  onRetryCatalog: (() => void) | null;
  onDownload(): void;
  onCancelDownload(): void;
  onStartRecording(): void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const microphoneId = useId();
  const languageName = props.language ? languageLabel(props.language, locale) : null;
  const { canManage, microphoneOrder: order } = props;
  const [microphones, setMicrophones] = useState<BrowserMicrophone[]>([]);
  const selectedMicrophone = preferredMicrophoneId(order, microphones);
  const [loadingMicrophones, setLoadingMicrophones] = useState(false);
  const [microphoneError, setMicrophoneError] = useState<string | null>(null);
  const microphoneRefreshId = useRef(0);
  const refreshMicrophones = useStableCallback(async () => {
    const requestId = ++microphoneRefreshId.current;
    setLoadingMicrophones(true);
    const devices = await props.listMicrophones().catch(() => null);
    if (requestId !== microphoneRefreshId.current) return;

    if (devices === null) {
      setMicrophoneError(m(msg("Couldn’t list microphones. The system default still works.")));
    } else {
      setMicrophones(devices);
      setMicrophoneError(null);
    }
    setLoadingMicrophones(false);
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to native microphone changes while the device setup step is visible
  useEffect(() => {
    if (!props.open || props.step !== 1) return;
    let active = true;
    queueMicrotask(() => {
      if (active) void refreshMicrophones();
    });
    const mediaDevices = navigator.mediaDevices;
    mediaDevices?.addEventListener?.("devicechange", refreshMicrophones);
    return () => {
      active = false;
      microphoneRefreshId.current += 1;
      mediaDevices?.removeEventListener?.("devicechange", refreshMicrophones);
    };
  }, [props.open, props.step, refreshMicrophones]);
  const selectedIsUnavailable = Boolean(
    selectedMicrophone && !microphones.some((device) => device.deviceId === selectedMicrophone),
  );
  const selectedMicrophoneLabel = selectedMicrophone
    ? (microphones.find((device) => device.deviceId === selectedMicrophone)?.label ??
      gt("Selected microphone (Unavailable)"))
    : gt("System default");
  const status = props.status?.supported ? props.status : null;
  const model = props.model;
  const progress =
    model?.downloaded === undefined ? null : Math.round((model.downloaded / model.size) * 100);
  const openSettings = (hash: "speech-models" | "") => {
    props.onOpenChange(false);
    props.onOpenSettings?.(hash);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {props.step === 0 ? gt("Set up voice input") : gt("Voice input is ready")}
          </DialogTitle>
          <DialogDescription>
            {props.step === 0
              ? props.environmentLabel !== undefined
                ? gt("Download a speech model once. Your audio is transcribed on {destination}.", {
                    destination: props.environmentLabel,
                  })
                : gt(
                    "Download a speech model once. Your audio is transcribed on your transcription environment.",
                  )
              : gt("Pick a microphone, then start talking.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {props.step === 0 ? (
            <section className="space-y-3 text-sm">
              {model ? (
                <div className="space-y-3 rounded-lg border border-(--ex-border)/70 bg-(--ex-surface)/60 p-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="min-w-0 truncate font-medium">{model.name}</h3>
                    <span className="shrink-0 text-xs text-(color:--ex-text-muted) tabular-nums">
                      {gt("{size} MB", { size: Math.round(model.size / 1024 / 1024) })}
                    </span>
                  </div>
                  <p className="text-xs text-(color:--ex-text-muted)">
                    {model.recommended && props.language ? (
                      <T>
                        Recommended for <Var>{languageName}</Var>. Includes a 1.2 MB silence
                        detector.
                      </T>
                    ) : (
                      <T>Includes a 1.2 MB silence detector.</T>
                    )}
                  </p>
                  {props.downloading ? (
                    <div role="status" className="space-y-1.5">
                      <div
                        role="progressbar"
                        aria-label={gt("Speech model download progress")}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={progress ?? undefined}
                        className="h-1 overflow-hidden rounded-full bg-(--ex-surface-subtle)"
                      >
                        <div
                          className="h-full bg-(--ex-accent) transition-[width] duration-200"
                          style={{ width: `${progress ?? 0}%` }}
                        />
                      </div>
                      <p className="text-xs text-(color:--ex-text-muted) tabular-nums">
                        {model.state === "verifying"
                          ? gt("Verifying…")
                          : progress === null
                            ? gt("Starting download…")
                            : gt("{progress}% downloaded", { progress })}
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : !props.error ? (
                <p role="status" className="text-(color:--ex-text-muted)">
                  <T>Loading transcription models…</T>
                </p>
              ) : null}
              {props.error ? (
                <p role="alert" className="flex items-start gap-1.5 text-(color:--ex-error)">
                  <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  {props.error}
                </p>
              ) : null}
            </section>
          ) : (
            <section className="space-y-2 text-sm">
              <label className="sr-only" htmlFor={microphoneId}>
                <T>Microphone</T>
              </label>
              <div className="flex items-center gap-2">
                <Select
                  value={selectedMicrophone ? `device:${selectedMicrophone}` : "system-default"}
                  disabled={loadingMicrophones}
                  onValueChange={(value) => {
                    if (!value) return;
                    const deviceId = value.slice("device:".length);
                    const label =
                      microphones.find((device) => device.deviceId === deviceId)?.label ?? "";
                    props.onMicrophoneOrderChange((order) =>
                      preferMicrophone(
                        order,
                        value === "system-default" || isSystemDefaultDeviceId(deviceId)
                          ? { kind: "default" }
                          : { kind: "device", deviceId, label },
                      ),
                    );
                  }}
                >
                  <SelectTrigger
                    id={microphoneId}
                    size="sm"
                    aria-label={gt("Microphone")}
                    className="min-w-0 flex-1"
                  >
                    <MicIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-(color:--ex-text-muted)"
                    />
                    <SelectValue>{selectedMicrophoneLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="system-default">
                      <T>System default</T>
                    </SelectItem>
                    {selectedIsUnavailable ? (
                      <SelectItem value={`device:${selectedMicrophone}`}>
                        <T>Selected microphone (Unavailable)</T>
                      </SelectItem>
                    ) : null}
                    {microphones.map((device) => (
                      <SelectItem key={device.deviceId} value={`device:${device.deviceId}`}>
                        {device.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={loadingMicrophones}
                  aria-label={gt("Refresh microphones")}
                  onClick={() => void refreshMicrophones()}
                >
                  <RefreshCwIcon className="size-3.5" />
                </Button>
              </div>
              {selectedIsUnavailable ? (
                <p className="text-xs text-(color:--ex-error)">
                  <T>That microphone is unplugged. Pick another one.</T>
                </p>
              ) : null}
              {microphoneError ? (
                <p role="alert" className="text-xs text-(color:--ex-text-muted)">
                  {microphoneError}
                </p>
              ) : null}
            </section>
          )}
        </DialogPanel>
        {props.step === 0 ? (
          <VoiceSetupFooter
            leading={
              props.onOpenSettings ? (
                <Button variant="ghost" onClick={() => openSettings("speech-models")}>
                  {model ? gt("Other models") : gt("Choose a model")}
                </Button>
              ) : null
            }
          >
            {props.onRetryCatalog ? (
              <Button onClick={props.onRetryCatalog}>
                <T>Retry loading models</T>
              </Button>
            ) : null}
            {props.downloading ? (
              <Button variant="outline" disabled={!canManage} onClick={props.onCancelDownload}>
                <T>Cancel download</T>
              </Button>
            ) : null}
            {model ? (
              <Button
                disabled={!canManage || props.downloading || !status}
                onClick={props.onDownload}
              >
                {props.downloading
                  ? gt("Downloading…")
                  : props.error
                    ? gt("Try again")
                    : canManage
                      ? gt("Download model")
                      : gt("Needs an admin to download")}
              </Button>
            ) : null}
          </VoiceSetupFooter>
        ) : (
          <VoiceSetupFooter
            leading={
              props.onOpenSettings ? (
                <Button variant="ghost" onClick={() => openSettings("")}>
                  <T>Voice settings</T>
                </Button>
              ) : null
            }
          >
            <Button onClick={props.onStartRecording}>
              <MicIcon />
              <T>Start dictating</T>
            </Button>
          </VoiceSetupFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function VoiceSetupFooter({ leading, children }: { leading: ReactNode; children: ReactNode }) {
  return (
    <DialogFooter variant="bare" className={leading ? "sm:justify-between" : undefined}>
      {leading}
      <div className="flex flex-col-reverse gap-2 sm:flex-row">{children}</div>
    </DialogFooter>
  );
}
