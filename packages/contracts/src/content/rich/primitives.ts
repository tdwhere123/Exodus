import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import {
  SourceAuthor,
  SourceResourceMetadata,
  SourceRevisionRef,
} from "../../source/catalog/sources.ts";
import { RichComponentId } from "./identifiers.ts";

export const RICH_UI_COMPONENT_KINDS = [
  "stack",
  "grid",
  "card",
  "tabs",
  "divider",
  "text",
  "badge",
  "metric",
  "table",
  "chart",
  "steps",
  "excerpt",
  "artifact",
  "field",
  "choice",
  "button",
] as const;

export const RICH_UI_CONTAINER_KINDS = ["stack", "grid", "card", "tabs"] as const;

export type RichUiPrimitiveKind = (typeof RICH_UI_COMPONENT_KINDS)[number];
export type RichUiContainerKind = (typeof RICH_UI_CONTAINER_KINDS)[number];

export const RICH_UI_VIEW_MAX_BYTES = 262_144;
export const RICH_UI_VIEW_MAX_NODES = 128;
export const RICH_UI_VIEW_MAX_DEPTH = 10;
export const RICH_UI_STATE_MAX_KEYS = 64;
export const RICH_UI_STATE_MAX_BYTES = 32_768;
export const RICH_UI_TABLE_MAX_COLUMNS = 16;
export const RICH_UI_TABLE_MAX_ROWS = 200;
export const RICH_UI_TABLE_MAX_CELL_CHARS = 512;
export const RICH_UI_TABLE_MAX_BYTES = 65_536;
export const RICH_UI_CHART_MAX_POINTS = 48;
export const RICH_UI_CHART_MAX_SERIES = 6;
export const RICH_UI_CHART_MAX_BYTES = 16_384;
export const RICH_UI_STEPS_MAX_ITEMS = 24;
export const RICH_UI_EXCERPT_MAX_CHARS = 2_000;
export const RICH_UI_CHOICE_MAX_OPTIONS = 24;

export const RichPrimitiveScalar = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
]);
export type RichPrimitiveScalar = typeof RichPrimitiveScalar.Type;

export const RichPrimitiveStateValue = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
  Schema.Array(Schema.String),
]);
export type RichPrimitiveStateValue = typeof RichPrimitiveStateValue.Type;

export const RichPrimitiveStateMap = Schema.Record(Schema.String, RichPrimitiveStateValue);
export type RichPrimitiveStateMap = typeof RichPrimitiveStateMap.Type;

const strictRichStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const RichUiGap = Schema.Literals(["xs", "sm", "md"]);
export type RichUiGap = typeof RichUiGap.Type;

export const RichUiAlign = Schema.Literals(["start", "center", "end", "stretch"]);
export type RichUiAlign = typeof RichUiAlign.Type;

export const RichStackProps = strictRichStruct({
  id: RichComponentId,
  dir: Schema.optionalKey(Schema.Literals(["v", "h"])),
  gap: Schema.optionalKey(RichUiGap),
  align: Schema.optionalKey(RichUiAlign),
  wrap: Schema.optionalKey(Schema.Boolean),
});
export type RichStackProps = typeof RichStackProps.Type;

export const RichGridProps = strictRichStruct({
  id: RichComponentId,
  cols: Schema.optionalKey(Schema.Literals([1, 2, 3, 4, "auto"])),
  gap: Schema.optionalKey(RichUiGap),
});
export type RichGridProps = typeof RichGridProps.Type;

export const RichCardProps = strictRichStruct({
  id: RichComponentId,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  subtitle: Schema.optionalKey(TrimmedNonEmptyString),
  tone: Schema.optionalKey(Schema.Literals(["default", "subtle"])),
});
export type RichCardProps = typeof RichCardProps.Type;

export const RichTabItem = strictRichStruct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
});
export type RichTabItem = typeof RichTabItem.Type;

