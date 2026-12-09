import {
  getRichUiComponentSpec,
  isRichUiComponentKind,
  isSafeRichUiText,
  parseRichViewComponents,
  RICH_UI_COMPONENT_KINDS,
  SafeRichNonEmptyText,
  validateRichChoiceSelection,
  validateRichFormSubmission,
  type RichActionContinuation,
  type RichComponentId,
  type RichUiPersistedComponent,
  type RichViewCreateError,
  type RichViewInvalidationReason,
  type RichViewPermissionDenyReason,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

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

const decodeSafeRichTitle = Schema.decodeUnknownResult(SafeRichNonEmptyText(160));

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
