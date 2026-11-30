import type { RichFormField, RichFormFieldValue } from "@exodus/contracts/content";
import { useGT } from "gt-react";

import { ArrowClockwise, Clock, Info, Lock, Warning, WarningCircle } from "~/ui/icons";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/ui/layout/alert";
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
  const variant =
    classified.errorClass === "unauthorized" || classified.errorClass === "invalid_action"
      ? "error"
      : classified.errorClass === "duplicate"
        ? "info"
        : "warning";

  return (
    <Alert
      data-error-class={classified.errorClass}
      data-recovery-hint={classified.recoveryHint}
      data-slot="rich-action-error"
      variant={variant}
    >
      {classified.errorClass === "unauthorized" ? (
        <Lock aria-hidden />
      ) : classified.errorClass === "invalidated_or_expired" ? (
        <Clock aria-hidden />
      ) : classified.errorClass === "version_conflict" ? (
        <Warning aria-hidden />
      ) : classified.errorClass === "duplicate" ? (
        <Info aria-hidden />
      ) : (
        <WarningCircle aria-hidden />
      )}
      <AlertTitle>{classified.title}</AlertTitle>
      <AlertDescription>
        <span>{classified.description}</span>
        <span data-slot="rich-action-error-guidance">{classified.guidance}</span>
      </AlertDescription>
      {classified.shouldReloadView && onReloadView !== undefined && (
        <AlertAction>
          <Button onClick={onReloadView} size="xs" variant="outline">
            <ArrowClockwise aria-hidden />
            {gt("Reload")}
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}

export function RichFormFieldRow({
  field,
  inputId,
  value,
  rawNumberInput,
  fieldError,
  disabled,
  onValueChange,
  onNumberInputChange,
}: {
  readonly field: RichFormField;
  readonly inputId: string;
  readonly value: RichFormFieldValue | undefined;
  readonly rawNumberInput: string;
  readonly fieldError: string | undefined;
  readonly disabled: boolean;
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

  if (field.fieldKind === "toggle") {
    return (
      <div data-slot="rich-form-field">
        <div data-slot="rich-form-toggle-row">
          <label data-slot="rich-form-field-label" htmlFor={inputId}>
            <span>{field.label}</span>
          </label>
          <Switch
            aria-describedby={describedBy}
            checked={Boolean(value)}
            disabled={disabled}
            id={inputId}
            onCheckedChange={onValueChange}
            size="sm"
          />
        </div>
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

  return (
    <div data-slot="rich-form-field">
      <div data-slot="rich-form-field-header">
        <label data-slot="rich-form-field-label" htmlFor={inputId} id={labelId}>
          <span>{field.label}</span>
          {field.required && (
            <span aria-hidden="true" data-slot="rich-form-required-mark">
              *
            </span>
          )}
        </label>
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
            id={inputId}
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

      {field.fieldKind === "range" && (
        <div data-slot="rich-form-range-row">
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
            value={typeof value === "number" ? value : field.min}
          />
          <span data-ex-tabular="" data-slot="rich-form-range-value">
            {typeof value === "number" ? value : field.min}
          </span>
        </div>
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
