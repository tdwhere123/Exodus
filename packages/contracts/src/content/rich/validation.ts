import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { SourceRevisionRef } from "../../source/catalog/sources.ts";
import type {
  RichActionContinuation,
  RichFormFieldValue,
  RichViewCreateError,
  RichViewInvalidationReason,
  RichViewPermissionDenyReason,
  RichViewServerActionEnvelope,
} from "./actions.ts";
import {
  RICH_UI_CHECKLIST_MAX_OPTIONS,
  RICH_UI_COMPONENT_KINDS,
  RICH_UI_EXCERPT_MAX_CHARS,
  RICH_UI_FORM_MAX_FIELDS,
  RICH_UI_METRIC_COMPARE_MAX_ITEMS,
  RICH_UI_TABLE_MAX_BYTES,
  RICH_UI_TABLE_MAX_COLUMNS,
  RICH_UI_TABLE_MAX_ROWS,
  RICH_UI_VIEW_MAX_BYTES,
  RICH_UI_VIEW_MAX_COMPONENTS,
  RichChoiceChecklistComponent,
  RichComponentId,
  RichFormComponent,
  RichUiInputComponent,
  SafeRichNonEmptyText,
  isSafeRichUiText,
  utf8ByteLength,
  type RichComponentDegradeReason,
  type RichUiComponentKind,
  type RichUiDegradedComponent,
  type RichUiPersistedComponent,
} from "./schemas.ts";

const decodeInputComponentResult = Schema.decodeUnknownResult(RichUiInputComponent, {
  onExcessProperty: "error",
});
const decodeComponentIdResult = Schema.decodeUnknownResult(RichComponentId);

const ALLOWED_KIND_SET: ReadonlySet<string> = new Set<string>(RICH_UI_COMPONENT_KINDS);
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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
  if (!reservedIds.has(base)) {
    return RichComponentId.make(base);
  }
  let suffix = 1;
  while (reservedIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return RichComponentId.make(`${base}-${suffix}`);
}

function resolveOriginalKind(raw: unknown): string | null {
  if (!isRecord(raw) || typeof raw.kind !== "string") return null;
  const trimmed = raw.kind.trim();
  if (trimmed.length === 0 || trimmed.length > 64 || !isSafeRichUiText(trimmed)) return null;
  return trimmed;
}

function inspectUnsafePayload(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (typeof value === "string") {
    return !isSafeRichUiText(value);
  }
  if (Array.isArray(value)) {
    return value.some((item) => inspectUnsafePayload(item, depth + 1));
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (DISALLOWED_SAFETY_KEYS.has(key) || /^on[A-Z]/.test(key)) return true;
      if (inspectUnsafePayload(entry, depth + 1)) return true;
    }
  }
  return false;
}

function exceedsKnownSizeLimit(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  if (raw.kind === "table") {
    if (Array.isArray(raw.columns) && raw.columns.length > RICH_UI_TABLE_MAX_COLUMNS) return true;
    if (Array.isArray(raw.rows) && raw.rows.length > RICH_UI_TABLE_MAX_ROWS) return true;
    try {
      if (utf8ByteLength(JSON.stringify(raw)) > RICH_UI_TABLE_MAX_BYTES) return true;
    } catch {
      return true;
    }
  }
  if (
    raw.kind === "metric_compare" &&
    Array.isArray(raw.items) &&
    raw.items.length > RICH_UI_METRIC_COMPARE_MAX_ITEMS
  ) {
    return true;
  }
  if (
    raw.kind === "excerpt" &&
    typeof raw.snippet === "string" &&
    raw.snippet.length > RICH_UI_EXCERPT_MAX_CHARS
  ) {
    return true;
  }
  if (
    raw.kind === "choice_checklist" &&
    Array.isArray(raw.options) &&
    raw.options.length > RICH_UI_CHECKLIST_MAX_OPTIONS
  ) {
    return true;
  }
  if (
    raw.kind === "form" &&
    Array.isArray(raw.fields) &&
    raw.fields.length > RICH_UI_FORM_MAX_FIELDS
  ) {
    return true;
  }
  return false;
}

