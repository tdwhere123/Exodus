import {
  RICH_UI_CHART_MAX_BYTES,
  RICH_UI_CHART_MAX_POINTS,
  RICH_UI_CHART_MAX_SERIES,
  RICH_UI_CHOICE_MAX_OPTIONS,
  RICH_UI_COMPONENT_KINDS,
  RICH_UI_CONTAINER_KINDS,
  RICH_UI_EXCERPT_MAX_CHARS,
  RICH_UI_STEPS_MAX_ITEMS,
  RICH_UI_TABLE_MAX_BYTES,
  RICH_UI_TABLE_MAX_CELL_CHARS,
  RICH_UI_TABLE_MAX_COLUMNS,
  RICH_UI_TABLE_MAX_ROWS,
  RICH_UI_VIEW_MAX_DEPTH,
  RICH_UI_VIEW_MAX_NODES,
  RichUiNode as RichUiNodeSchema,
  type RichButtonProps,
  type RichComponentDegradeReason,
  type RichPrimitiveStateValue,
  type RichUiNode,
} from "@exodus/contracts/content";
import { collectRichUiNodes, type RichAnyView } from "@exodus/client-runtime/content";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

const KNOWN_HTML_TAG_PATTERN =
  /<\s*\/?\s*(?:a|area|audio|base|body|br|button|canvas|col|colgroup|data|datalist|details|dialog|div|dl|dt|dd|embed|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|img|input|ins|del|label|legend|li|link|main|map|mark|meta|meter|nav|noscript|object|ol|optgroup|option|output|p|param|picture|pre|progress|q|script|section|select|slot|source|span|style|summary|svg|table|tbody|td|template|textarea|tfoot|th|thead|time|title|tr|track|ul|video|wbr)\b/i;
const CLOSING_TAG_PATTERN = /<\/\s*[a-zA-Z][\w.:-]*\s*>/;
const TAG_WITH_ATTRS_OR_FRAGMENT_PATTERN =
  /<(?:\/?>|[a-zA-Z][a-zA-Z0-9.:-]*(?:\s+[a-zA-Z_:@$.-][\w.:-]*(?:\s*=|\s*\/?>)|\s*\/>))/;
