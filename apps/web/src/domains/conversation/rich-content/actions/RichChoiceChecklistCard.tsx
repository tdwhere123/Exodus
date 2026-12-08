import type {
  RichActionId,
  RichChoiceChecklistComponent,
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
import { Checkbox } from "~/ui/primitives/checkbox";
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

export interface RichChoiceChecklistCardProps {
  readonly component: RichChoiceChecklistComponent;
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

export function RichChoiceChecklistCard({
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
}: RichChoiceChecklistCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const reducedMotion = useReducedMotion() === true;
  const groupLabelId = useId();
  const detailsId = `${groupLabelId}-details`;
  const allowContinue = component.allowContinue !== false;
  const [draftOptionIds, setSelectedOptionIds] = useState<ReadonlyArray<string>>(() =>
    resolveInitialChoiceOptionIds(
      component,
      persistedReceipt?.continuation?.selectedOptionIds ??
        persistedReceipt?.submittedSelection ??
        persistedSelection,
    ),
  );
  const [submitting, setSubmitting] = useState(initialSubmitting);
  const [submittingKind, setSubmittingKind] = useState<
    "choice_submit" | "continue_with_selection" | null
  >(() =>
    initialSubmitting ? (allowContinue ? "continue_with_selection" : "choice_submit") : null,
  );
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
  const shownKind =
    submittedKind === "continue_with_selection"
      ? submittedKind
      : (persistedReceipt?.actionKind ?? submittedKind);
  const savedOptionIds =
    persistedReceipt?.continuation?.selectedOptionIds ??
    persistedReceipt?.submittedSelection ??
    persistedSelection;
  // Receipts can arrive after this card has mounted. Derive the committed choice
  // from the receipt instead of preserving a draft initialized with defaults.
  const selectedOptionIds = persistedReceipt == null ? draftOptionIds : (savedOptionIds ?? []);
  const isCommitted = shownKind !== null;
  const continuationDispatch = persistedReceipt?.continuationDispatch;
  const canRetryContinuation =
    continuationDispatch === "failed" || continuationDispatch === "not_sent";
  const hasBlockingError = isBlockingRichActionError(serverError);
  const controlsDisabled = submitting || isCommitted || hasBlockingError;

  const handleToggle = (optionId: string) => {
    if (controlsDisabled) return;
    setSelectedOptionIds((current) => toggleChoiceOptionId(component, current, optionId));
    setValidationError(null);
    if (serverError?.canRetryWithCurrentInput) {
      setServerError(null);
    }
  };

  const handleAction = async (actionKind: "choice_submit" | "continue_with_selection") => {
    const canContinueAfterSave =
      actionKind === "continue_with_selection" &&
      allowContinue &&
      (shownKind === "choice_submit" || canRetryContinuation) &&
      (persistedReceipt == null || savedOptionIds != null);
    if (!onSubmitAction || inFlightRef.current || submitting || hasBlockingError) return;
    if (isCommitted && !canContinueAfterSave) return;

    const signature = JSON.stringify([
      actionKind,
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
      actionKind,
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
    setSubmittingKind(actionKind);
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
    setSubmittingKind(null);

    if (result.status === "committed") {
      pendingActionRef.current = null;
      setSubmittedKind(actionKind);
      if (
        actionKind === "continue_with_selection" &&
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
