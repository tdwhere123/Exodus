import {
  displayableSubmittedFormValues,
  type RichActionId,
  type RichFormComponent,
  type RichFormField,
  type RichFormFieldValue,
  type RichViewActionReceipt,
  type RichViewId,
  type RichViewInvalidationReason,
} from "@exodus/contracts/content";
import type { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { msg, T, useGT, useMessages } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, useLayoutEffect, useRef, useState } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/ui/cn";
import { CaretDown, CheckCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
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
  readonly defaultDetailsOpen?: boolean | undefined;
  readonly initialSubmitting?: boolean | undefined;
  readonly initialError?: unknown;
  readonly createIds?:
    | (() => { readonly actionId: RichActionId; readonly requestId: RequestId })
    | undefined;
  readonly onSubmitAction?: RichServerActionHandler | undefined;
  readonly onReloadView?: (() => void) | undefined;
  readonly className?: string | undefined;
}

type InterruptedSubmission = {
  readonly values: Readonly<Record<string, RichFormFieldValue>>;
  readonly rawNumberInputs: Readonly<Record<string, string>>;
  readonly signature: string;
  readonly actionId: RichActionId;
};

const interruptedSubmissions = new Map<
  string,
  { readonly submission: InterruptedSubmission; readonly expiry: ReturnType<typeof setTimeout> }
>();

function forgetInterruptedSubmission(key: string) {
  const previous = interruptedSubmissions.get(key);
  if (previous) clearTimeout(previous.expiry);
  interruptedSubmissions.delete(key);
}

// Only retain an attempted submission in this page's memory during a short reconnection.
// The key includes the server-assigned view and exact revision. Rendering still requires replay.
function retainInterruptedSubmission(key: string, submission: InterruptedSubmission) {
  forgetInterruptedSubmission(key);
  if (interruptedSubmissions.size >= 16) {
    const oldest = interruptedSubmissions.keys().next().value;
    if (oldest !== undefined) forgetInterruptedSubmission(oldest);
  }
  interruptedSubmissions.set(key, {
    submission,
    expiry: setTimeout(() => interruptedSubmissions.delete(key), 5 * 60_000),
  });
}

function summarizeSubmittedFormValues(
  component: RichFormComponent,
  values: Readonly<Record<string, RichFormFieldValue>>,
  resolve: MessageResolver,
): string {
  const entries: string[] = [];
  for (const field of component.fields) {
    const raw = values[field.name];
    if (raw === undefined || raw === null) continue;
    switch (field.fieldKind) {
      case "text": {
        if (typeof raw !== "string") break;
        const trimmed = raw.trim();
        if (trimmed.length === 0) break;
        const shortText = trimmed.length > 28 ? `${trimmed.slice(0, 27)}…` : trimmed;
        entries.push(`${field.label}: ${shortText}`);
        break;
      }
      case "number":
      case "range": {
        if (typeof raw === "number" && Number.isFinite(raw)) {
          entries.push(`${field.label}: ${raw}`);
        }
        break;
      }
      case "select": {
        if (typeof raw !== "string" || raw.length === 0) break;
        const optionLabel = field.options.find((option) => option.value === raw)?.label ?? raw;
        entries.push(`${field.label}: ${optionLabel}`);
        break;
      }
      case "toggle": {
        if (typeof raw === "boolean") {
          entries.push(`${field.label}: ${raw ? resolve(msg("Yes")) : resolve(msg("No"))}`);
        }
        break;
      }
    }
  }
  if (entries.length <= 2) return entries.join(" · ");
  return `${entries.slice(0, 2).join(" · ")} +${entries.length - 2}`;
}

function richFormInputId(formId: string, index: number): string {
  return `${formId}-field-${index}`;
}

