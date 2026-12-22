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
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { Switch } from "~/ui/primitives/switch";
import { Textarea } from "~/ui/primitives/textarea";

import { classifyRichActionError } from "../actions/richActionErrors";
import type { RichComponentActionFeedback } from "../registry/richContentRegistry";

function SelectFieldControl({
  component,
  inputId,
  rawValue,
  isDisabled,
  invalid,
  describedBy,
  onSetState,
}: {
  readonly component: RichFieldProps;
  readonly inputId: string;
  readonly rawValue: RichPrimitiveStateValue | undefined;
  readonly isDisabled: boolean;
  readonly invalid: boolean;
  readonly describedBy: string | undefined;
  readonly onSetState: (key: string, value: RichPrimitiveStateValue) => void;
}) {
  const gt = useGT();
  const options = component.options ?? [];
  const selectedValue =
    typeof rawValue === "string" && options.some((opt) => opt.value === rawValue) ? rawValue : null;
  const selectedOption =
    selectedValue !== null ? options.find((opt) => opt.value === selectedValue) : undefined;

  return (
    <Select
      value={selectedValue}
      disabled={isDisabled}
      onValueChange={(nextValue) => {
        if (typeof nextValue === "string") onSetState(component.bind, nextValue);
      }}
    >
      <SelectTrigger
        id={inputId}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
      >
        <SelectValue>
          {selectedOption?.label ?? component.placeholder ?? gt("Select an option…")}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="start">
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value}>
            {opt.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ToggleFieldControl({
  kind,
  inputId,
  checked,
  isDisabled,
  describedBy,
  placeholder,
  onChange,
}: {
  readonly kind: "checkbox" | "toggle";
  readonly inputId: string;
  readonly checked: boolean;
  readonly isDisabled: boolean;
  readonly describedBy: string | undefined;
  readonly placeholder: string | undefined;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <div data-slot="rich-toggle-row">
      {kind === "checkbox" ? (
        <Checkbox
          id={inputId}
          checked={checked}
          disabled={isDisabled}
          aria-describedby={describedBy}
          onCheckedChange={(next) => onChange(Boolean(next))}
        />
      ) : (
        <Switch
          id={inputId}
          checked={checked}
          disabled={isDisabled}
          aria-describedby={describedBy}
          onCheckedChange={(next) => onChange(Boolean(next))}
        />
      )}
      {placeholder && (
        <label htmlFor={inputId} data-slot="rich-field-help">
          {placeholder}
        </label>
      )}
    </div>
  );
}

function FieldControl({
  component,
  inputId,
  rawValue,
  isDisabled,
  invalid,
  describedBy,
  onSetState,
}: {
  readonly component: RichFieldProps;
  readonly inputId: string;
  readonly rawValue: RichPrimitiveStateValue | undefined;
  readonly isDisabled: boolean;
  readonly invalid: boolean;
  readonly describedBy: string | undefined;
  readonly onSetState: (key: string, value: RichPrimitiveStateValue) => void;
}) {
  switch (component.fieldType) {
    case "text":
      return (
        <Input
          id={inputId}
          value={typeof rawValue === "string" ? rawValue : ""}
          placeholder={component.placeholder}
          disabled={isDisabled}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onSetState(component.bind, event.currentTarget.value)}
        />
      );
    case "textarea":
      return (
        <Textarea
          id={inputId}
          value={typeof rawValue === "string" ? rawValue : ""}
          placeholder={component.placeholder}
          disabled={isDisabled}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onSetState(component.bind, event.currentTarget.value)}
        />
      );
    case "number":
      return (
        <Input
          id={inputId}
          type="number"
          value={typeof rawValue === "number" ? String(rawValue) : ""}
          min={component.min}
          max={component.max}
          step={component.step}
          placeholder={component.placeholder}
          disabled={isDisabled}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => {
            const val = event.currentTarget.value.trim();
            onSetState(component.bind, val === "" ? null : Number(val));
          }}
        />
      );
    case "range":
      return (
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
      );
    case "select":
      return (
        <SelectFieldControl
          component={component}
          inputId={inputId}
          rawValue={rawValue}
          isDisabled={isDisabled}
          invalid={invalid}
          describedBy={describedBy}
          onSetState={onSetState}
        />
      );
    case "checkbox":
    case "toggle":
      return (
        <ToggleFieldControl
          kind={component.fieldType}
          inputId={inputId}
          checked={Boolean(rawValue)}
          isDisabled={isDisabled}
          describedBy={describedBy}
          placeholder={component.placeholder}
          onChange={(checked) => onSetState(component.bind, checked)}
        />
      );
  }
}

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

      <FieldControl
        component={component}
        inputId={inputId}
        rawValue={rawValue}
        isDisabled={isDisabled}
        invalid={Boolean(validationError)}
        describedBy={describedBy}
        onSetState={onSetState}
      />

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
      data-mode={component.mode}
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
                  {isSelected &&
                    (component.mode === "single" ? (
                      <span data-slot="rich-choice-dot" />
                    ) : (
                      <Check size={11} weight="bold" />
                    ))}
                </span>
                <span data-slot="rich-choice-label">{opt.label}</span>
                {opt.recommended && (
                  <span data-slot="rich-badge" data-tone="accent">
                    {gt("Recommended")}
                  </span>
                )}
                {opt.badge && (
                  <span data-slot="rich-badge" data-tone="neutral">
                    {opt.badge}
                  </span>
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