function classifyFailureReason(raw: unknown): RichComponentDegradeReason {
  if (!isRecord(raw) || typeof raw.kind !== "string" || !ALLOWED_KIND_SET.has(raw.kind)) {
    return "unsupported_kind";
  }
  if (inspectUnsafePayload(raw)) {
    return "unsafe_content";
  }
  if (exceedsKnownSizeLimit(raw)) {
    return "size_limit_exceeded";
  }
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

export type RichViewComponentsParseResult =
  | {
      readonly ok: true;
      readonly components: ReadonlyArray<RichUiPersistedComponent>;
      readonly validCount: number;
      readonly degradedCount: number;
      readonly referencedSources: ReadonlyArray<SourceRevisionRef>;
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
  if (!Array.isArray(rawComponents)) {
    return { ok: false, reason: "components_not_array" };
  }
  if (rawComponents.length === 0) {
    return { ok: false, reason: "empty_components" };
  }
  if (rawComponents.length > RICH_UI_VIEW_MAX_COMPONENTS) {
    return { ok: false, reason: "too_many_components" };
  }

  const decodedItems = rawComponents.map((raw) => decodeInputComponentResult(raw));
  const reservedValidIds = new Set<string>();
  for (const decoded of decodedItems) {
    if (Result.isSuccess(decoded)) {
      reservedValidIds.add(decoded.success.componentId);
    }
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

  const serializedByteLength = utf8ByteLength(JSON.stringify(components));
  if (serializedByteLength > RICH_UI_VIEW_MAX_BYTES) {
    return { ok: false, reason: "view_size_exceeded" };
  }

  return {
    ok: true,
    components,
    validCount,
    degradedCount,
    referencedSources: extractReferencedSourcesFromComponents(components),
    serializedByteLength,
  };
}

export function validateRichChoiceSelection(
  component: RichChoiceChecklistComponent,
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

  const min = component.minSelections ?? 0;
  const max =
    component.selectionMode === "single"
      ? 1
      : (component.maxSelections ?? component.options.length);
  if (selectedOptionIds.length < min || selectedOptionIds.length > max) {
    return { ok: false };
  }
  return { ok: true, selectedOptionIds: [...selectedOptionIds], selectedLabels: labels };
}

export function validateRichFormSubmission(
  component: RichFormComponent,
  values: Readonly<Record<string, RichFormFieldValue>>,
): boolean {
  const fieldByName = new Map(component.fields.map((field) => [field.name, field]));
  for (const key of Object.keys(values)) {
    if (!fieldByName.has(key)) return false;
  }

  for (const field of component.fields) {
    const raw = values[field.name];
    if (raw === undefined || raw === null) {
      if (field.required) return false;
      continue;
    }
    switch (field.fieldKind) {
      case "text": {
        if (typeof raw !== "string" || !isSafeRichUiText(raw)) return false;
        if (field.required && raw.trim().length === 0) return false;
        if (field.minLength !== undefined && raw.length < field.minLength) return false;
        if (field.maxLength !== undefined && raw.length > field.maxLength) return false;
        break;
      }
      case "number": {
        if (typeof raw !== "number" || !Number.isFinite(raw)) return false;
        if (field.min !== undefined && raw < field.min) return false;
        if (field.max !== undefined && raw > field.max) return false;
        break;
      }
      case "toggle": {
        if (typeof raw !== "boolean") return false;
        break;
      }
      case "select": {
        if (typeof raw !== "string") return false;
        if (!field.options.some((option) => option.value === raw)) return false;
        break;
      }
      case "range": {
        if (typeof raw !== "number" || !Number.isFinite(raw)) return false;
        if (raw < field.min || raw > field.max) return false;
        break;
      }
    }
  }
  return true;
}

/** Validate a server-channel action against live non-degraded view components and build any continuation. */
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
    if (component.kind !== "choice_checklist") {
      return { ok: false, reason: "component_not_interactive" };
    }
    if (envelope.actionKind === "continue_with_selection" && component.allowContinue === false) {
      return { ok: false, reason: "component_not_interactive" };
    }
    const checked = validateRichChoiceSelection(component, envelope.payload.selectedOptionIds);
    if (!checked.ok) return { ok: false, reason: "invalid_selection" };
    if (envelope.actionKind === "choice_submit") return { ok: true, continuation: null };
    const baseSummary = checked.selectedLabels.join(", ") || "none";
    const note = envelope.payload.note?.trim();
    const summaryText =
      note !== undefined && note.length > 0
        ? `${baseSummary} (${note})`.slice(0, 2_000)
        : baseSummary.slice(0, 2_000);
    return {
      ok: true,
      continuation: {
        kind: "user_turn_input",
        viewId: envelope.viewId,
        componentId: envelope.componentId,
        selectedOptionIds: checked.selectedOptionIds,
        selectedLabels: checked.selectedLabels,
        summaryText,
      },
    };
  }

  if (component.kind !== "form") return { ok: false, reason: "component_not_interactive" };
  return validateRichFormSubmission(component, envelope.payload.values)
    ? { ok: true, continuation: null }
    : { ok: false, reason: "invalid_form_values" };
}

const decodeSafeRichTitle = Schema.decodeUnknownResult(SafeRichNonEmptyText(160));

/** Validate a view's raw components and optional title for creation or revision. */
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
  if (input.title === undefined || input.title === null) {
    return { ok: true, components: parsed.components, title: null };
  }
  const decoded = decodeSafeRichTitle(input.title.trim());
  if (Result.isFailure(decoded)) {
    return { ok: false, error: { _tag: "invalid_view", reason: "invalid_title" } };
  }
  return { ok: true, components: parsed.components, title: decoded.success };
}

/** Collect componentIds that degraded or invalidated during validation or live source checks. */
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
