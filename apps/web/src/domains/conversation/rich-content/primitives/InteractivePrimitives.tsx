import type {
  RichButtonProps,
  RichChoiceProps,
  RichFieldProps,
  RichPrimitiveStateValue,
  RichSubmitActionOptions,
} from "@exodus/contracts/content";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { Check, CheckCircle, Info, WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import { Textarea } from "~/ui/primitives/textarea";

import { classifyRichActionError } from "../actions/richActionErrors";
import type { RichComponentActionFeedback } from "../registry/richContentRegistry";

export function PrimitiveField({
  component,
  stateValues,
  validationError,
  disabled,
  onSetState,
}: {
  readonly component: RichFieldProps;
  readonly stateValues: Readonly<Record<string, RichPrimitiveStateValue>>;
  readonly validationError?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onSetState: (key: string, value: RichPrimitiveStateValue) => void;
}) {
  const inputId = useId();
  const helpId = useId();
  const errorId = useId();
  const describedBy =
    [validationError ? errorId : null, component.helpText ? helpId : null]
      .filter(Boolean)
      .join(" ") || undefined;
  const isDisabled = disabled === true || component.disabled === true;
  const rawValue = stateValues[component.bind] ?? component.defaultValue;

  return (
    <div
      data-slot="rich-field-row"
      data-component-id={component.id}
      data-field-type={component.fieldType}
      data-invalid={validationError ? "true" : undefined}
    >
      <div data-slot="rich-field-label-row">
        <label htmlFor={inputId} data-slot="rich-field-label">
          <span>{component.label}</span>
          {component.required && (
            <span data-slot="rich-field-required" aria-hidden="true">
              *
            </span>
          )}
        </label>
        {component.fieldType === "range" && (
          <span data-slot="rich-field-range-val" data-ex-tabular="">
            {typeof rawValue === "number" ? rawValue : (component.min ?? 0)}
          </span>
        )}
      </div>

      {component.fieldType === "text" && (
        <Input
          id={inputId}
          value={typeof rawValue === "string" ? rawValue : ""}
          placeholder={component.placeholder}
          disabled={isDisabled}
          aria-invalid={validationError ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onSetState(component.bind, event.currentTarget.value)}
        />
      )}

      {component.fieldType === "textarea" && (
        <Textarea
          id={inputId}
          value={typeof rawValue === "string" ? rawValue : ""}
          placeholder={component.placeholder}
          disabled={isDisabled}
          aria-invalid={validationError ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onSetState(component.bind, event.currentTarget.value)}
        />
      )}

      {component.fieldType === "number" && (
        <Input
          id={inputId}
          type="number"
          value={typeof rawValue === "number" ? String(rawValue) : ""}
          min={component.min}
          max={component.max}
          step={component.step}
          placeholder={component.placeholder}
          disabled={isDisabled}
          aria-invalid={validationError ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => {
            const val = event.currentTarget.value.trim();
            onSetState(component.bind, val === "" ? null : Number(val));
          }}
        />
      )}

      {component.fieldType === "range" && (
        <input
          id={inputId}
          type="range"
          data-slot="rich-range-input"
          value={typeof rawValue === "number" ? rawValue : (component.min ?? 0)}
          min={component.min ?? 0}
          max={component.max ?? 100}
          step={component.step ?? 1}
          disabled={isDisabled}
          aria-describedby={describedBy}
          onChange={(event) => onSetState(component.bind, Number(event.currentTarget.value))}
        />
      )}

      {component.fieldType === "select" && (
        <select
          id={inputId}
          data-slot="rich-native-select"
          value={typeof rawValue === "string" ? rawValue : ""}
          disabled={isDisabled}
          aria-invalid={validationError ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onSetState(component.bind, event.currentTarget.value)}
        >
          {(component.options ?? []).map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      )}

      {component.fieldType === "checkbox" && (
        <div data-slot="rich-toggle-row">
          <Checkbox
            id={inputId}
            checked={Boolean(rawValue)}
            disabled={isDisabled}
            aria-describedby={describedBy}
            onCheckedChange={(checked) => onSetState(component.bind, Boolean(checked))}
          />
          {component.placeholder && (
            <label htmlFor={inputId} data-slot="rich-field-help">
              {component.placeholder}
            </label>
          )}
        </div>
      )}

      {component.fieldType === "toggle" && (
        <div data-slot="rich-toggle-row">
          <Switch
            id={inputId}
            checked={Boolean(rawValue)}
            disabled={isDisabled}
            aria-describedby={describedBy}
            onCheckedChange={(checked) => onSetState(component.bind, Boolean(checked))}
          />
          {component.placeholder && (
            <label htmlFor={inputId} data-slot="rich-field-help">
              {component.placeholder}
            </label>
          )}
        </div>
      )}

      {component.helpText && (
        <p id={helpId} data-slot="rich-field-help">
          {component.helpText}
        </p>
      )}
      {validationError && (
        <p id={errorId} role="alert" data-slot="rich-field-error">
          {validationError}
        </p>
      )}
    </div>
  );
}

export function PrimitiveChoice({
  component,
  stateValues,
  validationError,
  disabled,
  onSetState,
}: {
  readonly component: RichChoiceProps;
  readonly stateValues: Readonly<Record<string, RichPrimitiveStateValue>>;
  readonly validationError?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onSetState: (key: string, value: RichPrimitiveStateValue) => void;
}) {
  const gt = useGT();
  const raw = stateValues[component.bind];
  const selectedIds: ReadonlyArray<string> =
    component.mode === "single"
      ? typeof raw === "string" && raw.length > 0
        ? [raw]
        : []
      : Array.isArray(raw)
        ? raw
        : [];
  const selectedSet = new Set(selectedIds);
  const isCompare = component.layout === "compare";

  const handleSelectOption = (optionId: string, optionDisabled?: boolean) => {
    if (disabled || optionDisabled) return;
    if (component.mode === "single") {
      onSetState(component.bind, optionId);
      return;
    }
    if (selectedSet.has(optionId)) {
      onSetState(
        component.bind,
        selectedIds.filter((id) => id !== optionId),
      );
      return;
    }
    if (component.max !== undefined && selectedIds.length >= component.max) return;
    onSetState(component.bind, [...selectedIds, optionId]);
  };

  return (
    <div
      data-slot="rich-choice-group"
      data-component-id={component.id}
      data-layout={isCompare ? "compare" : "list"}
      role={component.mode === "single" ? "radiogroup" : "group"}
      aria-label={component.label ?? component.bind}
    >
      {component.label && <p data-slot="rich-field-label">{component.label}</p>}
      <div data-slot={isCompare ? "rich-compare-grid" : "rich-choice-list"}>
        {component.options.map((opt) => {
          const isSelected = selectedSet.has(opt.optionId);
          const isDisabled = disabled === true || opt.disabled === true;
          return (
            <button
              key={opt.optionId}
              type="button"
              role={component.mode === "single" ? "radio" : "checkbox"}
              aria-checked={isSelected}
              disabled={isDisabled}
              data-slot={isCompare ? "rich-compare-option" : "rich-choice-option"}
              data-option-id={opt.optionId}
              data-selected={isSelected ? "true" : "false"}
              onClick={() => handleSelectOption(opt.optionId, opt.disabled)}
            >
              <div data-slot="rich-choice-head">
                <span data-slot="rich-choice-indicator" aria-hidden="true">
                  {isSelected && <Check size={12} weight="bold" />}
                </span>
                <span data-slot="rich-choice-label">{opt.label}</span>
                {opt.recommended && (
                  <Badge variant="info" size="sm">
                    {gt("Recommended")}
                  </Badge>
                )}
                {opt.badge && (
                  <Badge variant="secondary" size="sm">
                    {opt.badge}
                  </Badge>
                )}
              </div>
              {opt.summary && <p data-slot="rich-choice-summary">{opt.summary}</p>}
              {opt.description && <p data-slot="rich-choice-desc">{opt.description}</p>}
              {opt.points && opt.points.length > 0 && (
                <ul data-slot="rich-choice-points">
                  {opt.points.map((point) => (
                    <li key={`${opt.optionId}:${point}`}>{point}</li>
                  ))}
                </ul>
              )}
            </button>
          );
        })}
      </div>
      {validationError && (
        <p role="alert" data-slot="rich-field-error">
          {validationError}
        </p>
      )}
    </div>
  );
}

export function PrimitiveButton({
  component,
  serverActionAvailable,
  feedback,
  onTrigger,
}: {
  readonly component: RichButtonProps;
  readonly serverActionAvailable: boolean;
  readonly feedback?: RichComponentActionFeedback | undefined;
  readonly onTrigger: (component: RichButtonProps) => void | Promise<void>;
}) {
  const gt = useGT();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const isSubmit = component.action[0] === "@Submit";
  const isSubmitting = feedback?.status === "submitting";
  const committedReceipt = feedback?.status === "committed" ? feedback.receipt : null;
  const errorFeedback = feedback?.status === "error" ? feedback.error : null;
  const submitOpts: RichSubmitActionOptions | undefined = isSubmit
    ? component.action[1]
    : undefined;

  if (committedReceipt !== null) {
    const entries = Object.entries(committedReceipt.submittedValues ?? {});
    return (
      <div data-slot="rich-interactive-receipt" data-component-id={component.id} role="status">
        <div data-slot="rich-receipt-main">
          <CheckCircle size={15} weight="fill" data-slot="rich-receipt-icon" aria-hidden="true" />
          <div data-slot="rich-receipt-body">
            <span data-slot="rich-receipt-title">
              {committedReceipt.actionKind === "continue"
                ? gt("Sent to conversation")
                : gt("Submitted")}
            </span>
            {committedReceipt.continuation?.summaryText && (
              <p data-slot="rich-receipt-summary">{committedReceipt.continuation.summaryText}</p>
            )}
            {detailsOpen && entries.length > 0 && (
              <dl data-slot="rich-receipt-details">
                {entries.map(([key, val]) => (
                  <div key={key} data-slot="rich-receipt-detail-row">
                    <dt>{key}</dt>
                    <dd>{Array.isArray(val) ? val.join(", ") : String(val ?? "-")}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
          {entries.length > 0 && (
            <button
              type="button"
              data-slot="rich-receipt-toggle"
              onClick={() => setDetailsOpen((prev) => !prev)}
            >
              {detailsOpen ? gt("Hide details") : gt("Details")}
            </button>
          )}
        </div>
      </div>
    );
  }

  const classifiedError = errorFeedback ? classifyRichActionError(errorFeedback) : null;
  const variant =
    component.variant === "primary"
      ? "default"
      : component.variant === "ghost"
        ? "ghost"
        : "outline";

  return (
    <div data-slot="rich-button-wrap" data-component-id={component.id}>
      <Button
        type="button"
        variant={variant}
        disabled={
          component.disabled === true || isSubmitting || (isSubmit && !serverActionAvailable)
        }
        title={submitOpts?.confirmText}
        onClick={() => void onTrigger(component)}
      >
        {isSubmitting && <Spinner aria-hidden="true" />}
        <span>{component.label}</span>
      </Button>

      {isSubmit && !serverActionAvailable && (
        <p role="status" data-slot="rich-action-unavailable">
          <Info size={13} aria-hidden="true" />
          <span>{gt("Connect to submit this action.")}</span>
        </p>
      )}

      {classifiedError !== null && (
        <div
          role="alert"
          data-slot="rich-action-error"
          data-tone={classifiedError.errorClass === "version_conflict" ? "warning" : "error"}
        >
          <WarningCircle size={14} aria-hidden="true" />
          <div data-slot="rich-fallback-copy">
            <p data-slot="rich-fallback-title">{classifiedError.title}</p>
            <p data-slot="rich-fallback-detail">
              <T>
                <Var>{classifiedError.description}</Var> <Var>{classifiedError.guidance}</Var>
              </T>
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
