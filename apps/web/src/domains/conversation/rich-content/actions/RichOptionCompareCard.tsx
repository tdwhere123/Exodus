import type {
  RichActionId,
  RichOptionCompareComponent,
  RichServerActionKind,
  RichViewActionReceipt,
  RichViewId,
  RichViewInvalidationReason,
  RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, useRef, useState } from "react";

import { cn } from "~/ui/cn";
import { CaretDown, CheckCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";
import { Radio, RadioGroup } from "~/ui/primitives/radio-group";

import { classifyRichActionError, type ClassifiedRichActionError } from "./richActionErrors";
import {
  buildChoiceActionSubmission,
  defaultCreateActionIds,
  executeRichServerAction,
  isBlockingRichActionError,
  resolveInitialChoiceOptionIds,
  toggleChoiceOptionId,
  type RichServerActionHandler,
} from "./richActionState";
import { RichActionErrorBanner } from "./RichFormFieldRow";
import "./rich-actions.css";

export interface RichOptionCompareCardProps {
  readonly component: RichOptionCompareComponent;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly viewInvalidatedReason?: RichViewInvalidationReason | null | undefined;
  readonly persistedReceipt?: RichViewActionReceipt | null | undefined;
  readonly persistedSelection?: ReadonlyArray<string> | null | undefined;
  readonly initialSubmitting?: boolean | undefined;
  readonly initialError?: unknown;
  readonly createIds?:
    | (() => { readonly actionId: RichActionId; readonly requestId: RequestId })
    | undefined;
  readonly onSubmitAction?: RichServerActionHandler | undefined;
  readonly onContinueWithSelection?:
    | ((
        envelope: Extract<
          RichViewServerActionEnvelope,
          { readonly actionKind: "continue_with_selection" }
        >,
      ) => void)
    | undefined;
  readonly onReloadView?: (() => void) | undefined;
  readonly className?: string | undefined;
}

function buildKeyedPoints(
  points: ReadonlyArray<string>,
): ReadonlyArray<{ readonly point: string; readonly pointKey: string }> {
  const counts = new Map<string, number>();
  return points.map((point) => {
    const seen = (counts.get(point) ?? 0) + 1;
    counts.set(point, seen);
    return { point, pointKey: seen === 1 ? point : `${point}#${seen}` };
  });
}

function resolveSelectedOptionLabel(
  component: RichOptionCompareComponent,
  selectedOptionIds: ReadonlyArray<string>,
  persistedReceipt: RichViewActionReceipt | null | undefined,
): string {
  const selectedId = selectedOptionIds[0];
  if (selectedId !== undefined) {
    const match = component.options.find((option) => option.optionId === selectedId);
    if (match !== undefined) return match.label;
  }
  return persistedReceipt?.continuation?.selectedLabels[0] ?? "";
}

function OptionCompareGrid({
  component,
  groupLabelId,
  selectedOptionIds,
  disabled,
  onSelect,
}: {
  readonly component: RichOptionCompareComponent;
  readonly groupLabelId: string;
  readonly selectedOptionIds: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onSelect: (optionId: string) => void;
}) {
  return (
    <RadioGroup
      aria-labelledby={groupLabelId}
      data-slot="rich-option-compare-grid"
      disabled={disabled}
      onValueChange={(nextValue) => {
        if (typeof nextValue === "string") onSelect(nextValue);
      }}
      value={selectedOptionIds[0] ?? ""}
    >
      {component.options.map((option) => {
        const isSelected = selectedOptionIds[0] === option.optionId;
        const optionDisabled = disabled || option.disabled === true;
        const keyedPoints =
          option.points !== undefined && option.points.length > 0
            ? buildKeyedPoints(option.points)
            : [];

        return (
          <label
            data-disabled={optionDisabled ? "true" : undefined}
            data-selected={isSelected ? "true" : undefined}
            data-slot="rich-option-tile"
            key={option.optionId}
          >
            <div data-slot="rich-option-tile-header">
              <div data-slot="rich-option-tile-heading">
                <span data-slot="rich-option-tile-label">{option.label}</span>
                {option.badge !== undefined && (
                  <span data-slot="rich-option-tile-badge">{option.badge}</span>
                )}
              </div>
              <span data-slot="rich-option-tile-radio">
                <Radio disabled={optionDisabled} value={option.optionId} />
              </span>
            </div>

            {option.summary !== undefined && (
              <p data-slot="rich-option-tile-summary">{option.summary}</p>
            )}

            {keyedPoints.length > 0 && (
              <ul data-slot="rich-option-tile-points">
                {keyedPoints.map(({ point, pointKey }) => (
                  <li data-slot="rich-option-tile-point" key={pointKey}>
                    <span aria-hidden="true" data-slot="rich-option-point-dot">
                      •
                    </span>
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            )}
          </label>
        );
      })}
    </RadioGroup>
  );
}

export function RichOptionCompareCard({
  component,
  viewId,
  sourceVersion,
  viewInvalidatedReason,
  persistedReceipt,
  persistedSelection,
  initialSubmitting = false,
  initialError,
  createIds = defaultCreateActionIds,
  onSubmitAction,
  onContinueWithSelection,
  onReloadView,
  className,
}: RichOptionCompareCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const reducedMotion = useReducedMotion() === true;
  const groupLabelId = useId();
  const detailsId = `${groupLabelId}-details`;
  const [draftOptionIds, setSelectedOptionIds] = useState<ReadonlyArray<string>>(() =>
    resolveInitialChoiceOptionIds(component, persistedSelection),
  );
  const [submitting, setSubmitting] = useState(initialSubmitting);
  const [submittedKind, setSubmittedKind] = useState<RichServerActionKind | null>(
    () => persistedReceipt?.actionKind ?? null,
  );
  const [receiptExpanded, setReceiptExpanded] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<ClassifiedRichActionError | null>(() => {
    if (viewInvalidatedReason !== undefined && viewInvalidatedReason !== null) {
      return classifyRichActionError(
        { _tag: "view_invalidated", viewId, reason: viewInvalidatedReason },
        messages,
      );
    }
    return initialError !== undefined ? classifyRichActionError(initialError, messages) : null;
  });

  const inFlightRef = useRef(false);
  const pendingActionRef = useRef<{ signature: string; actionId: RichActionId } | null>(null);
  const shownKind = persistedReceipt?.actionKind ?? submittedKind;
  const selectedOptionIds =
    persistedReceipt == null
      ? draftOptionIds
      : (persistedReceipt.continuation?.selectedOptionIds ??
        persistedReceipt.submittedSelection ??
        persistedSelection ??
        []);
  const isCommitted = shownKind !== null;
  const allowContinue = component.allowContinue !== false;
  const primaryActionKind: "choice_submit" | "continue_with_selection" = allowContinue
    ? "continue_with_selection"
    : "choice_submit";
  const continuationDispatch = persistedReceipt?.continuationDispatch;
  const canRetryContinuation =
    continuationDispatch === "failed" || continuationDispatch === "not_sent";
  const hasBlockingError = isBlockingRichActionError(serverError);
  const controlsDisabled = submitting || isCommitted || hasBlockingError;

  const handleSelect = (optionId: string) => {
    if (controlsDisabled) return;
    setSelectedOptionIds((current) => toggleChoiceOptionId(component, current, optionId));
    setValidationError(null);
    if (serverError?.canRetryWithCurrentInput) {
      setServerError(null);
    }
  };

  const handleConfirm = async () => {
    if (
      !onSubmitAction ||
      inFlightRef.current ||
      submitting ||
      hasBlockingError ||
      (isCommitted && !canRetryContinuation)
    )
      return;

    const signature = JSON.stringify([
      primaryActionKind,
      component.componentId,
      sourceVersion,
      selectedOptionIds,
    ]);
    const generated = createIds();
    const actionId =
      pendingActionRef.current?.signature === signature
        ? pendingActionRef.current.actionId
        : generated.actionId;
    pendingActionRef.current = { signature, actionId };

    const built = buildChoiceActionSubmission({
      actionKind: primaryActionKind,
      actionId,
      requestId: generated.requestId,
      viewId,
      sourceVersion,
      component,
      selectedOptionIds,
      resolve: messages,
    });
    if (!built.ok) {
      setValidationError(built.message);
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    setValidationError(null);
    setServerError(null);

    const result = await executeRichServerAction({
      submission: built.submission,
      isInFlight: false,
      submitAction: onSubmitAction,
      resolve: messages,
    });

    inFlightRef.current = false;
    setSubmitting(false);

    if (result.status === "committed") {
      pendingActionRef.current = null;
      setSubmittedKind(primaryActionKind);
      if (
        primaryActionKind === "continue_with_selection" &&
        built.submission.envelope.actionKind === "continue_with_selection"
      ) {
        onContinueWithSelection?.(built.submission.envelope);
      }
      return;
    }

    if (result.status === "error") {
      if (!result.classified.canRetryWithCurrentInput) {
        pendingActionRef.current = null;
      }
      setServerError(result.classified);
    }
  };

  const submitState = isCommitted
    ? "submitted"
    : submitting
      ? "submitting"
      : serverError !== null
        ? "error"
        : "idle";
  const activeHeading = component.title ?? gt("Compare options");
  const receiptHeading = component.title ?? gt("Selected option");
  const selectedLabel = resolveSelectedOptionLabel(component, selectedOptionIds, persistedReceipt);
  const morphTransition = reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION;

  return (
    <section
      aria-labelledby={groupLabelId}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="option_compare"
      data-expanded={isCommitted ? (receiptExpanded ? "true" : "false") : undefined}
      data-slot="rich-option-compare-card"
      data-source-version={String(sourceVersion)}
      data-submit-state={submitState}
    >
      <AnimatePresence initial={false} mode="wait">
        {isCommitted ? (
          <motion.div
            animate={{ opacity: 1, y: 0 }}
            data-slot="rich-fold-stage"
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -3 }}
            initial={reducedMotion ? false : { opacity: 0, y: -3 }}
            key="receipt"
            layout={reducedMotion ? false : "position"}
            transition={morphTransition}
          >
            <div data-receipt-scope="confirmed-input" data-slot="rich-interactive-receipt">
              <div data-slot="rich-receipt-main">
                <CheckCircle aria-hidden data-slot="rich-receipt-icon" size={15} weight="fill" />
                <span data-slot="rich-receipt-title" id={groupLabelId}>
                  {receiptHeading}
                </span>
                {selectedLabel.length > 0 && (
                  <>
                    <span aria-hidden="true" data-slot="rich-receipt-sep">
                      ·
                    </span>
                    <span data-slot="rich-receipt-summary">{selectedLabel}</span>
                  </>
                )}
                <span aria-hidden="true" data-slot="rich-receipt-sep">
                  ·
                </span>
                <span data-slot="rich-interactive-status" data-status="committed">
                  {shownKind === "continue_with_selection" ? (
                    continuationDispatch === "queued" ? (
                      <T>Queued</T>
                    ) : canRetryContinuation ? (
                      <T>Failed</T>
                    ) : (
                      <T>Continued with selection</T>
                    )
                  ) : (
                    <T>Selection saved</T>
                  )}
                </span>
              </div>
              <div data-slot="rich-receipt-actions">
                {allowContinue && canRetryContinuation && (
                  <Button
                    data-slot="rich-option-retry"
                    disabled={onSubmitAction === undefined || submitting || hasBlockingError}
                    onClick={() => void handleConfirm()}
                    size="xs"
                    variant="secondary"
                  >
                    <T>Retry</T>
                  </Button>
                )}
                <Button
                  aria-controls={detailsId}
                  aria-expanded={receiptExpanded}
                  aria-label={receiptExpanded ? gt("Hide details") : gt("Show details")}
                  data-slot="rich-receipt-toggle"
                  onClick={() => setReceiptExpanded((previous) => !previous)}
                  size="icon-xs"
                  variant="ghost-muted"
                >
                  <CaretDown
                    aria-hidden
                    data-expanded={receiptExpanded ? "true" : undefined}
                    data-slot="rich-receipt-caret"
                    size={13}
                  />
                </Button>
              </div>
            </div>

            {serverError !== null && (
              <RichActionErrorBanner classified={serverError} onReloadView={onReloadView} />
            )}

            <RevealDisclosure id={detailsId} open={receiptExpanded}>
              <div data-slot="rich-receipt-details">
                <OptionCompareGrid
                  component={component}
                  disabled
                  groupLabelId={groupLabelId}
                  onSelect={handleSelect}
                  selectedOptionIds={selectedOptionIds}
                />
              </div>
            </RevealDisclosure>
          </motion.div>
        ) : (
          <motion.div
            animate={{ opacity: 1, y: 0 }}
            data-slot="rich-fold-stage"
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -3 }}
            initial={reducedMotion ? false : { opacity: 0, y: 3 }}
            key="active"
            layout={reducedMotion ? false : "position"}
            transition={morphTransition}
          >
            <div data-slot="rich-interactive-header">
              <div data-slot="rich-interactive-heading">
                <h4 data-slot="rich-interactive-title" id={groupLabelId}>
                  {activeHeading}
                </h4>
                {component.prompt !== undefined && (
                  <p data-slot="rich-interactive-prompt">{component.prompt}</p>
                )}
              </div>
            </div>

            <OptionCompareGrid
              component={component}
              disabled={controlsDisabled}
              groupLabelId={groupLabelId}
              onSelect={handleSelect}
              selectedOptionIds={selectedOptionIds}
            />

            {validationError !== null && (
              <p data-slot="rich-form-field-error" role="alert">
                {validationError}
              </p>
            )}

            {serverError !== null && (
              <RichActionErrorBanner classified={serverError} onReloadView={onReloadView} />
            )}

            <div data-slot="rich-interactive-footer">
              <Button
                data-slot="rich-option-compare-submit"
                disabled={onSubmitAction === undefined || controlsDisabled}
                onClick={() => void handleConfirm()}
                size="sm"
                variant="default"
              >
                {submitting ? (
                  <>
                    <Spinner size="xs" />
                    <T>Submitting…</T>
                  </>
                ) : (
                  (component.submitLabel ??
                  (allowContinue ? gt("Select and continue") : gt("Confirm option")))
                )}
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
