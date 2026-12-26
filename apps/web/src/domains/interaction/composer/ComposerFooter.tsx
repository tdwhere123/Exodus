import type {
  ConversationId,
  PiModelSelection,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { T, Var, useGT } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, type ReactNode } from "react";
import { ContextRing } from "~/domains/relations/companion/CompanionCard";
import {
  resolveContextUsageMetrics,
  type BotContextUsage,
} from "~/domains/relations/companion/companionTypes";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import "./composerContext.css";

import { ComposerSend, Paperclip } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Spinner } from "~/ui/layout/spinner";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import type { InteractionTargetStore } from "../target/interactionTargetStore";
import {
  VoiceDictationControl,
  type VoiceDictationControlProps,
} from "../voice/VoiceDictationControl";
import { ComposerModelPicker } from "../controls/model/ComposerModelPicker";
import { ComposerStopButton } from "./ComposerControls";
import { insertComposerDraftTranscript } from "./composerSendState";
import type {
  ComposerEffortDisplayMode,
  ComposerModelFavorite,
  ComposerModelSummary,
  ComposerSendState,
  ComposerTargetBinding,
  ExodusComposerProps,
} from "./composerTypes";

export interface ComposerFooterProps {
  readonly target: ComposerTargetBinding | null;
  readonly conversationId: ConversationId | null;
  readonly store: InteractionTargetStore;
  readonly sendState: ComposerSendState;
  readonly sendShortcut?: ExodusComposerProps["sendShortcut"];
  readonly isInputDisabled: boolean;
  readonly canSubmit: boolean;
  readonly recordLabel?: string | undefined;
  readonly showDedicatedStop: boolean;
  readonly showStopAsPrimary: boolean;
  readonly stopPending: boolean;
  readonly modelSummary?: ComposerModelSummary | undefined;
  readonly effortDisplay?: ComposerEffortDisplayMode | undefined;
  readonly modelFavorites?: readonly ComposerModelFavorite[] | undefined;
  readonly onToggleModelFavorite?:
    | ((instanceId: ProviderInstanceId, model: string) => void)
    | undefined;
  readonly onManageModels?: (() => void) | undefined;
  readonly modelPickerOpen?: boolean | undefined;
  readonly onModelPickerOpenChange?: ((open: boolean) => void) | undefined;
  readonly leftToolbarSlot?: ReactNode;
  readonly voiceControl?: Omit<VoiceDictationControlProps, "onInsertTranscript"> | undefined;
  readonly onAttachFiles?: (() => void) | undefined;
  readonly onNativeFilesSelected: (files: FileList | null) => void;
  readonly onSelectModel: (selection: PiModelSelection | null) => void | Promise<void>;
  readonly onStop: () => void;
  readonly onSend: () => void;
  readonly onTranscriptInserted: () => void;
}

