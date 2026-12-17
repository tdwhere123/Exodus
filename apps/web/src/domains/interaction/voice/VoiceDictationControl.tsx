import type { VoiceInputErrorCode } from "@exodus/client-runtime/content";
import type { EnvironmentSpeechModel, EnvironmentSpeechStatus } from "@exodus/contracts/content";
import { useGT } from "gt-react";
import { useState, type PointerEvent, type RefObject } from "react";

import type { MicrophoneEntry } from "~/domains/interaction/voice/microphoneOrder";
import { Check, DictationWave, Microphone, X } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import { VoiceInputErrorPill } from "../controls/VoiceInputErrorPill";
import { VoiceInputPill, VoiceWaveform } from "../controls/VoiceInputPill";
import { VoiceInputSetup } from "../controls/VoiceInputSetup";
import { useDictationShortcut } from "./useDictationShortcut";

export type VoiceDictationStatus =
  | "unavailable"
  | "idle"
  | "recording"
  | "transcribing"
  | "setup_required"
  | "error";

export interface VoiceDictationErrorState {
  readonly message: string | null;
  readonly action: "retry" | "settings" | null;
  readonly code?: VoiceInputErrorCode | undefined;
}

export interface VoiceDictationSetupState {
  readonly open?: boolean | undefined;
  readonly step: number;
  readonly status: EnvironmentSpeechStatus | null;
  readonly model: EnvironmentSpeechModel | null;
  readonly language: string | null;
  readonly downloading: boolean;
  readonly error: string | null;
  readonly environmentLabel?: string | undefined;
  readonly canManage?: boolean | undefined;
  readonly microphoneOrder?: ReadonlyArray<MicrophoneEntry> | undefined;
  readonly onMicrophoneOrderChange?:
    | ((update: (order: ReadonlyArray<MicrophoneEntry>) => ReadonlyArray<MicrophoneEntry>) => void)
    | undefined;
  readonly listMicrophones?:
    | (() => Promise<Array<Pick<MediaDeviceInfo, "deviceId" | "label">>>)
    | undefined;
  readonly onOpenSettings?: ((section: "speech-models" | "") => void) | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onRetryCatalog: (() => void) | null;
  readonly onDownload: () => void;
  readonly onCancelDownload: () => void;
  readonly onStartRecording: () => void;
}