export function RichFormCard({
  component,
  viewId,
  sourceVersion,
  viewInvalidatedReason,
  persistedReceipt,
  persistedValues,
  defaultDetailsOpen = false,
  initialSubmitting = false,
  initialError,
  createIds = defaultCreateActionIds,
  onSubmitAction,
  onReloadView,
  className,
}: RichFormCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const reducedMotion = useReducedMotion() === true;
  const formId = useId();
  const detailsId = `${formId}-details`;
  const submissionKey = JSON.stringify([viewId, component.componentId, sourceVersion]);
  const [interrupted] = useState(() =>
    persistedReceipt != null || viewInvalidatedReason != null
      ? undefined
      : interruptedSubmissions.get(submissionKey)?.submission,
  );
  const [values, setValues] = useState<Readonly<Record<string, RichFormFieldValue>>>(
    () => interrupted?.values ?? resolveInitialFormValues(component, persistedValues),
  );
  const [rawNumberInputs, setRawNumberInputs] = useState<Readonly<Record<string, string>>>(
    () =>
      interrupted?.rawNumberInputs ??
      buildInitialRawNumberInputs(component, resolveInitialFormValues(component, persistedValues)),
  );
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [submitting, setSubmitting] = useState(initialSubmitting);
  const [submitted, setSubmitted] = useState(() => persistedReceipt != null);
  const [receiptExpanded, setReceiptExpanded] = useState(defaultDetailsOpen);
  const [serverError, setServerError] = useState<ClassifiedRichActionError | null>(() => {
    if (viewInvalidatedReason !== undefined && viewInvalidatedReason !== null) {
      return classifyRichActionError(
        { _tag: "view_invalidated", viewId, reason: viewInvalidatedReason },
        messages,
      );
    }
    if (initialError !== undefined) return classifyRichActionError(initialError, messages);
    return interrupted ? classifyRichActionError({ _tag: "unknown_outcome" }, messages) : null;
  });

  const pendingInvalidFocus = useRef<{
    form: HTMLFormElement;
    name: string;
    inputId: string;
  } | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Move DOM focus only after the rejected submit commits its described field errors.
  useLayoutEffect(() => {
    const target = pendingInvalidFocus.current;
    pendingInvalidFocus.current = null;
    if (!target?.form.isConnected || !Object.hasOwn(fieldErrors, target.name)) return;
    const control = target.form.ownerDocument.getElementById(target.inputId);
    if (
      control &&
      target.form.contains(control) &&
      control.getAttribute("aria-invalid") === "true"
    ) {
      control.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      control.focus({ preventScroll: true });
    }
  }, [fieldErrors]);

  const inFlightRef = useRef(false);
  const pendingActionRef = useRef<{ signature: string; actionId: RichActionId } | null>(
    interrupted ?? null,
  );
  const confirmed = persistedReceipt != null || submitted;
  const durableAnswers =
    persistedReceipt?.submittedValues !== undefined
      ? displayableSubmittedFormValues(component.fields, persistedReceipt.submittedValues)
      : persistedReceipt != null && persistedValues != null
        ? displayableSubmittedFormValues(component.fields, persistedValues)
        : null;
  const confirmedAnswers =
    durableAnswers ??
    (persistedReceipt == null && submitted
      ? displayableSubmittedFormValues(component.fields, values)
      : null);
  const controlsDisabled = submitting || confirmed || isBlockingRichActionError(serverError);

  const hasRequiredField = component.fields.some((field) => field.required === true);
  const hasOptionalField = component.fields.some(
    (field) =>
      field.fieldKind !== "toggle" && field.fieldKind !== "range" && field.required !== true,
  );
  const showOptionalHint = hasRequiredField && hasOptionalField;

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
    if (!onSubmitAction || inFlightRef.current || controlsDisabled) return;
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
      const firstInvalidIndex = component.fields.findIndex(({ name }) =>
        Object.hasOwn(built.fieldErrors, name),
      );
      const firstInvalid = component.fields[firstInvalidIndex];
      if (firstInvalid) {
        pendingInvalidFocus.current = {
          form: event.currentTarget,
          name: firstInvalid.name,
          inputId: richFormInputId(formId, firstInvalidIndex),
        };
      }
      setFieldErrors(built.fieldErrors);
      return;
    }

    retainInterruptedSubmission(submissionKey, { values, rawNumberInputs, signature, actionId });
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
      forgetInterruptedSubmission(submissionKey);
      pendingActionRef.current = null;
      setSubmitted(true);
      return;
    }

    if (result.status === "error") {
      if (result.classified.reasonCode !== "unknown_outcome") {
        forgetInterruptedSubmission(submissionKey);
      }
      if (!result.classified.canRetryWithCurrentInput) {
        pendingActionRef.current = null;
      }
      setServerError(result.classified);
    }
  };

  const submitState = confirmed
    ? "submitted"
    : submitting
      ? "submitting"
      : serverError !== null
        ? "error"
        : "idle";
  const cardTitle = component.title ?? gt("Form");
  const valueSummary =
    confirmedAnswers !== null && Object.keys(confirmedAnswers).length > 0
      ? summarizeSubmittedFormValues(component, confirmedAnswers, messages)
      : "";
  const morphTransition = reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION;

  const renderFields = (
    fieldsDisabled: boolean,
    source: Readonly<Record<string, RichFormFieldValue>> = values,
    fields: readonly RichFormField[] = component.fields,
  ) => (
    <div data-slot="rich-form-fields">
      {fields.map((field, index) => (
        <RichFormFieldRow
          disabled={fieldsDisabled}
          field={field}
          fieldError={fieldErrors[field.name]}
          inputId={richFormInputId(formId, index)}
          key={field.name}
          onNumberInputChange={(nextText, nextValue) => {
            setRawNumberInputs((previous) => ({ ...previous, [field.name]: nextText }));
            updateFieldValue(field.name, nextValue);
          }}
          onValueChange={(nextValue) => updateFieldValue(field.name, nextValue)}
          rawNumberInput={
            fieldsDisabled && field.fieldKind === "number" && typeof source[field.name] === "number"
              ? String(source[field.name])
              : (rawNumberInputs[field.name] ?? "")
          }
          showOptional={
            showOptionalHint &&
            field.fieldKind !== "toggle" &&
            field.fieldKind !== "range" &&
            field.required !== true
          }
          value={source[field.name]}
        />
      ))}
    </div>
  );

  return (
    <form
      aria-label={component.title ?? gt("Structured form")}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="form"
      data-expanded={confirmed ? (receiptExpanded ? "true" : "false") : undefined}
      data-slot="rich-interactive-card"
      data-source-version={String(sourceVersion)}
      data-submit-state={submitState}
      noValidate
      onSubmit={(event) => void handleSubmit(event)}
    >
      <AnimatePresence initial={false} mode="wait">
        {confirmed ? (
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
                <span data-slot="rich-receipt-title">{cardTitle}</span>
                {valueSummary.length > 0 && (
                  <>
                    <span aria-hidden="true" data-slot="rich-receipt-sep">
                      ·
                    </span>
                    <span data-ex-tabular="" data-slot="rich-receipt-summary">
                      {valueSummary}
                    </span>
                  </>
                )}
                <span aria-hidden="true" data-slot="rich-receipt-sep">
                  ·
                </span>
                <span data-slot="rich-interactive-status" data-status="committed">
                  <T>Submitted</T>
                </span>
              </div>
              <div data-slot="rich-receipt-actions">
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

            <RevealDisclosure id={detailsId} open={receiptExpanded}>
              <div data-slot="rich-receipt-details">
                {confirmedAnswers !== null && Object.keys(confirmedAnswers).length > 0 ? (
                  renderFields(
                    true,
                    confirmedAnswers,
                    component.fields.filter((field) => field.name in confirmedAnswers),
                  )
                ) : (
                  <p data-slot="rich-receipt-confirmation">
                    <time dateTime={persistedReceipt?.acceptedAt}>
                      {persistedReceipt?.acceptedAt ?? <T>Submitted</T>}
                    </time>
                  </p>
                )}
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
                <h4 data-slot="rich-interactive-title">{cardTitle}</h4>
              </div>
            </div>

            {renderFields(controlsDisabled)}

            {serverError !== null && (
              <RichActionErrorBanner classified={serverError} onReloadView={onReloadView} />
            )}

            <div data-slot="rich-interactive-footer">
              <Button
                data-slot="rich-form-submit"
                disabled={onSubmitAction === undefined || controlsDisabled}
                size="sm"
                type="submit"
                variant="default"
              >
                {submitting ? (
                  <>
                    <Spinner size="xs" />
                    <T>Submitting…</T>
                  </>
                ) : (
                  (component.submitLabel ?? gt("Submit"))
                )}
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </form>
  );
}
