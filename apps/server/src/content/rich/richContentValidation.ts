import {
  parseRichViewComponents,
  SafeRichNonEmptyText,
  validateRichChoiceSelection,
  validateRichFormSubmission,
  type RichActionContinuation,
  type RichChoiceChecklistComponent,
  type RichComponentId,
  type RichFormComponent,
  type RichFormFieldValue,
  type RichUiPersistedComponent,
  type RichViewCreateError,
  type RichViewInvalidationReason,
  type RichViewPermissionDenyReason,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { formatRichSelectionContinuationSummary } from "@exodus/shared/content/richContentParsing";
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

function validateRichViewActionContinuationWithValidators(
  envelope: RichViewServerActionEnvelope,
  components: ReadonlyArray<RichUiPersistedComponent>,
  validators: {
    readonly validateChoiceSelection: (
      component: RichChoiceChecklistComponent,
      selectedOptionIds: ReadonlyArray<string>,
    ) =>
      | {
          readonly ok: true;
          readonly selectedOptionIds: ReadonlyArray<string>;
          readonly selectedLabels: ReadonlyArray<string>;
        }
      | { readonly ok: false };
    readonly validateFormSubmission: (
      component: RichFormComponent,
      values: Readonly<Record<string, RichFormFieldValue>>,
    ) => boolean;
  },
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

  if (envelope.actionKind === "choice_submit" || envelope.actionKind === "continue_with_selection") {
    if (component.kind !== "choice_checklist") {
      return { ok: false, reason: "component_not_interactive" };
    }
    if (envelope.actionKind === "continue_with_selection" && component.allowContinue === false) {
      return { ok: false, reason: "component_not_interactive" };
    }
    const checked = validators.validateChoiceSelection(component, envelope.payload.selectedOptionIds);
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
  return validators.validateFormSubmission(component, envelope.payload.values)
    ? { ok: true, continuation: null }
    : { ok: false, reason: "invalid_form_values" };
}

export function validateRichViewActionContinuation(
  envelope: RichViewServerActionEnvelope,
  components: ReadonlyArray<RichUiPersistedComponent>,
) {
  return validateRichViewActionContinuationWithValidators(envelope, components, {
    validateChoiceSelection: validateRichChoiceSelection,
    validateFormSubmission: validateRichFormSubmission,
  });
}

const decodeSafeRichTitle = Schema.decodeUnknownResult(SafeRichNonEmptyText(160));

function validateRichViewWriteInputWithParser(
  input: {
    readonly components: unknown;
    readonly title?: string | null;
  },
  parseComponents: (rawComponents: unknown) =>
    | {
        readonly ok: true;
        readonly components: ReadonlyArray<RichUiPersistedComponent>;
      }
    | {
        readonly ok: false;
        readonly reason:
          | "components_not_array"
          | "empty_components"
          | "too_many_components"
          | "view_size_exceeded";
      },
):
  | {
      readonly ok: true;
      readonly components: ReadonlyArray<RichUiPersistedComponent>;
      readonly title: string | null;
    }
  | { readonly ok: false; readonly error: RichViewCreateError } {
  const parsed = parseComponents(input.components);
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

export function validateRichViewWriteInput(input: {
  readonly components: unknown;
  readonly title?: string | null;
}) {
  return validateRichViewWriteInputWithParser(input, parseRichViewComponents);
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
