import {
  makeSegmentConfirmRestartSummaryEnvelope,
  makeSegmentRestartEnvelope,
} from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  RestartSummaryConfirmationCardL1,
  SegmentRestartMode,
  SegmentSwitchSuccess,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { RequestId, type BotId, type EntityVersion } from "@exodus/contracts/protocol/identity";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { randomUUID } from "~/lib/utils";

import { ArrowClockwise, Check, Warning, WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";

import {
  buildConfirmRestartSummaryPlan,
  buildRestartSegmentPlan,
  classifySegmentDispatchResult,
  formatSegmentUnavailableReason,
  previewRestartSummaryCard,
  toHeaderGrantBlocker,
} from "./headerController";
import type {
  ProjectGrantRequiredOutcome,
  SegmentDispatchInput,
  SegmentPlanResult,
} from "./headerTypes";
import "./header.css";

export interface RestartSegmentDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly botId: BotId;
  readonly botName: string;
  readonly projectName?: string | null | undefined;
  readonly domainState?: DomainProjectionState | undefined;
  readonly expectedVersion?: EntityVersion | null | undefined;
  readonly summaryCard?: RestartSummaryConfirmationCardL1 | null | undefined;
  readonly initialMode?: SegmentRestartMode | undefined;
  readonly onDispatchEnvelope?:
    | ((envelope: CommandEnvelope) => Promise<SegmentDispatchInput>)
    | undefined;
  readonly onGrantRequired?: ((blocker: ProjectGrantRequiredOutcome) => void) | undefined;
  readonly onRestarted?: ((result: SegmentSwitchSuccess) => void) | undefined;
  readonly createRequestId?: (() => string) | undefined;
}

