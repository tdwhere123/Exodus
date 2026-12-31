import type {
  ConversationId,
  PiModelSelection,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { T, Var, useGT } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState, type ReactNode } from "react";
import { ContextRing } from "~/domains/relations/companion/CompanionCard";
import {
  resolveContextUsageMetrics,
  type BotContextUsage,
} from "~/domains/relations/companion/companionTypes";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import "./composerContext.css";

import { ComposerSend, Paperclip } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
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
                  <ComposerSend size={16} aria-hidden />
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
    | {
        readonly requested: boolean;
        readonly compacting?: boolean;
        readonly disabled: boolean;
        readonly onClick: () => void;
      }
    | undefined;
}) {
  const metrics = resolveContextUsageMetrics(usage);
  const [highlight, setHighlight] = useState<string | null>(null);
  const label = (
    <>
      <T>Context window</T>
      <ContextRing usage={usage} size={19} compacting={compact?.compacting === true} />
    </>
  );
  if (!metrics.known && !compact && !usage?.lastRequest)
    return <span data-composer-context="">{label}</span>;
  const used = metrics.known ? metrics.usedTokens.toLocaleString("en-US") : null;
  const limit = metrics.known ? metrics.limitTokens.toLocaleString("en-US") : null;
  const remaining = metrics.known
    ? Math.max(0, metrics.limitTokens - metrics.usedTokens).toLocaleString("en-US")
    : null;
  const threshold = usage?.autoCompactThreshold;
  const request = usage?.lastRequest;
  const estimates = request?.estimatedTokens;
  const rows = [
    [<T key="system">System instructions</T>, estimates?.system],
    [<T key="messages">Messages</T>, estimates?.messages],
    [<T key="tools">Tool definitions</T>, estimates?.toolDefinitions],
    [<T key="results">Tool results</T>, estimates?.toolResults],
    [<T key="files">Files</T>, estimates?.files],
    [<T key="summary">Summary</T>, estimates?.summary],
    [<T key="unknown">Unclassified text</T>, estimates?.unknown],
  ] as const;
  const estimatedTotal = rows.reduce((sum, [, count]) => sum + (count ?? 0), 0);
  const observed = rows.filter(([, count]) => count !== undefined);
  return (
    <Popover onOpenChange={() => setHighlight(null)}>
      <PopoverTrigger data-composer-context="">{label}</PopoverTrigger>
      <PopoverPopup
        side="top"
        align="start"
        width="sm"
        padding="default"
        data-ex-glass="dropdown"
        data-slot-context-details=""
      >
        <PopoverTitle>
          <T>Context window</T>
        </PopoverTitle>
        {metrics.known ? (
          <>
            <div data-slot="composer-context-hero">
              <span data-slot="composer-context-percent" data-ex-tabular="">
                {metrics.percent}%
              </span>
              <ContextRing
                usage={usage}
                size={54}
                showLabel={false}
                compacting={compact?.compacting === true}
              />
            </div>
            <div data-slot="composer-context-remaining">
              <T>Estimated window usage</T>
            </div>
            <div data-slot="composer-context-count" data-ex-tabular="">
              <T>
                <Var>{used}</Var> / <Var>{limit}</Var> tokens
              </T>
            </div>
            <div data-slot="composer-context-bar" aria-hidden="true">
              <span style={{ width: `${metrics.ratio * 100}%` }} />
              {threshold !== undefined && threshold < metrics.limitTokens && threshold > 0 ? (
                <i style={{ left: `${(threshold / metrics.limitTokens) * 100}%` }} />
              ) : null}
            </div>
            <div data-slot="composer-context-remaining">
              <T>
                <Var>{remaining}</Var> tokens remaining
              </T>
            </div>
            {threshold !== undefined && (
              <div data-slot="composer-context-remaining">
                <T>
                  Auto-compact at <Var>{threshold.toLocaleString("en-US")}</Var> tokens
                </T>
              </div>
            )}
          </>
        ) : (
          <div data-slot="composer-context-count">
            <T>Context usage unavailable</T>
          </div>
        )}
        {request && (
          <section data-slot="composer-context-request">
            <h4>
              <T>Last provider request</T>
            </h4>
            {request.reportedInputTokens !== undefined && (
              <div data-slot="composer-context-request-total">
                <T>
                  <Var>{request.reportedInputTokens.toLocaleString("en-US")}</Var> reported input
                  tokens
                </T>
              </div>
            )}
            {request.cachedInputTokens !== undefined && (
              <div data-slot="composer-context-remaining">
                <T>
                  Includes <Var>{request.cachedInputTokens.toLocaleString("en-US")}</Var> cached
                  tokens
                </T>
              </div>
            )}
            <p>
              <T>Approximate text composition where available; not a token-exact breakdown.</T>
            </p>
            {estimatedTotal > 0 && (
              <div
                data-slot="composer-context-composition"
                aria-hidden="true"
                data-highlight={highlight ?? undefined}
              >
                {observed.map(
                  ([name, count]) =>
                    (count ?? 0) > 0 && (
                      <span
                        key={name.key}
                        data-category={name.key}
                        data-active={highlight === name.key || undefined}
                        style={{ flexGrow: count ?? 0 }}
                      />
                    ),
                )}
              </div>
            )}
            <div data-slot="composer-context-estimates">
              {observed.map(([name, count]) => (
                <button
                  type="button"
                  key={name.key}
                  data-slot="composer-context-category"
                  data-category={name.key}
                  aria-pressed={highlight === name.key}
                  onPointerEnter={(event) => {
                    if (event.pointerType === "mouse") setHighlight(String(name.key));
                  }}
                  onPointerLeave={() => setHighlight(null)}
                  onFocus={() => setHighlight(String(name.key))}
                  onBlur={() => setHighlight(null)}
                  onClick={() => setHighlight(highlight === name.key ? null : String(name.key))}
                >
                  <i aria-hidden="true" />
                  <span>{name}</span>
                  <span data-ex-tabular="">≈{count?.toLocaleString("en-US")}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {compact && (
          <Button size="xs" variant="ghost" disabled={compact.disabled} onClick={compact.onClick}>
            {compact.compacting ? (
              <T>Compacting context…</T>
            ) : compact.requested ? (
              <T>Compaction requested</T>
            ) : (
              <T>Compact context</T>
            )}
          </Button>
        )}
      </PopoverPopup>
    </Popover>
  );
}
