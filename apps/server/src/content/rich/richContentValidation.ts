import {
  exceedsRichUiComponentLimit,
  getRichUiComponentSpec,
  isRichUiComponentKind,
  isSafeRichUiText,
  RICH_UI_COMPONENT_KINDS,
  RICH_UI_VIEW_LIMITS,
  RichComponentId,
  RichUiInputComponent,
  SafeRichNonEmptyText,
  type RichActionContinuation,
  type RichChoiceChecklistComponent,
  type RichComponentDegradeReason,
  type RichFormComponent,
  type RichFormFieldValue,
  type RichOptionCompareComponent,
  type RichUiComponentKind,
  type RichUiDegradedComponent,
  type RichUiPersistedComponent,
  type RichViewCreateError,
  type RichViewInvalidationReason,
  type RichViewPermissionDenyReason,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const decodeInputComponentResult = Schema.decodeUnknownResult(RichUiInputComponent, {
  onExcessProperty: "error",
});
const decodeComponentIdResult = Schema.decodeUnknownResult(RichComponentId);
const decodeSafeRichTitle = Schema.decodeUnknownResult(SafeRichNonEmptyText(160));

const DISALLOWED_SAFETY_KEYS: ReadonlySet<string> = new Set([
  "style",
  "styles",
  "css",
  "cssText",
  "class",
  "className",
  "html",
  "jsx",
  "script",
  "dangerouslySetInnerHTML",
  "expression",
  "eval",
]);

const SENSITIVE_RICH_FORM_FIELD_NAME = /(password|passcode|secret|token|credential|api[_-]?key)/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function resolveDegradedComponentId(
  raw: unknown,
  index: number,
  reservedIds: ReadonlySet<string>,
): RichComponentId {
  if (isRecord(raw) && typeof raw.componentId === "string") {
    const decoded = decodeComponentIdResult(raw.componentId);
    if (
      Result.isSuccess(decoded) &&
      isSafeRichUiText(decoded.success) &&
      !reservedIds.has(decoded.success)
    ) {
      return decoded.success;
    }
  }
  const base = `degraded-${index}`;
  if (!reservedIds.has(base)) return RichComponentId.make(base);
  let suffix = 1;
  while (reservedIds.has(`${base}-${suffix}`)) suffix += 1;
  return RichComponentId.make(`${base}-${suffix}`);
}

function resolveOriginalKind(raw: unknown): string | null {
  if (!isRecord(raw) || typeof raw.kind !== "string") return null;
  const trimmed = raw.kind.trim();
  return trimmed.length > 0 && trimmed.length <= 64 && isSafeRichUiText(trimmed) ? trimmed : null;
}

function inspectUnsafePayload(value: unknown, depth = 0): boolean {
  if (depth > RICH_UI_VIEW_LIMITS.maxInspectionDepth) return false;
  if (typeof value === "string") return !isSafeRichUiText(value);
  if (Array.isArray(value)) return value.some((item) => inspectUnsafePayload(item, depth + 1));
  if (isRecord(value)) {
    return Object.entries(value).some(
      ([key, entry]) =>
        DISALLOWED_SAFETY_KEYS.has(key) ||
        /^on[A-Z]/.test(key) ||
        inspectUnsafePayload(entry, depth + 1),
    );
  }
  return false;
}

function classifyFailureReason(raw: unknown): RichComponentDegradeReason {
  if (!isRecord(raw) || !isRichUiComponentKind(raw.kind)) return "unsupported_kind";
  if (inspectUnsafePayload(raw)) return "unsafe_content";
  if (exceedsRichUiComponentLimit(raw)) return "size_limit_exceeded";
  return "invalid_schema";
}

function makeDegradedPlaceholder(
  raw: unknown,
  index: number,
  reason: RichComponentDegradeReason,
  reservedIds: ReadonlySet<string>,
): RichUiDegradedComponent {
  return {
    kind: "degraded",
    componentId: resolveDegradedComponentId(raw, index, reservedIds),
    originalKind: resolveOriginalKind(raw),
    reason,
  };
}

export type RichViewComponentsParseResult =
  | {
      readonly ok: true;
      readonly components: ReadonlyArray<RichUiPersistedComponent>;
      readonly validCount: number;
      readonly degradedCount: number;
      readonly serializedByteLength: number;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "components_not_array"
        | "empty_components"
        | "too_many_components"
        | "view_size_exceeded";
    };

/**
 * Validates and materializes each component independently in original order.
 * Invalid, unsafe, or oversized components degrade in-place without affecting siblings.
 */
export function parseRichViewComponents(rawComponents: unknown): RichViewComponentsParseResult {
  if (!Array.isArray(rawComponents)) return { ok: false, reason: "components_not_array" };
  if (rawComponents.length === 0) return { ok: false, reason: "empty_components" };
  if (rawComponents.length > RICH_UI_VIEW_LIMITS.maxComponents) {
    return { ok: false, reason: "too_many_components" };
  }

  const decodedItems = rawComponents.map((raw) => decodeInputComponentResult(raw));
  const reservedValidIds = new Set<string>();
  for (const decoded of decodedItems) {
    if (Result.isSuccess(decoded)) reservedValidIds.add(decoded.success.componentId);
  }

  const seenValidIds = new Set<string>();
  const usedIds = new Set<string>(reservedValidIds);
  const components: Array<RichUiPersistedComponent> = [];
  let validCount = 0;
  let degradedCount = 0;

  for (let index = 0; index < rawComponents.length; index += 1) {
    const raw = rawComponents[index];
    const decoded = decodedItems[index]!;
    if (Result.isFailure(decoded)) {
      degradedCount += 1;
      const placeholder = makeDegradedPlaceholder(raw, index, classifyFailureReason(raw), usedIds);
      usedIds.add(placeholder.componentId);
      components.push(placeholder);
      continue;
    }
    const component = decoded.success;
    if (seenValidIds.has(component.componentId)) {
      degradedCount += 1;
      const duplicateId = resolveDegradedComponentId(undefined, index, usedIds);
      usedIds.add(duplicateId);
      components.push({
        kind: "degraded",
        componentId: duplicateId,
        originalKind: component.kind as RichUiComponentKind,
        reason: "duplicate_component_id",
      });
      continue;
    }
    seenValidIds.add(component.componentId);
    validCount += 1;
    components.push(component);
  }

  const serializedByteLength = Buffer.byteLength(JSON.stringify(components), "utf8");
  if (serializedByteLength > RICH_UI_VIEW_LIMITS.maxBytes) {
    return { ok: false, reason: "view_size_exceeded" };
  }
  return { ok: true, components, validCount, degradedCount, serializedByteLength };
}

export function validateRichChoiceSelection(
  component: RichChoiceChecklistComponent | RichOptionCompareComponent,
  selectedOptionIds: ReadonlyArray<string>,
):
  | {
      readonly ok: true;
      readonly selectedOptionIds: ReadonlyArray<string>;
      readonly selectedLabels: ReadonlyArray<string>;
    }
  | { readonly ok: false } {
  const optionById = new Map(component.options.map((option) => [option.optionId, option]));
  const seen = new Set<string>();
  const labels: Array<string> = [];

  for (const id of selectedOptionIds) {
    if (seen.has(id)) return { ok: false };
    const option = optionById.get(id);
    if (option === undefined || option.disabled === true) return { ok: false };
    seen.add(id);
    labels.push(option.label);
  }

  const min = component.kind === "option_compare" ? 1 : (component.minSelections ?? 0);
  const max =
    component.kind === "option_compare" || component.selectionMode === "single"
      ? 1
      : (component.maxSelections ?? component.options.length);
  if (selectedOptionIds.length < min || selectedOptionIds.length > max) return { ok: false };
  return { ok: true, selectedOptionIds: [...selectedOptionIds], selectedLabels: labels };
}

export function validateRichFormSubmission(
  component: RichFormComponent,
  values: Readonly<Record<string, RichFormFieldValue>>,
): boolean {
  const fieldNames = new Set(component.fields.map((field) => field.name));
  for (const key of Object.keys(values)) {
    if (!fieldNames.has(key)) return false;
  }

  for (const field of component.fields) {
    const raw = values[field.name];
    if (raw === undefined || raw === null) {
      if (field.required) return false;
      continue;
    }
    switch (field.fieldKind) {
      case "text":
        if (
          typeof raw !== "string" ||
          !isSafeRichUiText(raw) ||
          (field.required && raw.trim().length === 0) ||
          (field.minLength !== undefined && raw.length < field.minLength) ||
          (field.maxLength !== undefined && raw.length > field.maxLength)
        )
          return false;
        break;
      case "number":
        if (
          typeof raw !== "number" ||
          !Number.isFinite(raw) ||
          (field.min !== undefined && raw < field.min) ||
          (field.max !== undefined && raw > field.max)
        )
          return false;
        break;
      case "toggle":
        if (typeof raw !== "boolean") return false;
        break;
      case "select":
        if (typeof raw !== "string" || !field.options.some((option) => option.value === raw))
          return false;
        break;
      case "range":
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < field.min || raw > field.max)
          return false;
        break;
    }
  }
  return true;
}