const STANDALONE_TAG_PATTERN = /(?<![\w$\]])<[a-zA-Z][a-zA-Z0-9.:-]*\s*>/;
const HTML_COMMENT_OR_DECL_PATTERN = /<!--|-->|<!doctype\b|<!\[cdata\[|<\?/i;
const DANGEROUS_URI_PATTERN =
  /(?:javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|application\/(?:x-)?javascript)/i;
const INLINE_CSS_OR_SINK_PATTERN =
  /\bstyle\s*=\s*(?:"[^"]*"|'[^']*'|\{\{?|\S+)|\bexpression\s*\(|@import\b|\bdangerouslySetInnerHTML\b/i;
const EXECUTABLE_EXPR_PATTERN =
  /\$\{[\s\S]*?\}|\{\{[\s\S]*?\}\}|\bon[a-z]+\s*=\s*(?:\{|["']|[a-zA-Z_$])|\b(?:eval|new\s+Function|Function)\s*\(|\([^()]{0,80}\)\s*=>|\b[a-zA-Z_$][\w$]*\s*=>|\bReact\.createElement\s*\(/i;
const DISALLOWED_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "style",
  "class",
  "className",
  "html",
  "innerHTML",
  "outerHTML",
  "dangerouslySetInnerHTML",
  "src",
  "href",
  "srcdoc",
  "script",
]);
const KIND_SET: ReadonlySet<string> = new Set<string>([
  ...RICH_UI_COMPONENT_KINDS,
  "degraded",
  "invalidated",
]);
const CONTAINER_SET: ReadonlySet<string> = new Set<string>(RICH_UI_CONTAINER_KINDS);
const decodeNodeResult = Schema.decodeUnknownResult(RichUiNodeSchema);
const encoder = new TextEncoder();

function isSafeRichUiText(value: string): boolean {
  if (value.includes("\0")) return false;
  if (
    KNOWN_HTML_TAG_PATTERN.test(value) ||
    CLOSING_TAG_PATTERN.test(value) ||
    TAG_WITH_ATTRS_OR_FRAGMENT_PATTERN.test(value) ||
    STANDALONE_TAG_PATTERN.test(value) ||
    HTML_COMMENT_OR_DECL_PATTERN.test(value)
  ) {
    return false;
  }
  return !(
    DANGEROUS_URI_PATTERN.test(value) ||
    INLINE_CSS_OR_SINK_PATTERN.test(value) ||
    EXECUTABLE_EXPR_PATTERN.test(value)
  );
}

function hasUnsafeClientContent(value: unknown, depth = 0): boolean {
  if (depth > 16) return true;
  if (typeof value === "string") return !isSafeRichUiText(value);
  if (Array.isArray(value)) return value.some((entry) => hasUnsafeClientContent(entry, depth + 1));
  if (Predicate.isObject(value)) {
    for (const key of Object.keys(value)) {
      if (DISALLOWED_KEYS.has(key) || /^on[A-Z]/.test(key) || !isSafeRichUiText(key)) return true;
      if (hasUnsafeClientContent(value[key], depth + 1)) return true;
    }
  }
  return false;
}

function exceedsClientPrimitiveLimit(tag: string, props: Record<string, unknown>): boolean {
  if (tag === "table") {
    const columns = Array.isArray(props.columns) ? props.columns : [];
    const rows = Array.isArray(props.rows) ? props.rows : [];
    if (columns.length > RICH_UI_TABLE_MAX_COLUMNS || rows.length > RICH_UI_TABLE_MAX_ROWS) {
      return true;
    }
    if (
      rows.some(
        (row) =>
          Predicate.isObject(row) &&
          Predicate.isObject(row.cells) &&
          Object.values(row.cells).some(
            (cell) => typeof cell === "string" && cell.length > RICH_UI_TABLE_MAX_CELL_CHARS,
          ),
      )
    ) {
      return true;
    }
    if (encoder.encode(JSON.stringify(props)).byteLength > RICH_UI_TABLE_MAX_BYTES) return true;
  } else if (tag === "chart") {
    const labels = Array.isArray(props.labels) ? props.labels : [];
    const series = Array.isArray(props.series) ? props.series : [];
    if (labels.length > RICH_UI_CHART_MAX_POINTS || series.length > RICH_UI_CHART_MAX_SERIES) {
      return true;
    }
    if (encoder.encode(JSON.stringify(props)).byteLength > RICH_UI_CHART_MAX_BYTES) return true;
  } else if (tag === "steps") {
    if (Array.isArray(props.steps) && props.steps.length > RICH_UI_STEPS_MAX_ITEMS) return true;
  } else if (tag === "excerpt") {
    if (typeof props.snippet === "string" && props.snippet.length > RICH_UI_EXCERPT_MAX_CHARS) {
      return true;
    }
  } else if (tag === "choice") {
    if (Array.isArray(props.options) && props.options.length > RICH_UI_CHOICE_MAX_OPTIONS) {
      return true;
    }
  }
  return false;
}

export function decodeValidatedRichNode(
  rawNode: unknown,
  depth = 1,
  countRef: { count: number } = { count: 0 },
):
  | { readonly ok: true; readonly node: RichUiNode }
  | {
      readonly ok: false;
      readonly id: string;
      readonly originalKind: string | null;
      readonly reason: RichComponentDegradeReason;
    } {
  if (!Array.isArray(rawNode) || rawNode.length < 2) {
    return {
      ok: false,
      id: `node-${countRef.count}`,
      originalKind: null,
      reason: "invalid_schema",
    };
  }
  const tag = typeof rawNode[0] === "string" ? rawNode[0] : null;
  const propsObj = Predicate.isObject(rawNode[1]) ? (rawNode[1] as Record<string, unknown>) : null;
  const id =
    typeof propsObj?.id === "string" && propsObj.id.trim().length > 0
      ? propsObj.id.trim()
      : `node-${countRef.count}`;

  if (tag === null || !KIND_SET.has(tag)) {
    return { ok: false, id, originalKind: tag, reason: "unsupported_primitive" };
  }
  if (depth > RICH_UI_VIEW_MAX_DEPTH) {
    return { ok: false, id, originalKind: tag, reason: "depth_limit_exceeded" };
  }
  countRef.count += 1;
  if (countRef.count > RICH_UI_VIEW_MAX_NODES) {
    return { ok: false, id, originalKind: tag, reason: "size_limit_exceeded" };
  }
  if (propsObj === null) {
    return { ok: false, id, originalKind: tag, reason: "invalid_schema" };
  }
  if (hasUnsafeClientContent(propsObj)) {
    return { ok: false, id, originalKind: tag, reason: "unsafe_content" };
  }
  if (exceedsClientPrimitiveLimit(tag, propsObj)) {
    return { ok: false, id, originalKind: tag, reason: "size_limit_exceeded" };
  }
  const decoded = decodeNodeResult(rawNode);
  if (Result.isFailure(decoded)) {
    return { ok: false, id, originalKind: tag, reason: "invalid_schema" };
  }
  if (!CONTAINER_SET.has(tag) && rawNode.length > 2) {
    return { ok: false, id, originalKind: tag, reason: "invalid_schema" };
  }
  return { ok: true, node: decoded.success };
}

export function validateSubmitStateForView(
  view: Pick<RichAnyView, "nodes" | "state">,
  button: RichButtonProps,
  stateValues: Readonly<Record<string, RichPrimitiveStateValue>>,
  resolve: MessageResolver = m,
): Readonly<Record<string, string>> {
  const errors: Record<string, string> = {};
  if (button.action[0] !== "@Submit") return errors;
  const include = button.action[1]?.include;
  const includeSet = include !== undefined ? new Set(include) : undefined;

  for (const node of collectRichUiNodes(view.nodes)) {
    if (node[0] === "choice") {
      const choice = node[1];
      if (includeSet !== undefined && !includeSet.has(choice.bind)) continue;
      const raw = stateValues[choice.bind];
      const count =
        choice.mode === "single"
          ? typeof raw === "string" && raw.length > 0
            ? 1
            : 0
          : Array.isArray(raw)
            ? raw.length
            : 0;
      const min = choice.min ?? 0;
      const max = choice.mode === "single" ? 1 : (choice.max ?? choice.options.length);
      if (count < min) {
        errors[choice.bind] =
          min === 1
            ? resolve(msg("Select at least 1 option."))
            : resolve(msg("Select at least {min} options.", { min }));
      } else if (count > max) {
        errors[choice.bind] = resolve(msg("Select at most {max} options.", { max }));
      }
    } else if (node[0] === "field") {
      const field = node[1];
      if (includeSet !== undefined && !includeSet.has(field.bind)) continue;
      const raw = stateValues[field.bind];
      const empty =
        raw === undefined || raw === null || (typeof raw === "string" && raw.trim().length === 0);
      if (empty) {
        if (field.required) {
          errors[field.bind] = resolve(msg("{label} is required.", { label: field.label }));
        }
        continue;
      }
      if (field.fieldType === "text" || field.fieldType === "textarea") {
        if (typeof raw !== "string" || !isSafeRichUiText(raw)) {
          errors[field.bind] = resolve(
            msg("{label} contains unsafe text.", { label: field.label }),
          );
        } else if (field.minLength !== undefined && raw.length < field.minLength) {
          errors[field.bind] = resolve(
            msg("{label} must be at least {min} characters.", {
              label: field.label,
              min: field.minLength,
            }),
          );
        } else if (field.maxLength !== undefined && raw.length > field.maxLength) {
          errors[field.bind] = resolve(
            msg("{label} must be at most {max} characters.", {
              label: field.label,
              max: field.maxLength,
            }),
          );
        }
      } else if (field.fieldType === "number" || field.fieldType === "range") {
        if (typeof raw !== "number" || !Number.isFinite(raw)) {
          errors[field.bind] = resolve(
            msg("{label} must be a valid number.", { label: field.label }),
          );
        } else if (field.min !== undefined && raw < field.min) {
          errors[field.bind] = resolve(
            msg("{label} must be at least {min}.", { label: field.label, min: field.min }),
          );
        } else if (field.max !== undefined && raw > field.max) {
          errors[field.bind] = resolve(
            msg("{label} must be at most {max}.", { label: field.label, max: field.max }),
          );
        }
      }
    }
  }
  return errors;
}
