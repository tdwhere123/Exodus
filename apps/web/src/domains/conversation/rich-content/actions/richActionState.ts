import {
  makeChoiceSubmitEnvelope,
  makeContinueWithSelectionEnvelope,
  makeFormSubmitEnvelope,
  makeRichViewCommandEnvelope,
} from "@exodus/client-runtime/content";
import {
  RichActionId,
  isSafeRichUiText,
  type RichChoiceChecklistComponent,
  type RichFormComponent,
  type RichFormFieldValue,
  type RichOptionCompareComponent,
  type RichViewActionCommand,
  type RichViewActionReceipt,
  type RichViewId,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { RequestId, type EntityVersion } from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";

import { matchingActionReceipt } from "../richActionFeedback";
import { randomUUID } from "~/host/identity/clientIds";
import { m, type MessageResolver } from "~/i18n/messages";

import { classifyRichActionError, type ClassifiedRichActionError } from "./richActionErrors";

export interface RichServerActionSubmission {
  readonly requestId: RequestId;
  readonly envelope: RichViewServerActionEnvelope;
  readonly commandEnvelope: CommandEnvelope<typeof RichViewActionCommand>;
}

export type RichServerActionOutcome =
  | { readonly status: "committed"; readonly receipt?: RichViewActionReceipt | undefined }
  | { readonly status: "error"; readonly error: unknown }
  | RichViewActionReceipt
  | void;

export type RichServerActionHandler = (
  submission: RichServerActionSubmission,
) => Promise<RichServerActionOutcome> | RichServerActionOutcome;

export type RichServerActionExecutionResult =
  | { readonly status: "blocked_in_flight" }
  | { readonly status: "committed"; readonly receipt: RichViewActionReceipt }
  | { readonly status: "error"; readonly classified: ClassifiedRichActionError };

export function defaultCreateActionIds(): {
  readonly actionId: RichActionId;
  readonly requestId: RequestId;
} {
  return {
    actionId: RichActionId.make(`act-${randomUUID()}`),
    requestId: RequestId.make(`req-${randomUUID()}`),
  };
}

export function resolveInitialChoiceOptionIds(
  component: RichChoiceChecklistComponent | RichOptionCompareComponent,
  persistedSelection?: ReadonlyArray<string> | null,
): ReadonlyArray<string> {
  if (persistedSelection !== undefined && persistedSelection !== null) {
    return [...persistedSelection];
  }
  return component.options
    .filter((option) => option.selected === true)
    .map((option) => option.optionId);
}

export function toggleChoiceOptionId(
  component: RichChoiceChecklistComponent | RichOptionCompareComponent,
  currentIds: ReadonlyArray<string>,
  optionId: string,
): ReadonlyArray<string> {
  const option = component.options.find((entry) => entry.optionId === optionId);
  if (option === undefined || option.disabled === true) return currentIds;
  if (component.kind === "option_compare" || component.selectionMode === "single") {
    return [optionId];
  }
  if (currentIds.includes(optionId)) {
    return currentIds.filter((id) => id !== optionId);
  }
  if (component.maxSelections !== undefined && currentIds.length >= component.maxSelections) {
    return currentIds;
  }
  return [...currentIds, optionId];
}

const SENSITIVE_FORM_FIELD_NAME = /(password|passcode|secret|token|credential|api[_-]?key)/i;

export function displayableSubmittedFormValues(
  fields: readonly { readonly name: string }[],
  submitted: Readonly<Record<string, RichFormFieldValue>>,
): Readonly<Record<string, RichFormFieldValue>> {
  const allowed = new Set(
    fields
      .filter((field) => !SENSITIVE_FORM_FIELD_NAME.test(field.name))
      .map((field) => field.name),
  );
  const values: Record<string, RichFormFieldValue> = {};
  for (const name of Object.keys(submitted)) {
    if (!allowed.has(name)) continue;
    const value = submitted[name];
    if (value !== undefined) values[name] = value;
  }
  return values;
}

function validateChoiceSelection(
  component: RichChoiceChecklistComponent | RichOptionCompareComponent,
  selectedOptionIds: ReadonlyArray<string>,
):
  | { readonly ok: true; readonly selectedOptionIds: ReadonlyArray<string> }
  | { readonly ok: false } {
  const optionById = new Map(component.options.map((option) => [option.optionId, option]));
  const seen = new Set<string>();
  for (const id of selectedOptionIds) {
    if (seen.has(id)) return { ok: false };
    const option = optionById.get(id);
    if (option === undefined || option.disabled === true) return { ok: false };
    seen.add(id);
  }
  const min = component.kind === "option_compare" ? 1 : (component.minSelections ?? 0);
  const max =
    component.kind === "option_compare" || component.selectionMode === "single"
      ? 1
      : (component.maxSelections ?? component.options.length);
  if (selectedOptionIds.length < min || selectedOptionIds.length > max) return { ok: false };
  return { ok: true, selectedOptionIds: [...selectedOptionIds] };
}

export function buildChoiceActionSubmission(input: {
  readonly actionKind: "choice_submit" | "continue_with_selection";
  readonly actionId: RichActionId;
  readonly requestId: RequestId;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly component: RichChoiceChecklistComponent | RichOptionCompareComponent;
  readonly selectedOptionIds: ReadonlyArray<string>;
  readonly note?: string | undefined;
  readonly resolve?: MessageResolver | undefined;
}):
  | { readonly ok: true; readonly submission: RichServerActionSubmission }
  | { readonly ok: false; readonly message: string } {
  const resolve = input.resolve ?? m;
  if (input.actionKind === "continue_with_selection" && input.component.allowContinue === false) {
    return {
      ok: false,
      message: resolve(msg("Continuing with selection is disabled for this card.")),
    };
  }
  const validation = validateChoiceSelection(input.component, input.selectedOptionIds);
  if (!validation.ok) {
    const min =
      input.component.kind === "option_compare" ? 1 : (input.component.minSelections ?? 0);
    const max =
      input.component.kind === "option_compare" || input.component.selectionMode === "single"
        ? 1
        : (input.component.maxSelections ?? input.component.options.length);
    return {
      ok: false,
      message:
        min === max
          ? resolve(
              msg("Select exactly {count, plural, one {{count} option} other {{count} options}}.", {
                count: min,
              }),
            )
          : resolve(msg("Select between {min} and {max} options.", { min, max })),
    };
  }
  const envelope =
    input.actionKind === "continue_with_selection"
      ? makeContinueWithSelectionEnvelope({
          actionId: input.actionId,
          viewId: input.viewId,
          sourceVersion: input.sourceVersion,
          componentId: input.component.componentId,
          selectedOptionIds: validation.selectedOptionIds,
          ...(input.note !== undefined ? { note: input.note } : {}),
        })
      : makeChoiceSubmitEnvelope({
          actionId: input.actionId,
          viewId: input.viewId,
          sourceVersion: input.sourceVersion,
          componentId: input.component.componentId,
          selectedOptionIds: validation.selectedOptionIds,
        });
  return {
    ok: true,
    submission: {
      requestId: input.requestId,
      envelope,
      commandEnvelope: makeRichViewCommandEnvelope({
        requestId: input.requestId,
        envelope,
      }),
    },
  };
}

export function resolveInitialFormValues(
  component: RichFormComponent,
  persistedValues?: Readonly<Record<string, RichFormFieldValue>> | null,
): Readonly<Record<string, RichFormFieldValue>> {
  const initial: Record<string, RichFormFieldValue> = {};
  for (const field of component.fields) {
    if (
      persistedValues !== undefined &&
      persistedValues !== null &&
      field.name in persistedValues
    ) {
      initial[field.name] = persistedValues[field.name]!;
      continue;
    }
    switch (field.fieldKind) {
      case "text":
        initial[field.name] = field.defaultValue ?? "";
        break;
      case "number":
        initial[field.name] = field.defaultValue ?? null;
        break;
      case "toggle":
        initial[field.name] = field.defaultValue ?? false;
        break;
      case "select":
        initial[field.name] = field.defaultValue ?? null;
        break;
      case "range":
        initial[field.name] = field.defaultValue ?? field.min;
        break;
    }
  }
  return initial;
}

export function buildInitialRawNumberInputs(
  component: RichFormComponent,
  values: Readonly<Record<string, RichFormFieldValue>>,
): Readonly<Record<string, string>> {
  const raw: Record<string, string> = {};
  for (const field of component.fields) {
    if (field.fieldKind !== "number") continue;
    const current = values[field.name];
    raw[field.name] =
      typeof current === "number" && Number.isFinite(current) ? String(current) : "";
  }
  return raw;
}

export function validateRichFormClientFields(
  component: RichFormComponent,
  values: Readonly<Record<string, RichFormFieldValue>>,
  rawNumberInputs: Readonly<Record<string, string>> = {},
  resolve: MessageResolver = m,
): { readonly valid: boolean; readonly fieldErrors: Readonly<Record<string, string>> } {
  const fieldErrors: Record<string, string> = {};

  for (const field of component.fields) {
    const raw = values[field.name];
    if (field.fieldKind === "number") {
      const textInput = (rawNumberInputs[field.name] ?? "").trim();
      if (textInput.length > 0 && (typeof raw !== "number" || !Number.isFinite(raw))) {
        fieldErrors[field.name] = resolve(msg("Enter a valid number."));
        continue;
      }
    }
    if (raw === undefined || raw === null) {
      if (field.required) {
        fieldErrors[field.name] = resolve(msg("This field is required."));
      }
      continue;
    }
    switch (field.fieldKind) {
      case "text": {
        if (typeof raw !== "string") {
          fieldErrors[field.name] = resolve(msg("Enter valid text."));
          break;
        }
        if (field.required && raw.trim().length === 0) {
          fieldErrors[field.name] = resolve(msg("This field is required."));
        } else if (!isSafeRichUiText(raw)) {
          fieldErrors[field.name] = resolve(msg("HTML tags or script syntax are not allowed."));
        } else if (field.minLength !== undefined && raw.length < field.minLength) {
          fieldErrors[field.name] = resolve(
            msg("Must be at least {min} characters.", { min: field.minLength }),
          );
        } else if (field.maxLength !== undefined && raw.length > field.maxLength) {
          fieldErrors[field.name] = resolve(
            msg("Must be {max} characters or fewer.", { max: field.maxLength }),
          );
        }
        break;
      }
      case "number": {
        if (typeof raw !== "number" || !Number.isFinite(raw)) {
          fieldErrors[field.name] = resolve(msg("Enter a valid number."));
        } else if (field.min !== undefined && raw < field.min) {
          fieldErrors[field.name] = resolve(msg("Must be at least {min}.", { min: field.min }));
        } else if (field.max !== undefined && raw > field.max) {
          fieldErrors[field.name] = resolve(msg("Must be {max} or less.", { max: field.max }));
        }
        break;
      }
      case "select": {
        if (typeof raw !== "string" || !field.options.some((opt) => opt.value === raw)) {
          fieldErrors[field.name] = resolve(msg("Choose one of the listed options."));
        }
        break;
      }
      case "range": {
        if (
          typeof raw !== "number" ||
          !Number.isFinite(raw) ||
          raw < field.min ||
          raw > field.max
        ) {
          fieldErrors[field.name] = resolve(
            msg("Must be between {min} and {max}.", { min: field.min, max: field.max }),
          );
        }
        break;
      }
      case "toggle":
        if (typeof raw !== "boolean") {
          fieldErrors[field.name] = resolve(msg("Choose on or off."));
        }
        break;
    }
  }

  const fieldNames = new Set(component.fields.map((field) => field.name));
  const hasUnknownField = Object.keys(values).some((key) => !fieldNames.has(key));
  return {
    valid: Object.keys(fieldErrors).length === 0 && !hasUnknownField,
    fieldErrors,
  };
}

export function buildFormActionSubmission(input: {
  readonly actionId: RichActionId;
  readonly requestId: RequestId;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly component: RichFormComponent;
  readonly values: Readonly<Record<string, RichFormFieldValue>>;
  readonly rawNumberInputs?: Readonly<Record<string, string>> | undefined;
  readonly resolve?: MessageResolver | undefined;
}):
  | { readonly ok: true; readonly submission: RichServerActionSubmission }
  | { readonly ok: false; readonly fieldErrors: Readonly<Record<string, string>> } {
  const checked = validateRichFormClientFields(
    input.component,
    input.values,
    input.rawNumberInputs,
    input.resolve,
  );
  if (!checked.valid) {
    return { ok: false, fieldErrors: checked.fieldErrors };
  }
  const normalizedValues: Record<string, RichFormFieldValue> = {};
  for (const field of input.component.fields) {
    const value = input.values[field.name];
    if (value !== undefined) {
      normalizedValues[field.name] = value;
    }
  }
  const envelope = makeFormSubmitEnvelope({
    actionId: input.actionId,
    viewId: input.viewId,
    sourceVersion: input.sourceVersion,
    componentId: input.component.componentId,
    values: normalizedValues,
  });
  return {
    ok: true,
    submission: {
      requestId: input.requestId,
      envelope,
      commandEnvelope: makeRichViewCommandEnvelope({
        requestId: input.requestId,
        envelope,
      }),
    },
  };
}

export function isBlockingRichActionError(error: ClassifiedRichActionError | null): boolean {
  return (
    error !== null &&
    (error.errorClass === "invalidated_or_expired" ||
      error.errorClass === "version_conflict" ||
      error.errorClass === "duplicate" ||
      error.errorClass === "unauthorized")
  );
}

export async function executeRichServerAction(input: {
  readonly submission: RichServerActionSubmission;
  readonly isInFlight: boolean;
  readonly submitAction?: RichServerActionHandler | undefined;
  readonly resolve?: MessageResolver | undefined;
}): Promise<RichServerActionExecutionResult> {
  if (input.isInFlight) {
    return { status: "blocked_in_flight" };
  }
  try {
    const outcome = input.submitAction ? await input.submitAction(input.submission) : undefined;
    if (outcome !== undefined && outcome.status === "error") {
      return {
        status: "error",
        classified: classifyRichActionError(outcome.error, input.resolve),
      };
    }
    const receipt = matchingActionReceipt(
      outcome !== undefined && "actionId" in outcome ? outcome : outcome?.receipt,
      input.submission.envelope,
    );
    if (!receipt)
      return {
        status: "error",
        classified: classifyRichActionError({ _tag: "unknown_outcome" }, input.resolve),
      };
    return { status: "committed", receipt };
  } catch (error) {
    return {
      status: "error",
      classified: classifyRichActionError(error, input.resolve),
    };
  }
}
