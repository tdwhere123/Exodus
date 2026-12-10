import type {
  RichChoiceChecklistComponent,
  RichViewActionReceipt,
} from "@exodus/contracts/content";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId } from "react";

import { cn } from "~/ui/cn";
import { CaretDown, CheckCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Radio, RadioGroup } from "~/ui/primitives/radio-group";

import { useRichChoiceSubmission, type RichChoiceCardProps } from "./useRichChoiceSubmission";
import { RichActionErrorBanner } from "./RichFormFieldRow";
import "../rich-content.css";

export type RichChoiceChecklistCardProps = RichChoiceCardProps<RichChoiceChecklistComponent>;

function summarizeSelectedLabels(
  component: RichChoiceChecklistComponent,
  selectedOptionIds: ReadonlyArray<string>,
  persistedReceipt: RichViewActionReceipt | null | undefined,
): string {
  const fromOptions = selectedOptionIds
    .map((id) => component.options.find((option) => option.optionId === id)?.label)
    .filter((label): label is string => label !== undefined && label.length > 0);
  const labels =
    fromOptions.length > 0 ? fromOptions : (persistedReceipt?.continuation?.selectedLabels ?? []);
  if (labels.length <= 2) return labels.join(", ");
  return `${labels.slice(0, 2).join(", ")} +${labels.length - 2}`;
}

function ChoiceOptionList({
  component,
  groupLabelId,
  selectedOptionIds,
  disabled,
  onToggle,
}: {
  readonly component: RichChoiceChecklistComponent;
  readonly groupLabelId: string;
  readonly selectedOptionIds: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onToggle: (optionId: string) => void;
}) {
  if (component.selectionMode === "single") {
    return (
      <RadioGroup
        aria-labelledby={groupLabelId}
        data-slot="rich-choice-options"
        disabled={disabled}
        onValueChange={(nextValue) => {
          if (typeof nextValue === "string") onToggle(nextValue);
        }}
        value={selectedOptionIds[0] ?? ""}
      >
        {component.options.map((option) => {
          const isSelected = selectedOptionIds.includes(option.optionId);
          const optionDisabled = disabled || option.disabled === true;
          return (
            <label
              data-disabled={optionDisabled ? "true" : undefined}
              data-selected={isSelected ? "true" : undefined}
              data-slot="rich-choice-option"
              key={option.optionId}
            >
              <span data-slot="rich-choice-option-control">
                <Radio disabled={optionDisabled} value={option.optionId} />
              </span>
              <span data-slot="rich-choice-option-body">
                <span data-slot="rich-choice-option-label">{option.label}</span>
                {option.description !== undefined && (
                  <span data-slot="rich-choice-option-description">{option.description}</span>
                )}
              </span>
            </label>
          );
        })}
      </RadioGroup>
    );
  }

  return (
    <div aria-labelledby={groupLabelId} data-slot="rich-choice-options" role="group">
      {component.options.map((option) => {
        const isSelected = selectedOptionIds.includes(option.optionId);
        const optionDisabled = disabled || option.disabled === true;
        return (
          <label
            data-disabled={optionDisabled ? "true" : undefined}
            data-selected={isSelected ? "true" : undefined}
            data-slot="rich-choice-option"
            key={option.optionId}
          >
            <span data-slot="rich-choice-option-control">
              <Checkbox
                checked={isSelected}
                disabled={optionDisabled}
                onCheckedChange={() => onToggle(option.optionId)}
              />
            </span>
            <span data-slot="rich-choice-option-body">
              <span data-slot="rich-choice-option-label">{option.label}</span>
              {option.description !== undefined && (
                <span data-slot="rich-choice-option-description">{option.description}</span>
              )}
            </span>
          </label>
        );
      })}
    </div>
  );
}

export function RichChoiceChecklistCard(props: RichChoiceChecklistCardProps) {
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
    savedOptionIds,
    submittingKind,
    handleToggle,
  } = useRichChoiceSubmission(props);
  const cardTitle = component.title ?? gt("Choose an option");
  const selectionSummary = summarizeSelectedLabels(component, selectedOptionIds, persistedReceipt);
  const morphTransition = reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION;
  const saveBusy = submitting && submittingKind === "choice_submit";
  const continueBusy = submitting && submittingKind !== "choice_submit";

  return (
    <section
      aria-labelledby={groupLabelId}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="choice_checklist"
      data-expanded={isCommitted ? (receiptExpanded ? "true" : "false") : undefined}
      data-slot="rich-interactive-card"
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
                  {cardTitle}
                </span>
                {selectionSummary.length > 0 && (
                  <>
                    <span aria-hidden="true" data-slot="rich-receipt-sep">
                      ·
                    </span>
                    <span data-slot="rich-receipt-summary">{selectionSummary}</span>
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
                {allowContinue && (shownKind === "choice_submit" || canRetryContinuation) && (
                  <Button
                    data-slot="rich-choice-continue"
                    disabled={
                      onSubmitAction === undefined ||
                      submitting ||
                      hasBlockingError ||
                      (persistedReceipt != null && savedOptionIds == null)
                    }
                    onClick={() => void handleAction("continue_with_selection")}
                    size="xs"
                    variant="secondary"
                  >
                    {submitting ? (
                      <>
                        <Spinner size="xs" />
                        <T>Submitting…</T>
                      </>
                    ) : (
                      <T>Continue with this selection</T>
                    )}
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

            {serverError !== null && serverError.reasonCode !== "unknown_outcome" && (
              <RichActionErrorBanner classified={serverError} onReloadView={onReloadView} />
            )}

            <RevealDisclosure id={detailsId} open={receiptExpanded}>
              <div data-slot="rich-receipt-details">
                <ChoiceOptionList
                  component={component}
                  disabled
                  groupLabelId={groupLabelId}
                  onToggle={handleToggle}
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
                  {cardTitle}
                </h4>
                {component.prompt !== undefined && (
                  <p data-slot="rich-interactive-prompt">{component.prompt}</p>
                )}
              </div>
            </div>

            <ChoiceOptionList
              component={component}
              disabled={controlsDisabled}
              groupLabelId={groupLabelId}
              onToggle={handleToggle}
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
                data-slot="rich-choice-submit"
                disabled={onSubmitAction === undefined || controlsDisabled}
                onClick={() => void handleAction("choice_submit")}
                size="sm"
                variant={allowContinue ? "ghost-muted" : "default"}
              >
                {saveBusy ? (
                  <>
                    <Spinner size="xs" />
                    <T>Submitting…</T>
                  </>
                ) : (
                  (component.submitLabel ?? gt("Save selection"))
                )}
              </Button>
              {allowContinue && (
                <Button
                  data-slot="rich-choice-continue"
                  disabled={onSubmitAction === undefined || controlsDisabled}
                  onClick={() => void handleAction("continue_with_selection")}
                  size="sm"
                  variant="default"
                >
                  {continueBusy ? (
                    <>
                      <Spinner size="xs" />
                      <T>Submitting…</T>
                    </>
                  ) : (
                    <T>Continue with this selection</T>
                  )}
                </Button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
