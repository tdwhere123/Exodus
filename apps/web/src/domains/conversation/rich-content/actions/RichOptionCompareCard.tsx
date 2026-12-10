import type { RichOptionCompareComponent, RichViewActionReceipt } from "@exodus/contracts/content";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId } from "react";

import { cn } from "~/ui/cn";
import { CaretDown, CheckCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";
import { Radio, RadioGroup } from "~/ui/primitives/radio-group";

import { useRichChoiceSubmission, type RichChoiceCardProps } from "./useRichChoiceSubmission";
import { RichActionErrorBanner } from "./RichFormFieldRow";
import "../rich-content.css";

export type RichOptionCompareCardProps = RichChoiceCardProps<RichOptionCompareComponent>;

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

export function RichOptionCompareCard(props: RichOptionCompareCardProps) {
  const { component, persistedReceipt, onSubmitAction, onReloadView, sourceVersion, className } =
    props;
  const gt = useGT();
  const reducedMotion = useReducedMotion() === true;
  const groupLabelId = useId();
  const detailsId = `${groupLabelId}-details`;
  const {
    allowContinue,
    submitting,
    receiptExpanded,
    setReceiptExpanded,
    validationError,
    serverError,
    shownKind,
    selectedOptionIds,
    isCommitted,
    continuationDispatch,
    canRetryContinuation,
    hasBlockingError,
    controlsDisabled,
    handleAction,
    submitState,
    handleToggle: handleSelect,
  } = useRichChoiceSubmission(props);
  const handleConfirm = () =>
    handleAction(allowContinue ? "continue_with_selection" : "choice_submit");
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
