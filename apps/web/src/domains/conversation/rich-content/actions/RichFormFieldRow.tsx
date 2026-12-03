import type {
  RichFormField,
  RichFormFieldValue,
  RichFormRangeField,
} from "@exodus/contracts/content";
import { T, useGT } from "gt-react";
import type { CSSProperties } from "react";

import { ArrowClockwise, Clock, Info, Lock, Warning, WarningCircle } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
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

import type { ClassifiedRichActionError } from "./richActionErrors";

export function RichActionErrorBanner({
  classified,
  onReloadView,
}: {
  readonly classified: ClassifiedRichActionError;
  readonly onReloadView?: (() => void) | undefined;
}) {
  const gt = useGT();
  const tone =
    classified.errorClass === "unauthorized" || classified.errorClass === "invalid_action"
      ? "error"
      : classified.errorClass === "duplicate"
        ? "info"
        : "warning";

  return (
    <div
      data-error-class={classified.errorClass}
      data-recovery-hint={classified.recoveryHint}
      data-slot="rich-action-error"
      data-tone={tone}
      role="alert"
    >
      <div data-slot="rich-action-error-main">
        <span aria-hidden="true" data-slot="rich-action-error-icon">
          {classified.errorClass === "unauthorized" ? (
            <Lock aria-hidden size={15} />
          ) : classified.errorClass === "invalidated_or_expired" ? (
            <Clock aria-hidden size={15} />
          ) : classified.errorClass === "version_conflict" ? (
            <Warning aria-hidden size={15} />
          ) : classified.errorClass === "duplicate" ? (
            <Info aria-hidden size={15} />
          ) : (
            <WarningCircle aria-hidden size={15} />
          )}
        </span>
        <div data-slot="rich-action-error-body">
          <div data-slot="rich-action-error-title">{classified.title}</div>
          <div data-slot="rich-action-error-description">{classified.description}</div>
          <div data-slot="rich-action-error-guidance">{classified.guidance}</div>
        </div>
      </div>
      {classified.shouldReloadView && onReloadView !== undefined && (
        <Button onClick={onReloadView} size="xs" variant="secondary">
          <ArrowClockwise aria-hidden />
          {gt("Reload")}
        </Button>
      )}
    </div>
  );
}

function clampRangeFieldValue(
  field: RichFormRangeField,
  value: RichFormFieldValue | undefined,
): number {
  const numericValue = typeof value === "number" && Number.isFinite(value) ? value : field.min;
  return Math.min(field.max, Math.max(field.min, numericValue));
}

function RichFormRangeControl({
  field,
  inputId,
  clampedValue,
  describedBy,
  fieldError,
  disabled,
  onValueChange,
}: {
  readonly field: RichFormRangeField;
  readonly inputId: string;
  readonly clampedValue: number;
  readonly describedBy: string | undefined;
  readonly fieldError: string | undefined;
  readonly disabled: boolean;
  readonly onValueChange: (nextValue: RichFormFieldValue) => void;
}) {
  const span = field.max - field.min;
  const ratio = span > 0 ? (clampedValue - field.min) / span : 0;

  return (
    <div
      data-disabled={disabled ? "true" : undefined}
      data-slot="rich-form-range-track"
      style={{ "--range-ratio": String(ratio) } as CSSProperties}
    >
      <div aria-hidden="true" data-slot="rich-form-range-fill-clip">
        <div data-slot="rich-form-range-fill" />
      </div>
      <div aria-hidden="true" data-slot="rich-form-range-thumb-rail">
        <div data-slot="rich-form-range-thumb" />
      </div>
      <input
        aria-describedby={describedBy}
        aria-invalid={fieldError !== undefined || undefined}
        data-slot="rich-form-range-input"
        disabled={disabled}
        id={inputId}
        max={field.max}
        min={field.min}
        onChange={(event) => onValueChange(Number(event.currentTarget.value))}
        step={field.step ?? "any"}
        type="range"
        value={clampedValue}
      />
    </div>
  );
}