export interface VoiceDictationControlProps {
  readonly status: VoiceDictationStatus;
  readonly size?: "default" | "compact" | undefined;
  readonly disabled?: boolean | undefined;
  readonly level?: number | undefined;
  readonly elapsedSeconds?: number | undefined;
  readonly recordingLimitSeconds?: number | undefined;
  readonly shortcutHost?: RefObject<HTMLElement | null>;
  readonly shortcutLabel?: string | null | undefined;
  readonly cancelShortcutLabel?: string | null | undefined;
  readonly finishShortcutLabel?: string | null | undefined;
  readonly allowSetupWhenUnavailable?: boolean | undefined;
  readonly unavailableTooltip?: string | undefined;
  readonly error?: VoiceDictationErrorState | null | undefined;
  readonly setup?: VoiceDictationSetupState | undefined;
  readonly onStart: () => void;
  readonly onStop: () => void | string | Promise<void | string>;
  readonly onCancel: () => void;
  readonly onInsertTranscript: (text: string) => void;
  readonly onRetry?: (() => void) | undefined;
  readonly onDismissError?: (() => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onOpenSetup?: (() => void) | undefined;
}

const keepEditorFocus = (event: PointerEvent) => event.preventDefault();
const NO_OP = () => {};
const EMPTY_MICROPHONES = async () => [] as Array<Pick<MediaDeviceInfo, "deviceId" | "label">>;

function formatElapsedSeconds(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  return `${Math.floor(safeSeconds / 60)}:${String(safeSeconds % 60).padStart(2, "0")}`;
}

export function commitDictationTranscript(
  rawTranscript: string | null | undefined | void,
  onInsertTranscript: (text: string) => void,
): boolean {
  if (typeof rawTranscript !== "string") return false;
  const trimmed = rawTranscript.trim();
  if (trimmed.length === 0) return false;
  onInsertTranscript(trimmed);
  return true;
}

export function VoiceDictationControl(props: VoiceDictationControlProps) {
  const gt = useGT();
  const [uncontrolledSetupOpen, setUncontrolledSetupOpen] = useState(false);

  const compact = props.size === "compact";
  const DictationIcon = compact ? DictationWave : Microphone;
  const disabled = props.disabled ?? false;
  const setupOpen = props.setup?.open ?? uncontrolledSetupOpen;

  const handleSetupOpenChange = (open: boolean) => {
    props.setup?.onOpenChange?.(open);
    if (props.setup?.open === undefined) {
      setUncontrolledSetupOpen(open);
    }
  };

  const handleOpenSetup = () => {
    if (disabled) return;
    props.onOpenSetup?.();
    if (props.setup) {
      handleSetupOpenChange(true);
    }
  };

  const handleStop = async () => {
    const transcript = await props.onStop();
    commitDictationTranscript(transcript, props.onInsertTranscript);
  };

  const shortcut = useDictationShortcut(
    props.shortcutHost,
    !disabled && !setupOpen && (props.status === "idle" || props.status === "recording")
      ? props.status
      : null,
    props.onStart,
    handleStop,
  );
  const startLabel = props.shortcutLabel ?? shortcut;
  const finishLabel = props.finishShortcutLabel ?? shortcut;

  const setupDialog = props.setup ? (
    <VoiceInputSetup
      environmentLabel={props.setup.environmentLabel}
      canManage={props.setup.canManage ?? true}
      microphoneOrder={props.setup.microphoneOrder ?? []}
      onMicrophoneOrderChange={props.setup.onMicrophoneOrderChange ?? NO_OP}
      listMicrophones={props.setup.listMicrophones ?? EMPTY_MICROPHONES}
      {...(props.setup.onOpenSettings ? { onOpenSettings: props.setup.onOpenSettings } : {})}
      open={setupOpen}
      step={props.setup.step}
      status={props.setup.status}
      model={props.setup.model}
      language={props.setup.language}
      downloading={props.setup.downloading}
      error={props.setup.error}
      onOpenChange={handleSetupOpenChange}
      onRetryCatalog={props.setup.onRetryCatalog}
      onDownload={props.setup.onDownload}
      onCancelDownload={props.setup.onCancelDownload}
      onStartRecording={() => {
        handleSetupOpenChange(false);
        props.setup?.onStartRecording();
      }}
    />
  ) : null;

  if (props.status === "unavailable") {
    if (!props.allowSetupWhenUnavailable) {
      if (props.unavailableTooltip) {
        return (
          <>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size={compact ? "icon-xs" : "icon-sm"}
                    variant="ghost-muted"
                    data-slot="voice-dictation-trigger"
                    data-state="unavailable"
                    aria-label={props.unavailableTooltip}
                    disabled
                    className="shrink-0"
                  >
                    <DictationIcon aria-hidden />
                  </Button>
                }
              />
              <TooltipPopup side="top">{props.unavailableTooltip}</TooltipPopup>
            </Tooltip>
            {setupOpen ? setupDialog : null}
          </>
        );
      }
      return setupOpen ? setupDialog : null;
    }
    const setupLabel = gt("Set up voice input");
    return (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size={compact ? "icon-xs" : "icon-sm"}
                variant="ghost-muted"
                data-slot="voice-dictation-setup-trigger"
                data-state="unavailable"
                aria-label={setupLabel}
                disabled={disabled}
                onPointerDown={keepEditorFocus}
                onClick={handleOpenSetup}
                className="shrink-0"
              >
                <DictationIcon aria-hidden />
              </Button>
            }
          />
          <TooltipPopup side="top">{setupLabel}</TooltipPopup>
        </Tooltip>
        {setupDialog}
      </>
    );
  }

  if (props.status === "setup_required") {
    const setupLabel = gt("Set up voice input");
    return (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size={compact ? "icon-xs" : "icon-sm"}
                variant="ghost-muted"
                data-slot="voice-dictation-setup-trigger"
                data-state="setup_required"
                aria-label={setupLabel}
                disabled={disabled}
                onPointerDown={keepEditorFocus}
                onClick={handleOpenSetup}
                className="shrink-0"
              >
                <DictationIcon aria-hidden />
              </Button>
            }
          />
          <TooltipPopup side="top">{setupLabel}</TooltipPopup>
        </Tooltip>
        {setupDialog}
      </>
    );
  }

  if (props.status === "error") {
    return (
      <>
        <VoiceInputErrorPill
          size={props.size}
          error={props.error?.message ?? null}
          errorAction={props.error?.action ?? "retry"}
          errorCode={props.error?.code}
          disabled={disabled}
          cancelShortcutLabel={props.cancelShortcutLabel ?? null}
          onRetry={props.onRetry ?? props.onStart}
          onDismiss={props.onDismissError ?? props.onCancel}
          {...(props.onOpenSettings ? { onOpenSettings: props.onOpenSettings } : {})}
        />
        {setupOpen ? setupDialog : null}
      </>
    );
  }

  if (props.status === "recording" || props.status === "transcribing") {
    const isRecording = props.status === "recording";
    const statusLabel = isRecording
      ? gt("Recording", { $context: "voice input status" })
      : gt("Transcribing…");
    const elapsedText =
      props.recordingLimitSeconds !== undefined
        ? `${formatElapsedSeconds(props.elapsedSeconds ?? 0)} / ${formatElapsedSeconds(props.recordingLimitSeconds)}`
        : formatElapsedSeconds(props.elapsedSeconds ?? 0);

    return (
      <>
        <VoiceInputPill size={props.size}>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size={compact ? "icon-xs" : "icon-sm-pill"}
                  variant="ghost"
                  data-slot="voice-dictation-cancel"
                  aria-label={gt("Cancel dictation")}
                  onPointerDown={keepEditorFocus}
                  onClick={props.onCancel}
                  className="shrink-0"
                >
                  <X aria-hidden />
                </Button>
              }
            />
            <TooltipPopup side="top">
              {props.cancelShortcutLabel
                ? gt("Cancel dictation ({shortcut})", { shortcut: props.cancelShortcutLabel })
                : gt("Cancel dictation")}
            </TooltipPopup>
          </Tooltip>
          <div
            data-slot="voice-dictation-status"
            data-state={props.status}
            className={
              isRecording
                ? "flex min-w-0 flex-1 items-center gap-2 overflow-hidden"
                : "flex min-w-0 flex-1 items-center gap-2 overflow-hidden pe-2.5"
            }
            role="status"
            aria-live={isRecording ? "off" : "polite"}
            aria-label={statusLabel}
          >
            {isRecording ? (
              <>
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-(--ex-error)" />
                <span className="shrink-0 text-xs text-(color:--ex-text-muted) tabular-nums">
                  {elapsedText}
                </span>
                <div className="me-1.5 flex w-16 min-w-0 shrink grow">
                  <VoiceWaveform level={props.level ?? 0} />
                </div>
              </>
            ) : (
              <>
                <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
                <span className="min-w-0 truncate text-sm text-(color:--ex-text-muted)">
                  {statusLabel}
                </span>
              </>
            )}
          </div>
          {isRecording ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size={compact ? "icon-xs" : "icon-sm-pill"}
                    data-slot="voice-dictation-finish"
                    aria-label={gt("Finish dictation")}
                    disabled={disabled}
                    onPointerDown={keepEditorFocus}
                    onClick={() => void handleStop()}
                    className="shrink-0"
                  >
                    <Check aria-hidden />
                  </Button>
                }
              />
              <TooltipPopup side="top">
                {finishLabel
                  ? gt("Finish dictation ({shortcut})", { shortcut: finishLabel })
                  : gt("Finish dictation")}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </VoiceInputPill>
        {setupOpen ? setupDialog : null}
      </>
    );
  }

  const idleLabel = gt("Start dictation");
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size={compact ? "icon-xs" : "icon-sm"}
              variant="ghost-muted"
              data-slot="voice-dictation-trigger"
              data-state="idle"
              aria-label={idleLabel}
              disabled={disabled}
              onPointerDown={keepEditorFocus}
              onClick={() => {
                if (!disabled) props.onStart();
              }}
              className="shrink-0"
            >
              <DictationIcon aria-hidden />
            </Button>
          }
        />
        <TooltipPopup side="top">
          {startLabel ? gt("Start dictation ({shortcut})", { shortcut: startLabel }) : idleLabel}
        </TooltipPopup>
      </Tooltip>
      {setupOpen ? setupDialog : null}
    </>
  );
}
