import type {
  RichActionId,
  RichFormComponent,
  RichFormFieldValue,
  RichViewActionReceipt,
  RichViewId,
  RichViewInvalidationReason,
} from "@exodus/contracts/content";
import type { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
import { useId, useRef, useState } from "react";

import { cn } from "~/ui/cn";
import { CheckCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";

import { classifyRichActionError, type ClassifiedRichActionError } from "./richActionErrors";
import {
  buildFormActionSubmission,
  buildInitialRawNumberInputs,
  defaultCreateActionIds,
  executeRichServerAction,
  isBlockingRichActionError,
  resolveInitialFormValues,
  type RichServerActionHandler,
} from "./richActionState";
import { RichActionErrorBanner, RichFormFieldRow } from "./RichFormFieldRow";
import "./rich-actions.css";

export interface RichFormCardProps {
  readonly component: RichFormComponent;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly viewInvalidatedReason?: RichViewInvalidationReason | null | undefined;
  readonly persistedReceipt?: RichViewActionReceipt | null | undefined;
  readonly persistedValues?: Readonly<Record<string, RichFormFieldValue>> | null | undefined;
  readonly initialSubmitting?: boolean | undefined;
  readonly initialError?: unknown;
  readonly createIds?:
    | (() => { readonly actionId: RichActionId; readonly requestId: RequestId })
    | undefined;
  readonly onSubmitAction?: RichServerActionHandler | undefined;
  readonly onReloadView?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function RichFormCard({
  component,
  viewId,
  sourceVersion,
  viewInvalidatedReason,
  persistedReceipt,
  persistedValues,
  initialSubmitting = false,
  initialError,
  createIds = defaultCreateActionIds,
  onSubmitAction,
  onReloadView,
  className,
}: RichFormCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const formId = useId();
  const [values, setValues] = useState<Readonly<Record<string, RichFormFieldValue>>>(() =>
    resolveInitialFormValues(component, persistedValues),
  );
  const [rawNumberInputs, setRawNumberInputs] = useState<Readonly<Record<string, string>>>(() =>
    buildInitialRawNumberInputs(component, resolveInitialFormValues(component, persistedValues)),
  );
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [submitting, setSubmitting] = useState(initialSubmitting);
  const [submitted, setSubmitted] = useState(() => persistedReceipt != null);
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
  const controlsDisabled = submitting || submitted || isBlockingRichActionError(serverError);

  const updateFieldValue = (name: string, nextValue: RichFormFieldValue) => {
    setValues((previous) => ({ ...previous, [name]: nextValue }));
    setFieldErrors((previous) => {
      if (!(name in previous)) return previous;
      const copy = { ...previous };
      delete copy[name];
      return copy;
    });
    if (serverError?.canRetryWithCurrentInput) {
      setServerError(null);
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightRef.current || controlsDisabled) return;
    const signature = JSON.stringify([component.componentId, sourceVersion, values]);
    const generated = createIds();
    const actionId =
      pendingActionRef.current?.signature === signature
        ? pendingActionRef.current.actionId
        : generated.actionId;
    pendingActionRef.current = { signature, actionId };

    const built = buildFormActionSubmission({
      actionId,
      requestId: generated.requestId,
      viewId,
      sourceVersion,
      component,
      values,
      rawNumberInputs,
      resolve: messages,
    });
    if (!built.ok) {
      setFieldErrors(built.fieldErrors);
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    setFieldErrors({});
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
      setSubmitted(true);
      return;
    }

    if (result.status === "error") {
      if (!result.classified.canRetryWithCurrentInput) {
        pendingActionRef.current = null;
      }
      setServerError(result.classified);
    }
  };

  const submitState = submitted
    ? "submitted"
    : submitting
      ? "submitting"
      : serverError !== null
        ? "error"
        : "idle";

  return (
    <form
      aria-label={component.title ?? gt("Structured form")}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="form"
      data-slot="rich-interactive-card"
      data-submit-state={submitState}
      noValidate
      onSubmit={(event) => void handleSubmit(event)}
    >
      <div data-slot="rich-interactive-header">
        <div data-slot="rich-interactive-heading">
          <h4 data-slot="rich-interactive-title">{component.title ?? gt("Form")}</h4>
        </div>
        <span data-slot="rich-interactive-meta">
          <Badge size="sm" variant="outline">
            {gt("v{version}", { version: sourceVersion })}
          </Badge>
        </span>
      </div>

      <div data-slot="rich-form-fields">
        {component.fields.map((field) => (
          <RichFormFieldRow
            disabled={controlsDisabled}
            field={field}
            fieldError={fieldErrors[field.name]}
            inputId={`${formId}-${field.name}`}
            key={field.name}
            onNumberInputChange={(nextText, nextValue) => {
              setRawNumberInputs((previous) => ({ ...previous, [field.name]: nextText }));
              updateFieldValue(field.name, nextValue);
            }}
            onValueChange={(nextValue) => updateFieldValue(field.name, nextValue)}
            rawNumberInput={rawNumberInputs[field.name] ?? ""}
            value={values[field.name]}
          />
        ))}
      </div>

      {serverError !== null && (
        <RichActionErrorBanner classified={serverError} onReloadView={onReloadView} />
      )}

      <div data-slot="rich-interactive-footer">
        {submitState === "submitted" && (
          <span data-slot="rich-interactive-status" data-status="committed">
            <CheckCircle aria-hidden size={14} />
            <T>Submitted</T>
          </span>
        )}
        {submitting && (
          <span data-slot="rich-interactive-status" data-status="submitting">
            <Spinner size="xs" />
            <T>Submitting…</T>
          </span>
        )}
        <Button data-slot="rich-form-submit" disabled={controlsDisabled} size="sm" type="submit">
          {component.submitLabel ?? gt("Submit")}
        </Button>
      </div>
    </form>
  );
}