export function RichFormFieldRow({
  field,
  inputId,
  value,
  rawNumberInput,
  fieldError,
  disabled,
  showOptional = false,
  onValueChange,
  onNumberInputChange,
}: {
  readonly field: RichFormField;
  readonly inputId: string;
  readonly value: RichFormFieldValue | undefined;
  readonly rawNumberInput: string;
  readonly fieldError: string | undefined;
  readonly disabled: boolean;
  readonly showOptional?: boolean | undefined;
  readonly onValueChange: (nextValue: RichFormFieldValue) => void;
  readonly onNumberInputChange: (nextText: string, nextValue: RichFormFieldValue) => void;
}) {
  const gt = useGT();
  const labelId = `${inputId}-label`;
  const errorId = `${inputId}-error`;
  const helpId = `${inputId}-help`;
  const describedBy =
    [field.helpText ? helpId : undefined, fieldError ? errorId : undefined]
      .filter(Boolean)
      .join(" ") || undefined;

  const isInlineField =
    field.fieldKind === "toggle" || field.fieldKind === "number" || field.fieldKind === "select";

  if (isInlineField) {
    return (
      <div data-field-kind={field.fieldKind} data-layout="inline" data-slot="rich-form-field">
        <div data-slot="rich-form-inline-row">
          <div data-slot="rich-form-label-group">
            <label data-slot="rich-form-field-label" htmlFor={inputId} id={labelId}>
              <span>{field.label}</span>
              {showOptional && !field.required && field.fieldKind !== "toggle" && (
                <span data-slot="rich-form-optional-mark">
                  <T>(optional)</T>
                </span>
              )}
            </label>
            {field.helpText !== undefined && (
              <p data-slot="rich-form-help" id={helpId}>
                {field.helpText}
              </p>
            )}
          </div>

          <div data-control-kind={field.fieldKind} data-slot="rich-form-inline-control">
            {field.fieldKind === "toggle" && (
              <Switch
                aria-describedby={describedBy}
                checked={Boolean(value)}
                disabled={disabled}
                id={inputId}
                onCheckedChange={onValueChange}
                size="sm"
              />
            )}

            {field.fieldKind === "number" && (
              <Input
                aria-describedby={describedBy}
                aria-invalid={fieldError !== undefined || undefined}
                aria-required={field.required || undefined}
                disabled={disabled}
                font="mono"
                id={inputId}
                max={field.max}
                min={field.min}
                onChange={(event) => {
                  const nextText = event.currentTarget.value;
                  const trimmed = nextText.trim();
                  if (trimmed.length === 0) {
                    onNumberInputChange(nextText, null);
                    return;
                  }
                  const parsed = Number(trimmed);
                  onNumberInputChange(nextText, Number.isFinite(parsed) ? parsed : null);
                }}
                size="sm"
                step={field.step}
                type="number"
                value={rawNumberInput}
              />
            )}

            {field.fieldKind === "select" && (
              <Select
                disabled={disabled}
                onValueChange={(next) => {
                  if (typeof next === "string") onValueChange(next);
                }}
                value={typeof value === "string" ? value : null}
              >
                <SelectTrigger
                  aria-describedby={describedBy}
                  aria-invalid={fieldError !== undefined || undefined}
                  aria-labelledby={labelId}
                  aria-required={field.required || undefined}
                  id={inputId}
                  size="sm"
                >
                  <SelectValue placeholder={gt("Select an option...")}>
                    {field.options.find((option) => option.value === value)?.label ?? null}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {field.options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            )}
          </div>
        </div>

        {fieldError !== undefined && (
          <p data-slot="rich-form-field-error" id={errorId} role="alert">
            {fieldError}
          </p>
        )}
      </div>
    );
  }

  const clampedRange = field.fieldKind === "range" ? clampRangeFieldValue(field, value) : null;

  return (
    <div data-field-kind={field.fieldKind} data-layout="stacked" data-slot="rich-form-field">
      <div data-slot="rich-form-field-header">
        <label data-slot="rich-form-field-label" htmlFor={inputId} id={labelId}>
          <span>{field.label}</span>
          {showOptional && !field.required && field.fieldKind === "text" && (
            <span data-slot="rich-form-optional-mark">
              <T>(optional)</T>
            </span>
          )}
        </label>
        {clampedRange !== null && (
          <span data-ex-tabular="" data-slot="rich-form-range-value">
            {clampedRange}
          </span>
        )}
      </div>

      {field.fieldKind === "text" &&
        (field.maxLength !== undefined && field.maxLength > 200 ? (
          <Textarea
            aria-describedby={describedBy}
            aria-invalid={fieldError !== undefined || undefined}
            aria-required={field.required || undefined}
            disabled={disabled}
            id={inputId}
            onChange={(event) => onValueChange(event.currentTarget.value)}
            placeholder={field.placeholder}
            rows={3}
            value={typeof value === "string" ? value : ""}
          />
        ) : (
          <Input
            aria-describedby={describedBy}
            aria-invalid={fieldError !== undefined || undefined}
            aria-required={field.required || undefined}
            disabled={disabled}
            id={inputId}
            onChange={(event) => onValueChange(event.currentTarget.value)}
            placeholder={field.placeholder}
            value={typeof value === "string" ? value : ""}
          />
        ))}

      {field.fieldKind === "range" && clampedRange !== null && (
        <RichFormRangeControl
          clampedValue={clampedRange}
          describedBy={describedBy}
          disabled={disabled}
          field={field}
          fieldError={fieldError}
          inputId={inputId}
          onValueChange={onValueChange}
        />
      )}

      {field.helpText !== undefined && (
        <p data-slot="rich-form-help" id={helpId}>
          {field.helpText}
        </p>
      )}
      {fieldError !== undefined && (
        <p data-slot="rich-form-field-error" id={errorId} role="alert">
          {fieldError}
        </p>
      )}
    </div>
  );
}
