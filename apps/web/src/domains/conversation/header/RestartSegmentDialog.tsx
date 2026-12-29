import {
  makeSegmentConfirmRestartSummaryEnvelope,
  makeSegmentRestartEnvelope,
} from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  RestartSummaryConfirmationCardL1,
  type SegmentRestartMode,
  type SegmentSwitchSuccess,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { RequestId, type BotId, type EntityVersion } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useId, useState } from "react";

import { randomUUID } from "~/host/identity/clientIds";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { Spinner } from "~/ui/layout/spinner";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";

import {
  buildConfirmRestartSummaryPlan,
  buildRestartSegmentPlan,
  dispatchSegmentEnvelope,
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

export interface RestartSummaryConfirmationCardProps {
  readonly card: RestartSummaryConfirmationCardL1;
  readonly includeRecentHistory?: boolean | undefined;
  readonly onIncludeRecentHistoryChange?: ((include: boolean) => void) | undefined;
  readonly disabled?: boolean | undefined;
  readonly submitting?: boolean | undefined;
  readonly confirmed?: boolean | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly onConfirm?: ((includeRecentHistory: boolean) => void) | undefined;
}

export function RestartSummaryConfirmationCard({
  card,
  includeRecentHistory: controlledIncludeRecent,
  onIncludeRecentHistoryChange,
  disabled = false,
  submitting = false,
  confirmed = false,
  errorMessage = null,
  onConfirm,
}: RestartSummaryConfirmationCardProps) {
  const gt = useGT();
  const toggleId = useId();
  const [localIncludeRecent, setLocalIncludeRecent] = useState(true);

  const includeRecentHistory = controlledIncludeRecent ?? localIncludeRecent;
  const handleToggle = (next: boolean) => {
    setLocalIncludeRecent(next);
    onIncludeRecentHistoryChange?.(next);
  };

  const preview = previewRestartSummaryCard(card);
  const constituentCountLabel =
    preview.constituentSourceCount === 1
      ? gt("1 source")
      : gt("{count} sources", { count: preview.constituentSourceCount });
  const explicitCountLabel =
    preview.explicitSourceCount === 1
      ? gt("1 pinned source")
      : gt("{count} pinned sources", { count: preview.explicitSourceCount });
  const recentTurnLabel = !includeRecentHistory
    ? gt("Recent turns not included")
    : preview.recentTurnCount === 1
      ? gt("1 recent turn")
      : gt("{count} recent turns", { count: preview.recentTurnCount });

  const metricParts = [
    gt("Estimated handoff"),
    constituentCountLabel,
    ...(preview.explicitSourceCount > 0 ? [explicitCountLabel] : []),
    recentTurnLabel,
  ];

  const reducedMotion = useExodusReducedMotion();
  const isStandalone = Boolean(onConfirm);

  return (
    <AnimatePresence initial={false} mode="wait">
      {confirmed ? (
        <motion.div
          key="receipt"
          layout="position"
          data-slot="restart-summary-receipt"
          role="status"
          initial={reducedMotion ? false : { opacity: 0, y: -3 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -3 }}
          transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
        >
          <span data-slot="restart-summary-receipt-dot" aria-hidden="true" />
          <span>
            <T>Continued in new segment</T>
          </span>
          {!includeRecentHistory ? (
            <span data-slot="restart-summary-metrics">· {recentTurnLabel}</span>
          ) : null}
        </motion.div>
      ) : (
        <motion.div
          key="card"
          layout="position"
          data-slot="restart-summary-card"
          data-standalone={isStandalone ? "true" : undefined}
          initial={reducedMotion ? false : { opacity: 0, y: 3 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99, y: -3 }}
          transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
        >
          {isStandalone ? (
            <header data-slot="restart-summary-header">
              <span data-slot="restart-summary-title">
                <T>Continue with segment summary</T>
              </span>
            </header>
          ) : null}

          <div data-slot="restart-summary-pad">
            {preview.compactionSummaryPreview ? (
              <p data-slot="restart-summary-preview">{preview.compactionSummaryPreview}</p>
            ) : (
              <p data-slot="restart-summary-empty">
                {includeRecentHistory ? (
                  <T>
                    No compaction summary yet. Recent turns from this segment can still carry over.
                  </T>
                ) : (
                  <T>No compaction summary yet.</T>
                )}
              </p>
            )}
          </div>

          <p data-slot="restart-summary-metrics" data-ex-tabular="">
            {metricParts.join(" · ")}
          </p>

          {preview.hasBlockedSources ? (
            <div data-slot="restart-blocked-warning" role="status">
              <span data-slot="restart-blocked-dot" aria-hidden="true" />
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

          {onIncludeRecentHistoryChange || onConfirm ? (
            <div data-slot="restart-summary-toggle">
              <label htmlFor={toggleId}>
                <T>Include recent conversation turns</T>
              </label>
              <Switch
                id={toggleId}
                size="sm"
                checked={includeRecentHistory}
                disabled={disabled || submitting}
                onCheckedChange={handleToggle}
              />
            </div>
          ) : null}

          {errorMessage ? (
            <div data-slot="restart-dialog-error" role="alert">
              <span>{errorMessage}</span>
            </div>
          ) : null}

          {onConfirm ? (
            <div data-slot="restart-summary-actions">
              <Button
                type="button"
                size="compact"
                variant="default"
                disabled={disabled || submitting}
                onClick={() => onConfirm(includeRecentHistory)}
              >
                {submitting ? <Spinner size="xs" /> : null}
                <T>Continue with summary</T>
              </Button>
            </div>
          ) : null}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function ConnectedRestartSummaryConfirmationCard({
  card,
}: {
  readonly card: RestartSummaryConfirmationCardL1;
}) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const domainProjection = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "bindings",
    "currentBindings",
    "grants",
    "projectGrantRequests",
  ]);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleConfirm = async (includeRecentHistory: boolean) => {
    if (submitting || confirmed) return;
    if (environmentId === null) {
      setErrorMessage(gt("Host environment is not connected."));
      return;
    }
    const plan = buildConfirmRestartSummaryPlan({
      domainState: domainProjection.state,
      botId: card.botId,
      sourceBindingId: card.sourceBindingId,
      compactionId: card.compactionId,
      includeRecentHistory,
      explicitSources: card.explicitSources,
      requestId: newExodusRequestId(),
    });
    if (plan.kind === "grantRequired") {
      setErrorMessage(gt("Project access approval is required before restarting this segment."));
      return;
    }
    if (plan.kind === "unavailable") {
      setErrorMessage(formatSegmentUnavailableReason(plan.reason));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    const outcome = await dispatchSegmentEnvelope(
      (envelope) => dispatchCommand(environmentId, envelope),
      plan.envelope,
      gt("Unable to restart segment. Try again."),
    );
    setSubmitting(false);

    if (outcome.kind === "switched") {
      setConfirmed(true);
      return;
    }
    if (outcome.kind === "grantPending" || outcome.kind === "grantRequired") {
      setErrorMessage(
        outcome.kind === "grantPending"
          ? gt("Project access approval is pending.")
          : gt("Project access approval is required before restarting this segment."),
      );
      return;
    }
    if (outcome.kind === "error") {
      setErrorMessage(outcome.message);
    }
  };

  return (
    <RestartSummaryConfirmationCard
      card={card}
      submitting={submitting}
      confirmed={confirmed}
      errorMessage={errorMessage}
      onConfirm={(includeRecentHistory) => void handleConfirm(includeRecentHistory)}
    />
  );
}

const isRestartSummaryConfirmationCard = Schema.is(RestartSummaryConfirmationCardL1);

export function createRestartSummaryConfirmationL1Registration() {
  return {
    kind: "restart_summary_confirmation" as const,
    validate: isRestartSummaryConfirmationCard,
    render: ({ card }: { readonly card: RestartSummaryConfirmationCardL1 }) => (
      <ConnectedRestartSummaryConfirmationCard card={card} />
    ),
  };
}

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
  const [mode, setMode] = useState<SegmentRestartMode>(
    initialMode ?? (initialSummaryCard ? "with_summary" : "clean"),
  );
  const [loadedSummaryCard, setLoadedSummaryCard] =
    useState<RestartSummaryConfirmationCardL1 | null>(initialSummaryCard);
  const [includeRecentHistory, setIncludeRecentHistory] = useState(true);
  const [phase, setPhase] = useState<"idle" | "loading_preview" | "submitting">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activeSummaryCard = initialSummaryCard ?? loadedSummaryCard;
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
    const outcome = await dispatchSegmentEnvelope(onDispatchEnvelope, envelope, fallbackError);
    updatePhase("idle");
    if (outcome.kind === "switched") {
      onRestarted?.(outcome.result);
      onOpenChange(false);
      return;
    }
    if (outcome.kind === "restartSummaryConfirmation") {
      setLoadedSummaryCard(outcome.card);
      return;
    }
    if (outcome.kind === "grantRequired" || outcome.kind === "grantPending") {
      onGrantRequired?.({ ...toHeaderGrantBlocker(outcome), pointerVersion: expectedVersion });
      setErrorMessage(
        outcome.kind === "grantPending"
          ? gt("Project access approval is pending.")
          : gt("Project access approval is required before restarting this segment."),
      );
      return;
    }
    setErrorMessage(outcome.message);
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
              <span data-slot="restart-segment-mode-dot" aria-hidden="true" />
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
              <span data-slot="restart-segment-mode-dot" aria-hidden="true" />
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

        {mode === "with_summary" && activeSummaryCard !== null ? (
          <RestartSummaryConfirmationCard
            card={activeSummaryCard}
            includeRecentHistory={includeRecentHistory}
            onIncludeRecentHistoryChange={setIncludeRecentHistory}
            disabled={busy}
          />
        ) : null}

        {errorMessage !== null ? (
          <div data-slot="restart-dialog-error" role="alert">
            <span>{errorMessage}</span>
          </div>
        ) : null}
      </DialogPanel>

      <DialogFooter>
        <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
          <T>Cancel</T>
        </Button>
        <Button
          data-slot="dialog-action"
          disabled={confirmDisabled}
          aria-busy={busy}
          onClick={handleConfirm}
        >
          {phase === "submitting" ? <Spinner size="xs" /> : null}
          {mode === "with_summary" ? <T>Continue with summary</T> : <T>Restart cleanly</T>}
        </Button>
      </DialogFooter>
    </>
  );
}