export function ComposerFooter({
  target,
  conversationId,
  store,
  sendState,
  sendShortcut = "enter",
  isInputDisabled,
  canSubmit,
  recordLabel,
  showDedicatedStop,
  showStopAsPrimary,
  stopPending,
  modelSummary,
  effortDisplay,
  modelFavorites,
  onToggleModelFavorite,
  onManageModels,
  modelPickerOpen,
  onModelPickerOpenChange,
  leftToolbarSlot,
  voiceControl,
  onAttachFiles,
  onNativeFilesSelected,
  onSelectModel,
  onStop,
  onSend,
  onTranscriptInserted,
}: ComposerFooterProps) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const showAttachControl = onAttachFiles !== undefined || conversationId !== null;

  const handleAttachButtonClick = () => {
    if (onAttachFiles) {
      onAttachFiles();
      return;
    }
    fileInputRef.current?.click();
  };

  return (
    <div data-slot="composer-footer">
      <div data-slot="composer-footer-lead">
        {showAttachControl ? (
          <>
            {onAttachFiles === undefined ? (
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                aria-hidden="true"
                tabIndex={-1}
                data-slot="composer-file-input"
                onChange={(event) => {
                  onNativeFilesSelected(event.currentTarget.files);
                  event.currentTarget.value = "";
                }}
              />
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-slot="composer-icon-btn"
                    aria-label={gt("Attach files")}
                    disabled={isInputDisabled}
                    onClick={handleAttachButtonClick}
                  >
                    <Paperclip size={16} />
                  </button>
                }
              />
              <TooltipPopup side="top">
                <T>Attach files</T>
              </TooltipPopup>
            </Tooltip>
          </>
        ) : null}
        {leftToolbarSlot}
      </div>

      <div data-slot="composer-spacer" />

      <div data-slot="composer-footer-trail">
        {target && target.kind !== "room" && modelSummary ? (
          <ComposerModelPicker
            key={target.conversationId}
            target={target}
            summary={modelSummary}
            effortDisplay={effortDisplay}
            favorites={modelFavorites}
            disabled={isInputDisabled}
            open={modelPickerOpen}
            onOpenChange={onModelPickerOpenChange}
            onSelectModel={onSelectModel}
            onToggleFavorite={onToggleModelFavorite}
            onManageModels={onManageModels}
          />
        ) : null}

        {voiceControl ? (
          <VoiceDictationControl
            {...voiceControl}
            size="compact"
            disabled={isInputDisabled || voiceControl.disabled}
            onInsertTranscript={(transcript) => {
              if (conversationId === null) return false;
              const inserted = insertComposerDraftTranscript(store, conversationId, transcript);
              if (inserted) onTranscriptInserted();
              return inserted;
            }}
          />
        ) : null}

        {showDedicatedStop ? <ComposerStopButton onStop={onStop} pending={stopPending} /> : null}

        <div data-slot="composer-primary-action-slot">
          <AnimatePresence mode="popLayout" initial={false}>
            {showStopAsPrimary ? (
              <motion.div
                key="composer-primary-stop"
                initial={reducedMotion ? false : { opacity: 0, scale: 0.85 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
                transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
              >
                <ComposerStopButton onStop={onStop} pending={stopPending} />
              </motion.div>
            ) : (
              <motion.div
                key="composer-primary-send"
                initial={reducedMotion ? false : { opacity: 0, scale: 0.85 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
                transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
              >
                <button
                  type="button"
                  data-slot="composer-send-button"
                  aria-keyshortcuts={
                    sendShortcut === "enter"
                      ? "Enter Control+Enter Meta+Enter"
                      : "Control+Enter Meta+Enter"
                  }
                  aria-label={
                    sendState.phase === "sending" ? gt("Sending…") : (recordLabel ?? gt("Send"))
                  }
                  disabled={!canSubmit}
                  onClick={onSend}
                >
                  {sendState.phase === "sending" ? (
                    <Spinner size="xs" />
                  ) : (
                    <ComposerSend size={16} aria-hidden />
                  )}
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}

export function ComposerContextMeter({
  usage,
  compact,
}: {
  readonly usage: BotContextUsage | null;
  readonly compact?:
    | { readonly requested: boolean; readonly disabled: boolean; readonly onClick: () => void }
    | undefined;
}) {
  const metrics = resolveContextUsageMetrics(usage);
  const label = (
    <>
      <T>Context window</T>
      <ContextRing usage={usage} size={12} />
    </>
  );
  if (!metrics.known && !compact) return <span data-composer-context="">{label}</span>;
  const used = metrics.known ? metrics.usedTokens.toLocaleString("en-US") : null;
  const limit = metrics.known ? metrics.limitTokens.toLocaleString("en-US") : null;
  return (
    <Popover>
      <PopoverTrigger data-composer-context="">{label}</PopoverTrigger>
      <PopoverPopup side="top" align="start" width="sm" padding="compact" data-ex-glass="dropdown">
        <PopoverTitle>
          <T>Context window</T>
        </PopoverTitle>
        {metrics.known ? (
          <>
            <div data-slot="composer-context-count" data-ex-tabular="">
              <T>
                <Var>{used}</Var> / <Var>{limit}</Var> tokens
              </T>
            </div>
            <div data-slot="composer-context-bar" aria-hidden="true">
              <span style={{ width: `${metrics.ratio * 100}%` }} />
            </div>
          </>
        ) : (
          <div data-slot="composer-context-count">
            <T>Context usage unavailable</T>
          </div>
        )}
        {compact && (
          <Button size="xs" variant="ghost" disabled={compact.disabled} onClick={compact.onClick}>
            {compact.requested ? <T>Compaction requested</T> : <T>Compact context</T>}
          </Button>
        )}
      </PopoverPopup>
    </Popover>
  );
}