/** Field names whose answers stay in the durable payload and are not rendered. */
export function isSensitiveRichFormFieldName(name: string): boolean {
  return SENSITIVE_RICH_FORM_FIELD_NAME.test(name);
}

/**
 * Answers the current form is allowed to show. Fields that are no longer on
 * the component, or that match the sensitive-name policy, are omitted. The
 * result never fills missing keys from field defaults.
 */
export function displayableSubmittedFormValues(
  fields: readonly { readonly name: string }[],
  submitted: Readonly<Record<string, RichFormFieldValue>>,
): Readonly<Record<string, RichFormFieldValue>> {
  const allowed = new Set(
    fields.filter((field) => !isSensitiveRichFormFieldName(field.name)).map((field) => field.name),
  );
  const values: Record<string, RichFormFieldValue> = {};
  for (const name of Object.keys(submitted)) {
    if (!allowed.has(name)) continue;
    const value = submitted[name];
    if (value !== undefined) values[name] = value;
  }
  return values;
}

export function extractReferencedSourcesFromComponents(
  components: ReadonlyArray<RichUiPersistedComponent>,
): ReadonlyArray<SourceRevisionRef> {
  const seen = new Set<string>();
  const refs: Array<SourceRevisionRef> = [];
  for (const component of components) {
    if (component.kind !== "excerpt" && component.kind !== "artifact_preview") continue;
    const key = `${component.sourceRef.sourceId}\0${component.sourceRef.revision}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(component.sourceRef);
  }
  return refs;
}

/** Format a deterministic selection-continuation summary string without exceeding hard limits. */
export function formatRichSelectionContinuationSummary(
  selectedLabels: ReadonlyArray<string>,
  note?: string | null,
  maxLength = 2_000,
): string {
  const baseSummary = selectedLabels
    .map((label) => label.trim())
    .filter((label) => label.length > 0)
    .join(", ");
  const normalizedBase = baseSummary.length > 0 ? baseSummary : "none";
  const trimmedNote = typeof note === "string" ? note.trim() : "";
  if (trimmedNote.length === 0 || !isSafeRichUiText(trimmedNote)) {
    return normalizedBase.slice(0, maxLength);
  }
  return `${normalizedBase} (${trimmedNote})`.slice(0, maxLength);
}

export function validateRichViewActionContinuation(
  envelope: RichViewServerActionEnvelope,
  components: ReadonlyArray<RichUiPersistedComponent>,
):
  | { readonly ok: true; readonly continuation: RichActionContinuation | null }
  | {
      readonly ok: false;
      readonly reason:
        | "component_not_found"
        | "component_not_interactive"
        | "invalid_selection"
        | "invalid_form_values";
    } {
  const matching = components.filter((entry) => entry.componentId === envelope.componentId);
  const component =
    matching.find((entry) => entry.kind !== "degraded" && entry.kind !== "invalidated") ??
    matching[0];
  if (component === undefined) return { ok: false, reason: "component_not_found" };

  if (
    envelope.actionKind === "choice_submit" ||
    envelope.actionKind === "continue_with_selection"
  ) {
    if (component.kind !== "choice_checklist" && component.kind !== "option_compare") {
      return { ok: false, reason: "component_not_interactive" };
    }
    if (envelope.actionKind === "continue_with_selection" && component.allowContinue === false) {
      return { ok: false, reason: "component_not_interactive" };
    }
    const checked = validateRichChoiceSelection(component, envelope.payload.selectedOptionIds);
    if (!checked.ok) return { ok: false, reason: "invalid_selection" };
    if (envelope.actionKind === "choice_submit") return { ok: true, continuation: null };
    return {
      ok: true,
      continuation: {
        kind: "user_turn_input",
        viewId: envelope.viewId,
        componentId: envelope.componentId,
        selectedOptionIds: checked.selectedOptionIds,
        selectedLabels: checked.selectedLabels,
        summaryText: formatRichSelectionContinuationSummary(
          checked.selectedLabels,
          envelope.payload.note,
        ),
      },
    };
  }

  if (component.kind !== "form") return { ok: false, reason: "component_not_interactive" };
  return validateRichFormSubmission(component, envelope.payload.values)
    ? { ok: true, continuation: null }
    : { ok: false, reason: "invalid_form_values" };
}

export function validateRichViewWriteInput(input: {
  readonly components: unknown;
  readonly title?: string | null;
}):
  | {
      readonly ok: true;
      readonly components: ReadonlyArray<RichUiPersistedComponent>;
      readonly title: string | null;
    }
  | { readonly ok: false; readonly error: RichViewCreateError } {
  const parsed = parseRichViewComponents(input.components);
  if (!parsed.ok) return { ok: false, error: { _tag: "invalid_view", reason: parsed.reason } };
  if (!hasRenderableRichComponent(parsed.components)) {
    return { ok: false, error: { _tag: "invalid_view", reason: "no_renderable_component" } };
  }
  if (input.title === undefined || input.title === null) {
    return { ok: true, components: parsed.components, title: null };
  }
  const decoded = decodeSafeRichTitle(input.title.trim());
  if (Result.isFailure(decoded)) {
    return { ok: false, error: { _tag: "invalid_view", reason: "invalid_title" } };
  }
  return { ok: true, components: parsed.components, title: decoded.success };
}

const componentLabel = (raw: unknown, index: number): string => {
  const id =
    isRecord(raw) && typeof raw.componentId === "string" && raw.componentId.length > 0
      ? raw.componentId
      : "(missing componentId)";
  const kind = isRecord(raw) ? raw.kind : undefined;
  const kindText = typeof kind === "string" ? kind : "(missing kind)";
  return `components[${index}] ${kindText} "${id}"`;
};

// Keep each kind's decoder so invalid tool input reports the original field-specific errors.
const componentDecoders = new Map(
  RICH_UI_COMPONENT_KINDS.map(
    (kind) =>
      [
        kind,
        Schema.decodeUnknownResult(getRichUiComponentSpec(kind).schema, { errors: "all" }),
      ] as const,
  ),
);

const explainComponent = (raw: unknown, index: number): string => {
  const label = componentLabel(raw, index);
  if (!isRecord(raw) || !isRichUiComponentKind(raw.kind)) {
    return `${label} is not a supported component. Use one of: ${RICH_UI_COMPONENT_KINDS.join(", ")}.`;
  }
  const decoded = componentDecoders.get(raw.kind)!(raw);
  if (Result.isSuccess(decoded)) {
    return `${label} matched its kind but cannot be shown. Check duplicate componentId values and sourceRef.`;
  }
  const detail = decoded.failure.message.replace(/\s+/g, " ").trim();
  return `${label}: ${detail.length > 768 ? detail.slice(0, 767) + "…" : detail}`;
};

/**
 * Field-level tool error for a view write the service rejected.
 * Fully invalid views are not stored; the text names the fields to fix.
 */
export function formatRichViewWriteFailure(components: unknown, reason: string): string {
  switch (reason) {
    case "invalid_title":
      return "title must be plain text of at most 160 characters, without HTML or markup. Nothing was stored.";
    case "components_not_array":
      return "components must be an array of component objects. Nothing was stored.";
    case "empty_components":
      return "components must contain at least one component. Nothing was stored.";
    case "too_many_components":
      return "components exceed the maximum count. Nothing was stored.";
    case "view_size_exceeded":
      return "The view is larger than the size limit. Nothing was stored.";
    default: {
      const parsed = parseRichViewComponents(components);
      if (
        parsed.ok &&
        parsed.components.some(
          (component) => component.kind !== "degraded" && component.kind !== "invalidated",
        )
      ) {
        return "The view was not saved because source checks left no component that can render. Check sourceRef on excerpt and artifact_preview. Nothing was stored.";
      }
      if (!Array.isArray(components) || components.length === 0) {
        return "The view was not saved because it has no component that can render. Nothing was stored.";
      }
      const lines = components.map((component, index) => explainComponent(component, index));
      return `The view was not saved and nothing was stored.\n${lines.join("\n")}`;
    }
  }
}

/** Collect componentIds that degraded or invalidated during validation or live source checks. */
export function hasRenderableRichComponent(
  components: ReadonlyArray<{ readonly kind: string }>,
): boolean {
  return components.some(
    (component) => component.kind !== "degraded" && component.kind !== "invalidated",
  );
}

export function extractDegradedRichComponentIds(
  components: ReadonlyArray<{ readonly kind: string; readonly componentId: RichComponentId }>,
): ReadonlyArray<RichComponentId> {
  return components
    .filter((component) => component.kind === "degraded" || component.kind === "invalidated")
    .map((component) => component.componentId);
}

/** Map a permission denial reason onto the corresponding view invalidation reason on replay. */
export function toRichViewInvalidationReason(
  reason: RichViewPermissionDenyReason,
): RichViewInvalidationReason {
  switch (reason) {
    case "room_membership_denied":
      return "room_membership_denied";
    case "project_grant_revoked":
    case "project_grant_missing":
      return "project_grant_revoked";
    case "conversation_unreachable":
      return "conversation_unreachable";
    default:
      return "binding_invalidated";
  }
}