export const RichTabsProps = strictRichStruct({
  id: RichComponentId,
  bind: Schema.optionalKey(TrimmedNonEmptyString),
  defaultTab: Schema.optionalKey(TrimmedNonEmptyString),
  items: Schema.Array(RichTabItem),
});
export type RichTabsProps = typeof RichTabsProps.Type;

export const RichDividerProps = strictRichStruct({
  id: RichComponentId,
  label: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RichDividerProps = typeof RichDividerProps.Type;

export const RichTextVariant = Schema.Literals(["body", "muted", "caption", "title", "code"]);
export type RichTextVariant = typeof RichTextVariant.Type;

export const RichTextProps = strictRichStruct({
  id: RichComponentId,
  text: Schema.optionalKey(Schema.String),
  bind: Schema.optionalKey(TrimmedNonEmptyString),
  label: Schema.optionalKey(TrimmedNonEmptyString),
  variant: Schema.optionalKey(RichTextVariant),
  mono: Schema.optionalKey(Schema.Boolean),
  copyable: Schema.optionalKey(Schema.Boolean),
});
export type RichTextProps = typeof RichTextProps.Type;

export const RichBadgeTone = Schema.Literals([
  "neutral",
  "accent",
  "success",
  "warning",
  "error",
  "info",
]);
export type RichBadgeTone = typeof RichBadgeTone.Type;

export const RichBadgeProps = strictRichStruct({
  id: RichComponentId,
  label: TrimmedNonEmptyString,
  tone: Schema.optionalKey(RichBadgeTone),
});
export type RichBadgeProps = typeof RichBadgeProps.Type;

export const RichMetricProps = strictRichStruct({
  id: RichComponentId,
  label: TrimmedNonEmptyString,
  value: Schema.Union([TrimmedNonEmptyString, Schema.Finite]),
  unit: Schema.optionalKey(TrimmedNonEmptyString),
  delta: Schema.optionalKey(Schema.Union([TrimmedNonEmptyString, Schema.Finite])),
  trend: Schema.optionalKey(Schema.Literals(["up", "down", "neutral"])),
  baseline: Schema.optionalKey(Schema.Union([TrimmedNonEmptyString, Schema.Finite])),
  ratio: Schema.optionalKey(Schema.Finite),
});
export type RichMetricProps = typeof RichMetricProps.Type;

export const RichTableValueType = Schema.Literals(["text", "number", "boolean", "date"]);
export type RichTableValueType = typeof RichTableValueType.Type;

export const RichTableColumnAlign = Schema.Literals(["left", "center", "right"]);
export type RichTableColumnAlign = typeof RichTableColumnAlign.Type;

export const RichTableColumn = strictRichStruct({
  key: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  align: Schema.optionalKey(RichTableColumnAlign),
  sortable: Schema.optionalKey(Schema.Boolean),
  valueType: Schema.optionalKey(RichTableValueType),
});
export type RichTableColumn = typeof RichTableColumn.Type;

export const RichTableCellValue = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
]);
export type RichTableCellValue = typeof RichTableCellValue.Type;

export const RichTableRow = strictRichStruct({
  rowId: TrimmedNonEmptyString,
  cells: Schema.Record(Schema.String, RichTableCellValue),
});
export type RichTableRow = typeof RichTableRow.Type;

export const RichTableSortSpec = strictRichStruct({
  columnKey: TrimmedNonEmptyString,
  direction: Schema.Literals(["asc", "desc"]),
});
export type RichTableSortSpec = typeof RichTableSortSpec.Type;

export const RichTableProps = strictRichStruct({
  id: RichComponentId,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  subtitle: Schema.optionalKey(TrimmedNonEmptyString),
  columns: Schema.Array(RichTableColumn),
  rows: Schema.Array(RichTableRow),
  sortKey: Schema.optionalKey(TrimmedNonEmptyString),
  sortDirKey: Schema.optionalKey(TrimmedNonEmptyString),
  filterKey: Schema.optionalKey(TrimmedNonEmptyString),
  defaultSort: Schema.optionalKey(RichTableSortSpec),
  filterable: Schema.optionalKey(Schema.Boolean),
  filterPlaceholder: Schema.optionalKey(TrimmedNonEmptyString),
  maxVisibleRows: Schema.optionalKey(PositiveInt),
});
export type RichTableProps = typeof RichTableProps.Type;

