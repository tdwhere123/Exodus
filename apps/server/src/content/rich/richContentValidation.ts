import {
  RICH_UI_STATE_MAX_BYTES,
  RICH_UI_STATE_MAX_KEYS,
  RICH_UI_VIEW_MAX_BYTES,
  RICH_UI_VIEW_MAX_DEPTH,
  RICH_UI_VIEW_MAX_NODES,
  RichPrimitiveStateMap,
  type RichActionContinuation,
  type RichChoiceProps,
  type RichFieldProps,
  type RichPrimitiveStateValue,
  type RichUiNode,
  type RichUiPersistedNode,
  type RichViewCreateError,
  type RichViewInvalidActionReason,
  type RichViewInvalidationReason,
  type RichViewPermissionDenyReason,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  DISALLOWED_PROP_KEYS,
  collectRichUiNodes,
  findRichUiNodeById,
  hasRenderableRichComponent,
  isSafeRichUiText,
  parseRichViewNodes,
  utf8ByteLength,
} from "./richPrimitiveValidation.ts";

const decodeStateMap = Schema.decodeUnknownResult(RichPrimitiveStateMap);

export function validateRichViewWriteInput(input: {
  readonly title?: string | null | undefined;
  readonly state?: unknown;
  readonly nodes: unknown;
  readonly savedName?: string | null | undefined;
}):
  | {
      readonly ok: true;
      readonly nodes: ReadonlyArray<RichUiPersistedNode>;
      readonly state: Readonly<Record<string, RichPrimitiveStateValue>>;
      readonly title: string | null;
      readonly savedName: string | null;
    }
  | { readonly ok: false; readonly error: RichViewCreateError } {
  const parsedNodes = parseRichViewNodes(input.nodes);
  if (!parsedNodes.ok) return parsedNodes;

  if (!hasRenderableRichComponent(parsedNodes.nodes)) {
    return {
      ok: false,
      error: { _tag: "invalid_view", reason: "no_renderable_component" },
    };
  }

  let title: string | null = null;
  if (input.title !== undefined && input.title !== null) {
    const trimmed = input.title.trim();
    if (trimmed.length === 0 || trimmed.length > 160 || !isSafeRichUiText(trimmed)) {
      return { ok: false, error: { _tag: "invalid_view", reason: "invalid_title" } };
    }
    title = trimmed;
  }

  let savedName: string | null = null;
  if (input.savedName !== undefined && input.savedName !== null) {
    const trimmed = input.savedName.trim();
    if (trimmed.length === 0 || trimmed.length > 120 || !isSafeRichUiText(trimmed)) {
      return { ok: false, error: { _tag: "invalid_view", reason: "invalid_saved_name" } };
    }
    savedName = trimmed;
  }

  const state = validateRichStateMap(input.state);
  if (!state.ok) {
    return { ok: false, error: { _tag: "invalid_view", reason: "invalid_state" } };
  }

  return {
    ok: true,
    nodes: parsedNodes.nodes,
    state: state.state,
    title,
    savedName,
  };
}

function validateRichStateMap(
  rawState: unknown,
):
  | { readonly ok: true; readonly state: Readonly<Record<string, RichPrimitiveStateValue>> }
  | { readonly ok: false } {
  if (rawState === undefined) return { ok: true, state: {} };
  if (!Predicate.isObject(rawState)) return { ok: false };
  const keys = Object.keys(rawState);
  if (keys.length > RICH_UI_STATE_MAX_KEYS) return { ok: false };
  if (utf8ByteLength(JSON.stringify(rawState)) > RICH_UI_STATE_MAX_BYTES) return { ok: false };
  for (const key of keys) {
    if (
      key.trim().length === 0 ||
      key.length > 64 ||
      DISALLOWED_PROP_KEYS.has(key) ||
      !isSafeRichUiText(key)
    ) {
      return { ok: false };
    }
  }
  const decoded = decodeStateMap(rawState);
  if (Result.isFailure(decoded)) return { ok: false };
  for (const val of Object.values(decoded.success)) {
    if (typeof val === "string" && !isSafeRichUiText(val)) return { ok: false };
    if (Array.isArray(val) && val.some((entry) => !isSafeRichUiText(entry))) return { ok: false };
  }
  return { ok: true, state: decoded.success };
}

