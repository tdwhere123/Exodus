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
  RICH_UI_VIEW_MAX_BYTES,
  RICH_UI_VIEW_MAX_DEPTH,
  RICH_UI_VIEW_MAX_NODES,
  RichArtifactProps,
  RichBadgeProps,
  RichButtonProps,
  RichCardProps,
  RichChartProps,
  RichChoiceProps,
  RichComponentId,
  RichDividerProps,
  RichExcerptProps,
  RichFieldProps,
  RichGridProps,
  RichMetricProps,
  RichStackProps,
  RichStepsProps,
  RichTableProps,
  RichTabsProps,
  RichTextProps,
  type RichComponentDegradeReason,
  type RichDegradedNode,
  type RichUiContainerKind,
  type RichUiNode,
  type RichUiPersistedNode,
  type RichUiPrimitiveKind,
  type RichViewCreateError,
} from "@exodus/contracts/content";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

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
const RAW_HOST_DISK_PATH_PATTERN =
  /(?:^|[\s"'`])(?:\/(?:etc|var|tmp|opt|usr|home|Users|System|Library)\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\)/;

export const DISALLOWED_PROP_KEYS = new Set([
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

const textEncoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function isSafeRichUiText(value: string): boolean {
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

function isSafeRichPreviewText(value: string): boolean {
  return isSafeRichUiText(value) && !RAW_HOST_DISK_PATH_PATTERN.test(value);
}

const COMPONENT_KIND_SET: ReadonlySet<string> = new Set<string>(RICH_UI_COMPONENT_KINDS);
const CONTAINER_KIND_SET: ReadonlySet<string> = new Set<string>(RICH_UI_CONTAINER_KINDS);

function isRichUiPrimitiveKind(tag: unknown): tag is RichUiPrimitiveKind {
  return typeof tag === "string" && COMPONENT_KIND_SET.has(tag);
}

export function isRichUiContainerKind(tag: unknown): tag is RichUiContainerKind {
  return typeof tag === "string" && CONTAINER_KIND_SET.has(tag);
}

const propsDecoders: Record<
  RichUiPrimitiveKind,
  (raw: unknown) => Result.Result<Record<string, unknown>, unknown>
> = {
  stack: Schema.decodeUnknownResult(RichStackProps),
  grid: Schema.decodeUnknownResult(RichGridProps),
  card: Schema.decodeUnknownResult(RichCardProps),
  tabs: Schema.decodeUnknownResult(RichTabsProps),
  divider: Schema.decodeUnknownResult(RichDividerProps),
  text: Schema.decodeUnknownResult(RichTextProps),
  badge: Schema.decodeUnknownResult(RichBadgeProps),
  metric: Schema.decodeUnknownResult(RichMetricProps),
  table: Schema.decodeUnknownResult(RichTableProps),
  chart: Schema.decodeUnknownResult(RichChartProps),
  steps: Schema.decodeUnknownResult(RichStepsProps),
  excerpt: Schema.decodeUnknownResult(RichExcerptProps),
  artifact: Schema.decodeUnknownResult(RichArtifactProps),
  field: Schema.decodeUnknownResult(RichFieldProps),
  choice: Schema.decodeUnknownResult(RichChoiceProps),
  button: Schema.decodeUnknownResult(RichButtonProps),
};

function hasUnsafePropTree(value: unknown, depth = 0): boolean {
  if (depth > 16) return true;
  if (typeof value === "string") return !isSafeRichUiText(value);
  if (Array.isArray(value)) return value.some((item) => hasUnsafePropTree(item, depth + 1));
  if (Predicate.isObject(value)) {
    for (const key of Object.keys(value)) {
      if (DISALLOWED_PROP_KEYS.has(key) || /^on[A-Z]/.test(key) || !isSafeRichUiText(key)) {
        return true;
      }
      if (hasUnsafePropTree(value[key], depth + 1)) return true;
    }
  }
  return false;
}

function validateTabsSemantics(props: Record<string, unknown>): RichComponentDegradeReason | null {
  const items = props.items as ReadonlyArray<{ id: string }>;
  if (items.length === 0 || items.length > 16) return "size_limit_exceeded";
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) return "invalid_schema";
    ids.add(item.id);
  }
  if (typeof props.defaultTab === "string" && !ids.has(props.defaultTab)) return "invalid_schema";
  return null;
}

function validateTableSemantics(props: Record<string, unknown>): RichComponentDegradeReason | null {
  const columns = props.columns as ReadonlyArray<{ key: string }>;
  const rows = props.rows as ReadonlyArray<{ rowId: string; cells: Record<string, unknown> }>;
  if (
    columns.length === 0 ||
    columns.length > RICH_UI_TABLE_MAX_COLUMNS ||
    rows.length > RICH_UI_TABLE_MAX_ROWS
  ) {
    return columns.length === 0 ? "invalid_schema" : "size_limit_exceeded";
  }
  const colKeys = new Set<string>();
  for (const col of columns) {
    if (colKeys.has(col.key)) return "invalid_schema";
    colKeys.add(col.key);
  }
  const rowIds = new Set<string>();
  for (const row of rows) {
    if (rowIds.has(row.rowId)) return "invalid_schema";
    rowIds.add(row.rowId);
    for (const [key, cell] of Object.entries(row.cells)) {
      if (!colKeys.has(key)) return "invalid_schema";
      if (typeof cell === "string" && cell.length > RICH_UI_TABLE_MAX_CELL_CHARS) {
        return "size_limit_exceeded";
      }
    }
  }
  const defaultSort = props.defaultSort as { columnKey: string } | undefined;
  if (defaultSort !== undefined && !colKeys.has(defaultSort.columnKey)) return "invalid_schema";
  return utf8ByteLength(JSON.stringify(props)) > RICH_UI_TABLE_MAX_BYTES
    ? "size_limit_exceeded"
    : null;
}

function validateChartSemantics(props: Record<string, unknown>): RichComponentDegradeReason | null {
  const labels = props.labels as ReadonlyArray<string>;
  const series = props.series as ReadonlyArray<{ values: ReadonlyArray<number | null> }>;
  if (
    labels.length === 0 ||
    labels.length > RICH_UI_CHART_MAX_POINTS ||
    series.length === 0 ||
    series.length > RICH_UI_CHART_MAX_SERIES
  ) {
    return labels.length === 0 || series.length === 0 ? "invalid_schema" : "size_limit_exceeded";
  }
  for (const s of series) {
    if (s.values.length !== labels.length) return "invalid_schema";
  }
  if (props.chartType === "donut") {
    if (series.length !== 1) return "invalid_schema";
    let hasPositive = false;
    for (const value of series[0]!.values) {
      if (value !== null && value < 0) return "invalid_schema";
      if (value !== null && value > 0) hasPositive = true;
    }
    if (!hasPositive) return "invalid_schema";
  }
  return utf8ByteLength(JSON.stringify(props)) > RICH_UI_CHART_MAX_BYTES
    ? "size_limit_exceeded"
    : null;
}

function validateExcerptSemantics(
  props: Record<string, unknown>,
): RichComponentDegradeReason | null {
  if ((props.snippet as string).length > RICH_UI_EXCERPT_MAX_CHARS) return "size_limit_exceeded";
  const range = props.range as
    | { startLine?: number; endLine?: number; startOffset?: number; endOffset?: number }
    | undefined;
  if (range !== undefined) {
    if (
      range.startLine !== undefined &&
      range.endLine !== undefined &&
      range.endLine < range.startLine
    ) {
      return "invalid_schema";
    }
    if (
      range.startOffset !== undefined &&
      range.endOffset !== undefined &&
      range.endOffset < range.startOffset
    ) {
      return "invalid_schema";
    }
  }
  return null;
}

function validateFieldSemantics(props: Record<string, unknown>): RichComponentDegradeReason | null {
  const fieldType = props.fieldType as string;
  const defaultValue = props.defaultValue;
  if (fieldType === "text" || fieldType === "textarea") {
    if (defaultValue !== undefined && typeof defaultValue !== "string") return "invalid_schema";
    const minLen = props.minLength as number | undefined;
    const maxLen = props.maxLength as number | undefined;
    if (minLen !== undefined && maxLen !== undefined && minLen > maxLen) return "invalid_schema";
    if (typeof defaultValue === "string") {
      if (minLen !== undefined && defaultValue.length < minLen) return "invalid_schema";
      if (maxLen !== undefined && defaultValue.length > maxLen) return "invalid_schema";
    }
  } else if (fieldType === "number" || fieldType === "range") {
    const min = props.min as number | undefined;
    const max = props.max as number | undefined;
    const step = props.step as number | undefined;
    if (step !== undefined && step <= 0) return "invalid_schema";
    if (fieldType === "range" && (min === undefined || max === undefined || min >= max)) {
      return "invalid_schema";
    }
    if (min !== undefined && max !== undefined && min > max) return "invalid_schema";
    if (defaultValue !== undefined && typeof defaultValue !== "number") return "invalid_schema";
    if (typeof defaultValue === "number") {
      if (min !== undefined && defaultValue < min) return "invalid_schema";
      if (max !== undefined && defaultValue > max) return "invalid_schema";
    }
  } else if (fieldType === "checkbox" || fieldType === "toggle") {
    if (defaultValue !== undefined && typeof defaultValue !== "boolean") return "invalid_schema";
  } else if (fieldType === "select") {
    const options = props.options as ReadonlyArray<{ value: string }> | undefined;
    if (options === undefined || options.length === 0 || options.length > 64) {
      return options !== undefined && options.length > 64
        ? "size_limit_exceeded"
        : "invalid_schema";
    }
    const values = new Set<string>();
    for (const opt of options) {
      if (values.has(opt.value)) return "invalid_schema";
      values.add(opt.value);
    }
    if (
      defaultValue !== undefined &&
      (typeof defaultValue !== "string" || !values.has(defaultValue))
    ) {
      return "invalid_schema";
    }
  }
  return null;
}

function validateChoiceSemantics(
  props: Record<string, unknown>,
): RichComponentDegradeReason | null {
  const options = props.options as ReadonlyArray<{ optionId: string }>;
  if (options.length === 0) return "invalid_schema";
  if (options.length > RICH_UI_CHOICE_MAX_OPTIONS) return "size_limit_exceeded";
  const optionIds = new Set<string>();
  for (const opt of options) {
    if (optionIds.has(opt.optionId)) return "invalid_schema";
    optionIds.add(opt.optionId);
  }
  const min = props.min as number | undefined;
  const max = props.max as number | undefined;
  if (min !== undefined && max !== undefined && min > max) return "invalid_schema";
  if (props.mode === "single" && max !== undefined && max > 1) return "invalid_schema";
  if (min !== undefined && min > options.length) return "invalid_schema";
  return null;
}

function validatePrimitiveSemantics(
  tag: RichUiPrimitiveKind,
  props: Record<string, unknown>,
): RichComponentDegradeReason | null {
  switch (tag) {
    case "tabs":
      return validateTabsSemantics(props);
    case "text":
      if (props.text === undefined && props.bind === undefined) return "invalid_schema";
      return typeof props.text === "string" && props.text.length > 4_000
        ? "size_limit_exceeded"
        : null;
    case "metric":
      return typeof props.ratio === "number" && (props.ratio < 0 || props.ratio > 1)
        ? "invalid_schema"
        : null;
    case "table":
      return validateTableSemantics(props);
    case "chart":
      return validateChartSemantics(props);
    case "steps": {
      const steps = props.steps as ReadonlyArray<unknown>;
      return steps.length === 0
        ? "invalid_schema"
        : steps.length > RICH_UI_STEPS_MAX_ITEMS
          ? "size_limit_exceeded"
          : null;
    }
    case "excerpt":
      return validateExcerptSemantics(props);
    case "artifact":
      if (typeof props.title === "string" && !isSafeRichPreviewText(props.title))
        return "unsafe_content";
      if (typeof props.summary === "string" && !isSafeRichPreviewText(props.summary))
        return "unsafe_content";
      return null;
    case "field":
      return validateFieldSemantics(props);
    case "choice":
      return validateChoiceSemantics(props);
    default:
      return null;
  }
}

function makeDegradedNode(
  id: RichComponentId,
  originalKind: string | null,
  reason: RichComponentDegradeReason,
  message?: string,
): RichDegradedNode {
  return [
    "degraded",
    {
      id,
      originalKind:
        originalKind !== null && originalKind.trim().length > 0 && isSafeRichUiText(originalKind)
          ? originalKind.slice(0, 64)
          : null,
      reason,
      ...(message !== undefined && isSafeRichUiText(message)
        ? { message: message.slice(0, 200) }
        : {}),
    },
  ];
}

interface ParseContext {
  nodeCount: number;
  maxNodesExceeded: boolean;
  readonly seenIds: Set<string>;
  nextAutoId: number;
}

function allocateNodeId(rawProps: Record<string, unknown> | undefined, ctx: ParseContext) {
  const rawId = rawProps?.id;
  if (
    typeof rawId === "string" &&
    rawId.trim().length > 0 &&
    rawId.length <= 128 &&
    isSafeRichUiText(rawId)
  ) {
    const trimmed = rawId.trim();
    if (ctx.seenIds.has(trimmed)) {
      let suffix = 1;
      while (ctx.seenIds.has(`${trimmed}-dup-${suffix}`)) suffix += 1;
      const fallback = RichComponentId.make(`${trimmed}-dup-${suffix}`);
      ctx.seenIds.add(fallback);
      return { id: fallback, duplicate: true };
    }
    ctx.seenIds.add(trimmed);
    return { id: RichComponentId.make(trimmed), duplicate: false };
  }
  let generated = `n-${ctx.nextAutoId++}`;
  while (ctx.seenIds.has(generated)) generated = `n-${ctx.nextAutoId++}`;
  ctx.seenIds.add(generated);
  return { id: RichComponentId.make(generated), duplicate: false };
}

function parseSingleNode(raw: unknown, depth: number, ctx: ParseContext): RichUiPersistedNode {
  if (ctx.nodeCount >= RICH_UI_VIEW_MAX_NODES) {
    ctx.maxNodesExceeded = true;
    return makeDegradedNode(
      allocateNodeId(undefined, ctx).id,
      null,
      "size_limit_exceeded",
      "View node budget exceeded.",
    );
  }
  ctx.nodeCount += 1;

  if (!Array.isArray(raw) || raw.length === 0) {
    return makeDegradedNode(
      allocateNodeId(undefined, ctx).id,
      null,
      "invalid_schema",
      "Node must be a non-empty [tag, props, ...] tuple.",
    );
  }

  const rawTag = raw[0];
  const originalKind = typeof rawTag === "string" ? rawTag : null;
  if (!isRichUiPrimitiveKind(rawTag)) {
    const candidateProps = Predicate.isObject(raw[1])
      ? (raw[1] as Record<string, unknown>)
      : undefined;
    return makeDegradedNode(
      allocateNodeId(candidateProps, ctx).id,
      originalKind,
      "unsupported_primitive",
      "Unsupported UI primitive.",
    );
  }

  let rawPropsObj: Record<string, unknown>;
  let rawChildren: ReadonlyArray<unknown> = [];
  if (raw.length === 1) {
    rawPropsObj = {};
  } else if (rawTag === "text" && typeof raw[1] === "string") {
    rawPropsObj = { text: raw[1] };
    rawChildren = raw.slice(2);
  } else if (isRichUiContainerKind(rawTag) && Array.isArray(raw[1])) {
    rawPropsObj = {};
    rawChildren = raw.slice(1);
  } else if (Predicate.isObject(raw[1])) {
    rawPropsObj = raw[1] as Record<string, unknown>;
    rawChildren = raw.slice(2);
  } else {
    return makeDegradedNode(
      allocateNodeId(undefined, ctx).id,
      originalKind,
      "invalid_schema",
      "Second tuple element must be a props object.",
    );
  }

  const { id, duplicate } = allocateNodeId(rawPropsObj, ctx);
  if (duplicate)
    return makeDegradedNode(id, originalKind, "duplicate_component_id", "Duplicate node id.");
  if (depth > RICH_UI_VIEW_MAX_DEPTH)
    return makeDegradedNode(
      id,
      originalKind,
      "depth_limit_exceeded",
      "Maximum nesting depth exceeded.",
    );
  if (hasUnsafePropTree(rawPropsObj))
    return makeDegradedNode(id, originalKind, "unsafe_content", "Disallowed markup or prop key.");
  if (!isRichUiContainerKind(rawTag) && rawChildren.length > 0) {
    return makeDegradedNode(
      id,
      originalKind,
      "invalid_schema",
      `Leaf primitive "${rawTag}" cannot accept children.`,
    );
  }

  const normalizedRawProps: Record<string, unknown> = { ...rawPropsObj, id };
  if (
    rawTag === "grid" &&
    typeof normalizedRawProps.cols === "string" &&
    ["1", "2", "3", "4"].includes(normalizedRawProps.cols)
  ) {
    normalizedRawProps.cols = Number(normalizedRawProps.cols);
  }
  if (
    rawTag === "field" &&
    normalizedRawProps.fieldType === "select" &&
    Array.isArray(normalizedRawProps.options)
  ) {
    normalizedRawProps.options = normalizedRawProps.options.map((opt) =>
      typeof opt === "string" ? { value: opt, label: opt } : opt,
    );
  }
  if (rawTag === "excerpt" && normalizedRawProps.author === "user") {
    normalizedRawProps.author = { kind: "user" };
  }

  const decoded = propsDecoders[rawTag](normalizedRawProps);
  if (Result.isFailure(decoded))
    return makeDegradedNode(id, originalKind, "invalid_schema", `Invalid props for "${rawTag}".`);

  const semanticFailure = validatePrimitiveSemantics(rawTag, decoded.success);
  if (semanticFailure !== null)
    return makeDegradedNode(
      id,
      originalKind,
      semanticFailure,
      `Invalid "${rawTag}" configuration.`,
    );

  if (isRichUiContainerKind(rawTag)) {
    const parsedChildren = rawChildren.map((child) => parseSingleNode(child, depth + 1, ctx));
    return [rawTag, decoded.success, ...parsedChildren] as unknown as RichUiPersistedNode;
  }
  return [rawTag, decoded.success] as unknown as RichUiPersistedNode;
}

export function parseRichViewNodes(
  rawNodes: unknown,
):
  | { readonly ok: true; readonly nodes: ReadonlyArray<RichUiPersistedNode> }
  | { readonly ok: false; readonly error: RichViewCreateError } {
  if (!Array.isArray(rawNodes))
    return { ok: false, error: { _tag: "invalid_view", reason: "nodes_not_array" } };
  if (rawNodes.length === 0)
    return { ok: false, error: { _tag: "invalid_view", reason: "empty_nodes" } };
  if (utf8ByteLength(JSON.stringify(rawNodes)) > RICH_UI_VIEW_MAX_BYTES) {
    return { ok: false, error: { _tag: "invalid_view", reason: "view_size_exceeded" } };
  }
  const ctx: ParseContext = {
    nodeCount: 0,
    maxNodesExceeded: false,
    seenIds: new Set(),
    nextAutoId: 1,
  };
  const nodes = rawNodes.map((raw) => parseSingleNode(raw, 1, ctx));
  if (ctx.maxNodesExceeded)
    return { ok: false, error: { _tag: "invalid_view", reason: "too_many_nodes" } };
  return { ok: true, nodes };
}

export function collectRichUiNodes(
  nodes: ReadonlyArray<RichUiNode>,
  out: Array<RichUiNode> = [],
): ReadonlyArray<RichUiNode> {
  for (const node of nodes) {
    out.push(node);
    if (isRichUiContainerKind(node[0])) {
      collectRichUiNodes(node.slice(2) as ReadonlyArray<RichUiNode>, out);
    }
  }
  return out;
}

export function findRichUiNodeById(
  nodes: ReadonlyArray<RichUiNode>,
  componentId: string,
): RichUiNode | undefined {
  for (const node of nodes) {
    if (node[1].id === componentId) return node;
    if (isRichUiContainerKind(node[0])) {
      const match = findRichUiNodeById(node.slice(2) as ReadonlyArray<RichUiNode>, componentId);
      if (match !== undefined) return match;
    }
  }
  return undefined;
}

export function hasRenderableRichComponent(nodes: ReadonlyArray<RichUiNode>): boolean {
  for (const node of nodes) {
    if (node[0] === "degraded") continue;
    if (isRichUiContainerKind(node[0])) {
      if (hasRenderableRichComponent(node.slice(2) as ReadonlyArray<RichUiNode>)) return true;
      continue;
    }
    return true;
  }
  return false;
}

export function extractDegradedRichComponentIds(
  nodes: ReadonlyArray<RichUiNode>,
): ReadonlyArray<RichComponentId> {
  return collectRichUiNodes(nodes)
    .filter((node): node is RichDegradedNode => node[0] === "degraded")
    .map((node) => node[1].id);
}

export function extractReferencedSourcesFromNodes(
  nodes: ReadonlyArray<RichUiNode>,
): ReadonlyArray<SourceRevisionRef> {
  const refs = new Map<string, SourceRevisionRef>();
  const addRef = (ref: SourceRevisionRef | undefined) => {
    if (ref !== undefined) refs.set(`${ref.sourceId}:${ref.revision}`, ref);
  };
  for (const node of collectRichUiNodes(nodes)) {
    if (node[0] === "excerpt" || node[0] === "artifact" || node[0] === "invalidated") {
      addRef(node[1].sourceRef);
    } else if (
      node[0] === "button" &&
      (node[1].action[0] === "@OpenArtifact" || node[1].action[0] === "@JumpSource")
    ) {
      addRef(node[1].action[1]?.sourceRef);
    }
  }
  return [...refs.values()];
}