export function RestartSegmentDialog({
  open,
  onOpenChange,
  ...contentProps
}: RestartSegmentDialogProps) {
  const [busy, setBusy] = useState(false);

  const handleOpenChange = (nextOpen: boolean) => {
    if (busy && !nextOpen) return;
    if (!nextOpen) setBusy(false);
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup data-slot="restart-segment-dialog" showCloseButton={false}>
        {open ? (
          <RestartSegmentDialogContent
            {...contentProps}
            onBusyChange={setBusy}
            onOpenChange={handleOpenChange}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function RestartSegmentDialogContent({
  botId,
  botName,
  projectName,
  domainState,
  expectedVersion = null,
  summaryCard: initialSummaryCard = null,
  initialMode,
  onDispatchEnvelope,
  onGrantRequired,
  onRestarted,
  onOpenChange,
  onBusyChange,
  createRequestId,
}: Omit<RestartSegmentDialogProps, "open"> & {
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const gt = useGT();
  const toggleId = useId();
  const [mode, setMode] = useState<SegmentRestartMode>(
    initialMode ?? (initialSummaryCard ? "with_summary" : "clean"),
  );
  const [loadedSummaryCard, setLoadedSummaryCard] =
    useState<RestartSummaryConfirmationCardL1 | null>(initialSummaryCard);
  const [includeRecentHistory, setIncludeRecentHistory] = useState(true);
  const [phase, setPhase] = useState<"idle" | "loading_preview" | "submitting">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activeSummaryCard = initialSummaryCard ?? loadedSummaryCard;
  const preview = activeSummaryCard ? previewRestartSummaryCard(activeSummaryCard) : null;
  const busy = phase !== "idle";

  const updatePhase = (nextPhase: "idle" | "loading_preview" | "submitting") => {
    setPhase(nextPhase);
    onBusyChange(nextPhase !== "idle");
  };

  const resolvePlannedEnvelope = <K extends "segment.restart" | "segment.confirmRestartSummary">(
    plan: SegmentPlanResult<K>,
  ):
    | { readonly ok: true; readonly envelope: CommandEnvelope<K> }
    | { readonly ok: false; readonly message: string } => {
    if (plan.kind === "grantRequired") {
      onGrantRequired?.(plan);
      return {
        ok: false,
        message: gt("Project access approval is required before restarting this segment."),
      };
    }
    if (plan.kind === "unavailable") {
      return { ok: false, message: formatSegmentUnavailableReason(plan.reason) };
    }
    return { ok: true, envelope: plan.envelope };
  };

  const buildEnvelopeForMode = (targetMode: SegmentRestartMode) => {
    const requestId = createRequestId?.();
    if (targetMode === "clean" || activeSummaryCard === null) {
      if (domainState !== undefined) {
        return resolvePlannedEnvelope(
          buildRestartSegmentPlan({ domainState, botId, mode: targetMode, requestId }),
        );
      }
      return {
        ok: true as const,
        envelope: makeSegmentRestartEnvelope({
          requestId: RequestId.make(requestId ?? randomUUID()),
          botId,
          mode: targetMode,
          expectedVersion,
        }),
      };
    }
    if (domainState !== undefined) {
      return resolvePlannedEnvelope(
        buildConfirmRestartSummaryPlan({
          domainState,
          botId,
          sourceBindingId: activeSummaryCard.sourceBindingId,
          compactionId: activeSummaryCard.compactionId,
          includeRecentHistory,
          explicitSources: activeSummaryCard.explicitSources,
          requestId,
        }),
      );
    }
    return {
      ok: true as const,
      envelope: makeSegmentConfirmRestartSummaryEnvelope({
        requestId: RequestId.make(requestId ?? randomUUID()),
        botId,
        sourceBindingId: activeSummaryCard.sourceBindingId,
        compactionId: activeSummaryCard.compactionId,
        includeRecentHistory,
        explicitSources: activeSummaryCard.explicitSources,
        expectedVersion,
      }),
    };
  };

  const dispatchRestartAction = async (
    nextPhase: "loading_preview" | "submitting",
    envelope: CommandEnvelope,
    fallbackError: string,
  ) => {
    if (!onDispatchEnvelope) {
      setErrorMessage(gt("Command dispatch is unavailable."));
      return;
    }
    updatePhase(nextPhase);
    setErrorMessage(null);
    try {
      const outcome = classifySegmentDispatchResult(await onDispatchEnvelope(envelope));
      if (outcome.kind === "switched") {
        updatePhase("idle");
        onRestarted?.(outcome.result);
        onOpenChange(false);
        return;
      }
      if (outcome.kind === "restartSummaryConfirmation") {
        setLoadedSummaryCard(outcome.card);
        return;
      }
      if (outcome.kind === "grantRequired" || outcome.kind === "grantPending") {
        onGrantRequired?.(toHeaderGrantBlocker(outcome));
        setErrorMessage(
          outcome.kind === "grantPending"
            ? gt("Project access approval is pending.")
            : gt("Project access approval is required before restarting this segment."),
        );
        return;
      }
      setErrorMessage(outcome.message);
    } catch (error) {
      setErrorMessage(
        error instanceof Error && error.message.trim().length > 0 ? error.message : fallbackError,
      );
    } finally {
      updatePhase("idle");
    }
  };

  const handleSelectMode = (nextMode: SegmentRestartMode) => {
    if (busy) return;
    setMode(nextMode);
    setErrorMessage(null);
    if (nextMode === "with_summary" && activeSummaryCard === null && onDispatchEnvelope) {
      const built = buildEnvelopeForMode("with_summary");
      if (!built.ok) {
        setErrorMessage(built.message);
        return;
      }
      void dispatchRestartAction(
        "loading_preview",
        built.envelope,
        gt("Unable to prepare segment summary."),
      );
    }
  };

  const handleConfirm = () => {
    if (busy) return;
    const isPreviewLoad = mode === "with_summary" && activeSummaryCard === null;
    const built = buildEnvelopeForMode(mode);
    if (!built.ok) {
      setErrorMessage(built.message);
      return;
    }
    void dispatchRestartAction(
      isPreviewLoad ? "loading_preview" : "submitting",
      built.envelope,
      gt("Unable to restart segment. Try again."),
    );
  };

  const constituentCountLabel = preview
    ? preview.constituentSourceCount === 1
      ? gt("1 source")
      : gt("{count} sources", { count: preview.constituentSourceCount })
    : "";
  const explicitCountLabel = preview
    ? preview.explicitSourceCount === 1
      ? gt("1 pinned source")
      : gt("{count} pinned sources", { count: preview.explicitSourceCount })
    : "";
  const recentTurnLabel = preview
    ? preview.recentTurnCount === 1
      ? gt("1 recent turn")
      : gt("{count} recent turns", { count: preview.recentTurnCount })
    : "";

  const confirmDisabled =
    busy || (mode === "with_summary" && activeSummaryCard === null && !onDispatchEnvelope);

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Restart conversation segment</T>
        </DialogTitle>
        <DialogDescription>
          {projectName ? (
            <T>
              Start a new execution segment for <Var>{botName}</Var> in <Var>{projectName}</Var>.
              Previous timeline messages remain visible.
            </T>
          ) : (
            <T>
              Start a new execution segment for <Var>{botName}</Var>. Previous timeline messages
              remain visible.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <div role="radiogroup" aria-label={gt("Restart mode")} data-slot="restart-segment-modes">
          <button
            type="button"
            role="radio"
            aria-checked={mode === "clean"}
            data-slot="restart-segment-mode"
            disabled={busy}
            onClick={() => handleSelectMode("clean")}
          >
            <span data-slot="restart-segment-mode-title">
              <span>
                <T>Clean restart</T>
              </span>
              {mode === "clean" ? <Check size={14} aria-hidden="true" /> : null}
            </span>
            <span data-slot="restart-segment-mode-desc">
              <T>Begin with fresh context, keeping only identity and project instructions.</T>
            </span>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={mode === "with_summary"}
            data-slot="restart-segment-mode"
            disabled={busy}
            onClick={() => handleSelectMode("with_summary")}
          >
            <span data-slot="restart-segment-mode-title">
              <span>
                <T>Continue with segment summary</T>
              </span>
              {mode === "with_summary" ? <Check size={14} aria-hidden="true" /> : null}
            </span>
            <span data-slot="restart-segment-mode-desc">
              <T>Carry forward a verified summary and recent authorized context.</T>
            </span>
          </button>
        </div>

        {mode === "with_summary" && phase === "loading_preview" ? (
          <div data-slot="restart-dialog-status" role="status" aria-busy="true">
            <Spinner size="xs" tone="muted" />
            <span>
              <T>Preparing segment summary preview…</T>
            </span>
          </div>
        ) : null}

        {mode === "with_summary" && preview !== null ? (
          <div data-slot="restart-summary-card">
            {preview.compactionSummaryPreview ? (
              <p data-slot="restart-summary-preview">{preview.compactionSummaryPreview}</p>
            ) : (
              <p data-slot="restart-summary-empty">
                <T>
                  No compaction summary yet. Recent turns from this segment can still carry over.
                </T>
              </p>
            )}

            <div data-slot="restart-summary-metrics">
              <Badge variant="secondary" size="sm">
                {constituentCountLabel}
              </Badge>
              {preview.explicitSourceCount > 0 ? (
                <Badge variant="secondary" size="sm">
                  {explicitCountLabel}
                </Badge>
              ) : null}
              <Badge variant="secondary" size="sm">
                {recentTurnLabel}
              </Badge>
            </div>

            {preview.hasBlockedSources ? (
              <div data-slot="restart-blocked-warning" role="status">
                <Warning size={15} weight="fill" aria-hidden="true" />
                <div data-slot="restart-blocked-copy">
                  <span data-slot="restart-blocked-title">
                    <T>Some sources cannot be carried over</T>
                  </span>
                  <span>
                    {preview.blockedReason ?? (
                      <T>Restricted or unavailable materials will be omitted from the handoff.</T>
                    )}
                  </span>
                </div>
              </div>
            ) : null}

            <div data-slot="restart-summary-toggle">
              <label htmlFor={toggleId}>
                <T>Include recent conversation turns</T>
              </label>
              <Switch
                id={toggleId}
                size="sm"
                checked={includeRecentHistory}
                disabled={busy}
                onCheckedChange={setIncludeRecentHistory}
              />
            </div>
          </div>
        ) : null}

        {errorMessage !== null ? (
          <div data-slot="restart-dialog-error" role="alert">
            <WarningCircle size={15} weight="fill" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        ) : null}
      </DialogPanel>

      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
          <T>Cancel</T>
        </Button>
        <Button
          data-slot="dialog-action"
          disabled={confirmDisabled}
          aria-busy={busy}
          onClick={handleConfirm}
        >
          {phase === "submitting" ? (
            <>
              <Spinner size="xs" />
              <T>Restarting…</T>
            </>
          ) : mode === "with_summary" ? (
            <>
              <ArrowClockwise size={14} aria-hidden="true" />
              <T>Continue with summary</T>
            </>
          ) : (
            <>
              <ArrowClockwise size={14} aria-hidden="true" />
              <T>Restart cleanly</T>
            </>
          )}
        </Button>
      </DialogFooter>
    </>
  );
}