export function validateSavedViewName(
  savedName: string | null | undefined,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  if (savedName === undefined || savedName === null) return { ok: true, value: null };
  const trimmed = savedName.trim();
  if (trimmed.length === 0 || trimmed.length > 120 || !isSafeRichUiText(trimmed)) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

export function formatRichViewWriteFailure(
  rawNodes: unknown,
  reason: RichViewCreateError & { readonly _tag: "invalid_view" } extends {
    readonly reason: infer R;
  }
    ? R
    : string,
): string {
  switch (reason) {
    case "nodes_not_array":
      return "View nodes must be a non-empty array of [tag, props, ...] tuples.";
    case "empty_nodes":
      return "View nodes cannot be empty; include at least one primitive tuple.";
    case "too_many_nodes":
      return `View exceeds maximum node count (${RICH_UI_VIEW_MAX_NODES}).`;
    case "depth_exceeded":
      return `View exceeds maximum nesting depth (${RICH_UI_VIEW_MAX_DEPTH}).`;
    case "view_size_exceeded":
      return `View exceeds maximum byte budget (${RICH_UI_VIEW_MAX_BYTES} bytes).`;
    case "invalid_title":
      return "Title must be non-empty plain text <= 160 characters.";
    case "invalid_saved_name":
      return "savedName must be non-empty plain text <= 120 characters.";
    case "invalid_state":
      return "state must be a plain key-value map of scalar or string[] values.";
    case "no_renderable_component": {
      if (Array.isArray(rawNodes)) {
        const parsed = parseRichViewNodes(rawNodes);
        if (parsed.ok) {
          const degraded = collectRichUiNodes(parsed.nodes).filter(
            (node) => node[0] === "degraded",
          );
          if (degraded.length > 0) {
            return degraded
              .map((node) => {
                const props = node[1] as {
                  originalKind?: string | null;
                  reason: string;
                  message?: string;
                };
                return `${props.originalKind ?? "node"}: ${props.message ?? props.reason}`;
              })
              .join("; ");
          }
        }
      }
      return "No renderable primitive node remained after validation.";
    }
  }
}

export function displayableSubmittedValues(
  nodes: ReadonlyArray<RichUiNode>,
  buttonComponentId: string,
  values: Readonly<Record<string, RichPrimitiveStateValue>>,
): Readonly<Record<string, RichPrimitiveStateValue>> | undefined {
  const buttonNode = findRichUiNodeById(nodes, buttonComponentId);
  if (buttonNode?.[0] !== "button" || buttonNode[1].action[0] !== "@Submit") return undefined;
  const include = buttonNode[1].action[1]?.include;
  const includeSet = include !== undefined ? new Set(include) : undefined;
  const allowedBindings = new Set<string>();
  for (const node of collectRichUiNodes(nodes)) {
    if (node[0] === "field" || node[0] === "choice") {
      if (includeSet === undefined || includeSet.has(node[1].bind)) {
        allowedBindings.add(node[1].bind);
      }
    }
  }
  const result: Record<string, RichPrimitiveStateValue> = {};
  for (const [key, val] of Object.entries(values)) {
    if (allowedBindings.has(key) || includeSet?.has(key)) {
      result[key] = val;
    }
  }
  return result;
}

function validateChoiceSubmissions(
  choices: ReadonlyArray<RichChoiceProps>,
  state: Readonly<Record<string, RichPrimitiveStateValue>>,
  lines: Array<string>,
): RichViewInvalidActionReason | null {
  for (const choice of choices) {
    const raw = state[choice.bind];
    const selected: Array<string> =
      typeof raw === "string" && raw.length > 0 ? [raw] : Array.isArray(raw) ? raw : [];
    const seen = new Set<string>();
    const byId = new Map(choice.options.map((opt) => [opt.optionId, opt]));
    const selectedLabels: Array<string> = [];
    for (const optionId of selected) {
      if (seen.has(optionId)) return "invalid_selection";
      seen.add(optionId);
      const opt = byId.get(optionId);
      if (opt === undefined || opt.disabled) return "invalid_selection";
      selectedLabels.push(opt.label);
    }
    const min = choice.min ?? 0;
    const max = choice.mode === "single" ? 1 : (choice.max ?? choice.options.length);
    if (selected.length < min || selected.length > max) return "invalid_selection";
    if (selectedLabels.length > 0) {
      lines.push(`${choice.label ?? choice.bind}: ${selectedLabels.join(", ")}`);
    }
  }
  return null;
}

function validateSingleFieldValue(
  field: RichFieldProps,
  val: RichPrimitiveStateValue | undefined,
): { readonly ok: true; readonly summaryLine?: string } | { readonly ok: false } {
  if (val === undefined || val === null || val === "") {
    return field.required ? { ok: false } : { ok: true };
  }
  if (field.fieldType === "text" || field.fieldType === "textarea") {
    if (typeof val !== "string" || !isSafeRichUiText(val)) return { ok: false };
    if (field.required && val.trim().length === 0) return { ok: false };
    if (field.minLength !== undefined && val.length < field.minLength) return { ok: false };
    if (field.maxLength !== undefined && val.length > field.maxLength) return { ok: false };
    return { ok: true, summaryLine: `${field.label}: ${val}` };
  }
  if (field.fieldType === "number" || field.fieldType === "range") {
    if (typeof val !== "number" || !Number.isFinite(val)) return { ok: false };
    if (field.min !== undefined && val < field.min) return { ok: false };
    if (field.max !== undefined && val > field.max) return { ok: false };
    return { ok: true, summaryLine: `${field.label}: ${val}` };
  }
  if (field.fieldType === "checkbox" || field.fieldType === "toggle") {
    if (typeof val !== "boolean") return { ok: false };
    return { ok: true, summaryLine: `${field.label}: ${val ? "yes" : "no"}` };
  }
  if (field.fieldType === "select") {
    const opt = (field.options ?? []).find((entry) => entry.value === val);
    if (typeof val !== "string" || opt === undefined) return { ok: false };
    return { ok: true, summaryLine: `${field.label}: ${opt.label}` };
  }
  return { ok: true };
}

export function validateRichViewActionContinuation(
  envelope: RichViewServerActionEnvelope,
  nodes: ReadonlyArray<RichUiNode>,
  initialState: Readonly<Record<string, RichPrimitiveStateValue>>,
):
  | { readonly ok: true; readonly continuation: RichActionContinuation | null }
  | { readonly ok: false; readonly reason: RichViewInvalidActionReason } {
  const targetNode = findRichUiNodeById(nodes, envelope.componentId);
  if (targetNode === undefined) return { ok: false, reason: "component_not_found" };
  if (
    targetNode[0] !== "button" ||
    targetNode[1].action[0] !== "@Submit" ||
    targetNode[1].disabled
  ) {
    return { ok: false, reason: "component_not_interactive" };
  }
  const actionOptions = targetNode[1].action[1];
  if ((actionOptions?.actionKind ?? "submit") !== envelope.actionKind) {
    return { ok: false, reason: "component_not_interactive" };
  }

  const stateCheck = validateRichStateMap(envelope.payload.values);
  if (!stateCheck.ok) return { ok: false, reason: "invalid_form_values" };

  const includeSet =
    actionOptions?.include !== undefined ? new Set(actionOptions.include) : undefined;
  const allowedKeys = new Set<string>([...Object.keys(initialState), ...(includeSet ?? [])]);
  const choices: Array<RichChoiceProps> = [];
  const fields: Array<RichFieldProps> = [];

  for (const node of collectRichUiNodes(nodes)) {
    if (node[0] === "choice") {
      allowedKeys.add(node[1].bind);
      if (includeSet === undefined || includeSet.has(node[1].bind)) choices.push(node[1]);
    } else if (node[0] === "field") {
      allowedKeys.add(node[1].bind);
      if (includeSet === undefined || includeSet.has(node[1].bind)) fields.push(node[1]);
    }
  }
  if (Object.keys(stateCheck.state).some((key) => !allowedKeys.has(key))) {
    return { ok: false, reason: "invalid_form_values" };
  }

  const submittedLines: Array<string> = [];
  const choiceErr = validateChoiceSubmissions(choices, stateCheck.state, submittedLines);
  if (choiceErr !== null) return { ok: false, reason: choiceErr };

  for (const field of fields) {
    const check = validateSingleFieldValue(field, stateCheck.state[field.bind]);
    if (!check.ok) return { ok: false, reason: "invalid_form_values" };
    if (check.summaryLine !== undefined) submittedLines.push(check.summaryLine);
  }

  if (envelope.actionKind === "submit") return { ok: true, continuation: null };

  const summary =
    typeof envelope.payload.summary === "string" &&
    envelope.payload.summary.trim().length > 0 &&
    isSafeRichUiText(envelope.payload.summary)
      ? envelope.payload.summary.trim().slice(0, 2_000)
      : submittedLines.length > 0
        ? submittedLines.join("; ").slice(0, 2_000)
        : targetNode[1].label;

  const submittedValues = displayableSubmittedValues(nodes, envelope.componentId, stateCheck.state);
  return {
    ok: true,
    continuation: {
      kind: "user_turn_input",
      viewId: envelope.viewId,
      componentId: envelope.componentId,
      summaryText: summary,
      ...(submittedValues === undefined ? {} : { submittedValues }),
    },
  };
}

export function toRichViewInvalidationReason(
  reason: RichViewPermissionDenyReason,
): RichViewInvalidationReason {
  switch (reason) {
    case "project_grant_missing":
    case "project_grant_revoked":
      return "project_grant_revoked";
    case "bot_not_active":
      return "author_bot_inactive";
    case "room_membership_denied":
      return "room_membership_denied";
    case "conversation_unreachable":
      return "conversation_unreachable";
    default:
      return "binding_invalidated";
  }
}