export const RichChartType = Schema.Literals([
  "line",
  "area",
  "bar",
  "horizontal_bar",
  "donut",
  "sparkline",
]);
export type RichChartType = typeof RichChartType.Type;

export const RichChartSeries = strictRichStruct({
  seriesId: Schema.optionalKey(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  values: Schema.Array(Schema.NullOr(Schema.Finite)),
});
export type RichChartSeries = typeof RichChartSeries.Type;

export const RichChartProps = strictRichStruct({
  id: RichComponentId,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  subtitle: Schema.optionalKey(TrimmedNonEmptyString),
  chartType: RichChartType,
  labels: Schema.Array(TrimmedNonEmptyString),
  series: Schema.Array(RichChartSeries),
  unit: Schema.optionalKey(TrimmedNonEmptyString),
  showLegend: Schema.optionalKey(Schema.Boolean),
});
export type RichChartProps = typeof RichChartProps.Type;

export const RichStepStatus = Schema.Literals(["done", "active", "waiting", "failed"]);
export type RichStepStatus = typeof RichStepStatus.Type;

export const RichStepItem = strictRichStruct({
  stepId: Schema.optionalKey(TrimmedNonEmptyString),
  title: TrimmedNonEmptyString,
  status: RichStepStatus,
  description: Schema.optionalKey(TrimmedNonEmptyString),
  meta: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RichStepItem = typeof RichStepItem.Type;

export const RichStepsProps = strictRichStruct({
  id: RichComponentId,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  subtitle: Schema.optionalKey(TrimmedNonEmptyString),
  steps: Schema.Array(RichStepItem),
});
export type RichStepsProps = typeof RichStepsProps.Type;

export const RichExcerptRange = strictRichStruct({
  startLine: Schema.optionalKey(PositiveInt),
  endLine: Schema.optionalKey(PositiveInt),
  startOffset: Schema.optionalKey(NonNegativeInt),
  endOffset: Schema.optionalKey(NonNegativeInt),
  anchor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RichExcerptRange = typeof RichExcerptRange.Type;

export const RichExcerptProps = strictRichStruct({
  id: RichComponentId,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  sourceRef: SourceRevisionRef,
  author: SourceAuthor,
  snippet: TrimmedNonEmptyString,
  range: Schema.optionalKey(RichExcerptRange),
  sourceLabel: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RichExcerptProps = typeof RichExcerptProps.Type;

export const RichArtifactPreviewMode = Schema.Literals(["file", "diff", "table"]);
export type RichArtifactPreviewMode = typeof RichArtifactPreviewMode.Type;

export const RichArtifactProps = strictRichStruct({
  id: RichComponentId,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  summary: Schema.optionalKey(TrimmedNonEmptyString),
  sourceRef: SourceRevisionRef,
  previewMode: Schema.optionalKey(RichArtifactPreviewMode),
  metadata: Schema.optionalKey(SourceResourceMetadata),
});
export type RichArtifactProps = typeof RichArtifactProps.Type;

export const RichFieldType = Schema.Literals([
  "text",
  "textarea",
  "number",
  "select",
  "checkbox",
  "toggle",
  "range",
]);
export type RichFieldType = typeof RichFieldType.Type;

export const RichFieldSelectOption = strictRichStruct({
  value: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
});
export type RichFieldSelectOption = typeof RichFieldSelectOption.Type;

export const RichFieldProps = strictRichStruct({
  id: RichComponentId,
  name: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  fieldType: RichFieldType,
  bind: TrimmedNonEmptyString,
  required: Schema.optionalKey(Schema.Boolean),
  placeholder: Schema.optionalKey(TrimmedNonEmptyString),
  helpText: Schema.optionalKey(TrimmedNonEmptyString),
  defaultValue: Schema.optionalKey(RichPrimitiveScalar),
  options: Schema.optionalKey(Schema.Array(RichFieldSelectOption)),
  min: Schema.optionalKey(Schema.Finite),
  max: Schema.optionalKey(Schema.Finite),
  step: Schema.optionalKey(Schema.Finite),
  minLength: Schema.optionalKey(NonNegativeInt),
  maxLength: Schema.optionalKey(PositiveInt),
  disabled: Schema.optionalKey(Schema.Boolean),
});
export type RichFieldProps = typeof RichFieldProps.Type;

export const RichChoiceOption = strictRichStruct({
  optionId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  badge: Schema.optionalKey(TrimmedNonEmptyString),
  description: Schema.optionalKey(TrimmedNonEmptyString),
  summary: Schema.optionalKey(TrimmedNonEmptyString),
  points: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  recommended: Schema.optionalKey(Schema.Boolean),
  disabled: Schema.optionalKey(Schema.Boolean),
});
export type RichChoiceOption = typeof RichChoiceOption.Type;

export const RichChoiceProps = strictRichStruct({
  id: RichComponentId,
  name: Schema.optionalKey(TrimmedNonEmptyString),
  bind: TrimmedNonEmptyString,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  mode: Schema.Literals(["single", "multiple"]),
  layout: Schema.optionalKey(Schema.Literals(["list", "compare"])),
  options: Schema.Array(RichChoiceOption),
  min: Schema.optionalKey(NonNegativeInt),
  max: Schema.optionalKey(PositiveInt),
});
export type RichChoiceProps = typeof RichChoiceProps.Type;

export const RichSetActionTuple = Schema.Tuple([
  Schema.Literal("@Set"),
  TrimmedNonEmptyString,
  RichPrimitiveStateValue,
]);
export type RichSetActionTuple = typeof RichSetActionTuple.Type;

export const RichToggleActionTuple = Schema.Union([
  Schema.Tuple([Schema.Literal("@Toggle"), TrimmedNonEmptyString]),
  Schema.Tuple([Schema.Literal("@Toggle"), TrimmedNonEmptyString, TrimmedNonEmptyString]),
]);
export type RichToggleActionTuple = typeof RichToggleActionTuple.Type;

export const RichResetActionTuple = Schema.Union([
  Schema.Tuple([Schema.Literal("@Reset")]),
  Schema.Tuple([Schema.Literal("@Reset"), TrimmedNonEmptyString]),
]);
export type RichResetActionTuple = typeof RichResetActionTuple.Type;

export const RichSubmitActionOptions = strictRichStruct({
  include: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  actionKind: Schema.optionalKey(Schema.Literals(["submit", "continue"])),
  confirmText: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RichSubmitActionOptions = typeof RichSubmitActionOptions.Type;

export const RichSubmitActionTuple = Schema.Union([
  Schema.Tuple([Schema.Literal("@Submit")]),
  Schema.Tuple([Schema.Literal("@Submit"), RichSubmitActionOptions]),
]);
export type RichSubmitActionTuple = typeof RichSubmitActionTuple.Type;

export const RichOpenArtifactActionOptions = strictRichStruct({
  targetId: Schema.optionalKey(RichComponentId),
  sourceRef: Schema.optionalKey(SourceRevisionRef),
  previewMode: Schema.optionalKey(RichArtifactPreviewMode),
});
export type RichOpenArtifactActionOptions = typeof RichOpenArtifactActionOptions.Type;

export const RichOpenArtifactActionTuple = Schema.Union([
  Schema.Tuple([Schema.Literal("@OpenArtifact")]),
  Schema.Tuple([Schema.Literal("@OpenArtifact"), RichOpenArtifactActionOptions]),
]);
export type RichOpenArtifactActionTuple = typeof RichOpenArtifactActionTuple.Type;

export const RichJumpSourceActionOptions = strictRichStruct({
  targetId: Schema.optionalKey(RichComponentId),
  sourceRef: Schema.optionalKey(SourceRevisionRef),
});
export type RichJumpSourceActionOptions = typeof RichJumpSourceActionOptions.Type;

export const RichJumpSourceActionTuple = Schema.Union([
  Schema.Tuple([Schema.Literal("@JumpSource")]),
  Schema.Tuple([Schema.Literal("@JumpSource"), RichJumpSourceActionOptions]),
]);
export type RichJumpSourceActionTuple = typeof RichJumpSourceActionTuple.Type;

export const RichUiButtonAction = Schema.Union([
  RichSetActionTuple,
  RichToggleActionTuple,
  RichResetActionTuple,
  RichSubmitActionTuple,
  RichOpenArtifactActionTuple,
  RichJumpSourceActionTuple,
]);
export type RichUiButtonAction = typeof RichUiButtonAction.Type;

export const RichButtonProps = strictRichStruct({
  id: RichComponentId,
  label: TrimmedNonEmptyString,
  variant: Schema.optionalKey(Schema.Literals(["primary", "secondary", "ghost"])),
  disabled: Schema.optionalKey(Schema.Boolean),
  action: RichUiButtonAction,
});
export type RichButtonProps = typeof RichButtonProps.Type;

export const RichComponentDegradeReason = Schema.Literals([
  "unsupported_primitive",
  "unsafe_content",
  "size_limit_exceeded",
  "depth_limit_exceeded",
  "duplicate_component_id",
  "invalid_schema",
]);
export type RichComponentDegradeReason = typeof RichComponentDegradeReason.Type;

export const RichDegradedProps = strictRichStruct({
  id: RichComponentId,
  originalKind: Schema.NullOr(TrimmedNonEmptyString),
  reason: RichComponentDegradeReason,
  message: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RichDegradedProps = typeof RichDegradedProps.Type;

export const RichComponentInvalidationReason = Schema.Literals([
  "not_found",
  "deleted",
  "revision_mismatch",
  "project_grant_revoked",
  "unauthorized",
]);
export type RichComponentInvalidationReason = typeof RichComponentInvalidationReason.Type;

export const RichInvalidatedProps = strictRichStruct({
  id: RichComponentId,
  originalKind: Schema.Literals(["excerpt", "artifact"]),
  sourceRef: SourceRevisionRef,
  reason: RichComponentInvalidationReason,
});
export type RichInvalidatedProps = typeof RichInvalidatedProps.Type;

export interface RichContainerTuple<Tag extends RichUiContainerKind, Props> extends ReadonlyArray<
  Tag | Props | RichUiNode
> {
  readonly 0: Tag;
  readonly 1: Props;
}

export type RichStackNode = RichContainerTuple<"stack", RichStackProps>;
export type RichGridNode = RichContainerTuple<"grid", RichGridProps>;
export type RichCardNode = RichContainerTuple<"card", RichCardProps>;
export type RichTabsNode = RichContainerTuple<"tabs", RichTabsProps>;
export type RichDividerNode = readonly ["divider", RichDividerProps];
export type RichTextNode = readonly ["text", RichTextProps];
export type RichBadgeNode = readonly ["badge", RichBadgeProps];
export type RichMetricNode = readonly ["metric", RichMetricProps];
export type RichTableNode = readonly ["table", RichTableProps];
export type RichChartNode = readonly ["chart", RichChartProps];
export type RichStepsNode = readonly ["steps", RichStepsProps];
export type RichExcerptNode = readonly ["excerpt", RichExcerptProps];
export type RichArtifactNode = readonly ["artifact", RichArtifactProps];
export type RichFieldNode = readonly ["field", RichFieldProps];
export type RichChoiceNode = readonly ["choice", RichChoiceProps];
export type RichButtonNode = readonly ["button", RichButtonProps];
export type RichDegradedNode = readonly ["degraded", RichDegradedProps];
export type RichInvalidatedNode = readonly ["invalidated", RichInvalidatedProps];

export type RichUiNode =
  | RichStackNode
  | RichGridNode
  | RichCardNode
  | RichTabsNode
  | RichDividerNode
  | RichTextNode
  | RichBadgeNode
  | RichMetricNode
  | RichTableNode
  | RichChartNode
  | RichStepsNode
  | RichExcerptNode
  | RichArtifactNode
  | RichFieldNode
  | RichChoiceNode
  | RichButtonNode
  | RichDegradedNode
  | RichInvalidatedNode;

export type RichUiPersistedNode = RichUiNode;
export type RichUiNodeTag = RichUiNode[0];

const childNodeRef: Schema.Codec<RichUiNode> = Schema.suspend(
  (): Schema.Codec<RichUiNode> => RichUiNode,
);

export const RichStackNodeSchema = Schema.TupleWithRest(
  Schema.Tuple([Schema.Literal("stack"), RichStackProps]),
  [childNodeRef],
);
export const RichGridNodeSchema = Schema.TupleWithRest(
  Schema.Tuple([Schema.Literal("grid"), RichGridProps]),
  [childNodeRef],
);
export const RichCardNodeSchema = Schema.TupleWithRest(
  Schema.Tuple([Schema.Literal("card"), RichCardProps]),
  [childNodeRef],
);
export const RichTabsNodeSchema = Schema.TupleWithRest(
  Schema.Tuple([Schema.Literal("tabs"), RichTabsProps]),
  [childNodeRef],
);
export const RichDividerNodeSchema = Schema.Tuple([Schema.Literal("divider"), RichDividerProps]);
export const RichTextNodeSchema = Schema.Tuple([Schema.Literal("text"), RichTextProps]);
export const RichBadgeNodeSchema = Schema.Tuple([Schema.Literal("badge"), RichBadgeProps]);
export const RichMetricNodeSchema = Schema.Tuple([Schema.Literal("metric"), RichMetricProps]);
export const RichTableNodeSchema = Schema.Tuple([Schema.Literal("table"), RichTableProps]);
export const RichChartNodeSchema = Schema.Tuple([Schema.Literal("chart"), RichChartProps]);
export const RichStepsNodeSchema = Schema.Tuple([Schema.Literal("steps"), RichStepsProps]);
export const RichExcerptNodeSchema = Schema.Tuple([Schema.Literal("excerpt"), RichExcerptProps]);
export const RichArtifactNodeSchema = Schema.Tuple([Schema.Literal("artifact"), RichArtifactProps]);
export const RichFieldNodeSchema = Schema.Tuple([Schema.Literal("field"), RichFieldProps]);
export const RichChoiceNodeSchema = Schema.Tuple([Schema.Literal("choice"), RichChoiceProps]);
export const RichButtonNodeSchema = Schema.Tuple([Schema.Literal("button"), RichButtonProps]);
export const RichDegradedNodeSchema = Schema.Tuple([Schema.Literal("degraded"), RichDegradedProps]);
export const RichInvalidatedNodeSchema = Schema.Tuple([
  Schema.Literal("invalidated"),
  RichInvalidatedProps,
]);

export const RichUiNode = Schema.Union([
  RichStackNodeSchema,
  RichGridNodeSchema,
  RichCardNodeSchema,
  RichTabsNodeSchema,
  RichDividerNodeSchema,
  RichTextNodeSchema,
  RichBadgeNodeSchema,
  RichMetricNodeSchema,
  RichTableNodeSchema,
  RichChartNodeSchema,
  RichStepsNodeSchema,
  RichExcerptNodeSchema,
  RichArtifactNodeSchema,
  RichFieldNodeSchema,
  RichChoiceNodeSchema,
  RichButtonNodeSchema,
  RichDegradedNodeSchema,
  RichInvalidatedNodeSchema,
]) as unknown as Schema.Codec<RichUiNode>;

export const RichUiPersistedNode = RichUiNode;
