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
import { useId, useRef, useState } from "react";

import { cn } from "~/ui/cn";
import { CheckCircle, PaperPlaneTilt } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Badge } from "~/ui/primitives/badge";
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
  const groupLabelId = useId();
  const [selectedOptionIds, setSelectedOptionIds] = useState<ReadonlyArray<string>>(() =>
    resolveInitialChoiceOptionIds(
      component,
      persistedReceipt?.continuation?.selectedOptionIds ?? persistedSelection,
    ),
  );
  const [submitting, setSubmitting] = useState(initialSubmitting);
  const [submittedKind, setSubmittedKind] = useState<RichServerActionKind | null>(
    () => persistedReceipt?.actionKind ?? null,
  );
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
  const isCommitted = submittedKind !== null;
  const controlsDisabled = submitting || isCommitted || isBlockingRichActionError(serverError);

  const handleToggle = (optionId: string) => {
    if (controlsDisabled) return;
    setSelectedOptionIds((current) => toggleChoiceOptionId(component, current, optionId));
    setValidationError(null);
    if (serverError?.canRetryWithCurrentInput) {
      setServerError(null);
    }
  };

  const handleAction = async (actionKind: "choice_submit" | "continue_with_selection") => {
    if (inFlightRef.current || controlsDisabled) return;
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

  return (
    <section
      aria-labelledby={groupLabelId}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="choice_checklist"
      data-slot="rich-interactive-card"
      data-submit-state={submitState}
    >
      <div data-slot="rich-interactive-header">
        <div data-slot="rich-interactive-heading">
          <h4 data-slot="rich-interactive-title" id={groupLabelId}>
            {component.title ?? gt("Choose an option")}
          </h4>
          {component.prompt !== undefined && (
            <p data-slot="rich-interactive-prompt">{component.prompt}</p>
          )}
        </div>
        <span data-slot="rich-interactive-meta">
          <Badge size="sm" variant="outline">
            {gt("v{version}", { version: sourceVersion })}
          </Badge>
        </span>
      </div>

      {component.selectionMode === "single" ? (
        <RadioGroup
          aria-labelledby={groupLabelId}
          data-slot="rich-choice-options"
          disabled={controlsDisabled}
          onValueChange={(nextValue) => {
            if (typeof nextValue === "string") handleToggle(nextValue);
          }}
          value={selectedOptionIds[0] ?? ""}
        >
          {component.options.map((option) => {
            const isSelected = selectedOptionIds.includes(option.optionId);
            const optionDisabled = controlsDisabled || option.disabled === true;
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
      ) : (
        <div aria-labelledby={groupLabelId} data-slot="rich-choice-options" role="group">
          {component.options.map((option) => {
            const isSelected = selectedOptionIds.includes(option.optionId);
            const optionDisabled = controlsDisabled || option.disabled === true;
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
                    onCheckedChange={() => handleToggle(option.optionId)}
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
      )}

      {validationError !== null && (
        <p data-slot="rich-form-field-error" role="alert">
          {validationError}
        </p>
      )}

      {serverError !== null && (
        <RichActionErrorBanner classified={serverError} onReloadView={onReloadView} />
      )}

      <div data-slot="rich-interactive-footer">
        {isCommitted && (
          <span data-slot="rich-interactive-status" data-status="committed">
            <CheckCircle aria-hidden size={14} />
            {submittedKind === "continue_with_selection" ? (
              <T>Continued with selection</T>
            ) : (
              <T>Selection saved</T>
            )}
          </span>
        )}
        {submitting && (
          <span data-slot="rich-interactive-status" data-status="submitting">
            <Spinner size="xs" />
            <T>Submitting…</T>
          </span>
        )}
        <Button
          data-slot="rich-choice-submit"
          disabled={controlsDisabled}
          onClick={() => void handleAction("choice_submit")}
          size="sm"
          variant={component.allowContinue !== false ? "outline" : "default"}
        >
          {component.submitLabel ?? gt("Save selection")}
        </Button>
        {component.allowContinue !== false && (
          <Button
            data-slot="rich-choice-continue"
            disabled={controlsDisabled}
            onClick={() => void handleAction("continue_with_selection")}
            size="sm"
            variant="default"
          >
            <PaperPlaneTilt aria-hidden />
            <T>Continue with this selection</T>
          </Button>
        )}
      </div>
    </section>
  );
}
