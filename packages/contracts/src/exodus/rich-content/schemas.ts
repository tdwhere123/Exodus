import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../../identity/baseSchemas.ts";
import { SourceAuthor, SourceResourceMetadata, SourceRevisionRef } from "../sources.ts";

export const RichViewId = TrimmedNonEmptyString.check(Schema.isMaxLength(256)).pipe(
  Schema.brand("ExodusRichViewId"),
);
export type RichViewId = typeof RichViewId.Type;

export const RichActionId = TrimmedNonEmptyString.check(Schema.isMaxLength(256)).pipe(
  Schema.brand("ExodusRichActionId"),
);
export type RichActionId = typeof RichActionId.Type;

export const RichComponentId = TrimmedNonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("ExodusRichComponentId"),
);
export type RichComponentId = typeof RichComponentId.Type;

export const RICH_UI_VIEW_MAX_COMPONENTS = 24;
export const RICH_UI_VIEW_MAX_BYTES = 262_144;
export const RICH_UI_TABLE_MAX_COLUMNS = 16;
export const RICH_UI_TABLE_MAX_ROWS = 200;
export const RICH_UI_TABLE_MAX_CELL_CHARS = 512;
export const RICH_UI_TABLE_MAX_BYTES = 65_536;
export const RICH_UI_METRIC_COMPARE_MAX_ITEMS = 24;
export const RICH_UI_EXCERPT_MAX_CHARS = 4_000;
export const RICH_UI_CHECKLIST_MAX_OPTIONS = 32;
export const RICH_UI_FORM_MAX_FIELDS = 24;

const textEncoder = new TextEncoder();

export const utf8ByteLength = (text: string): number => textEncoder.encode(text).byteLength;

const KNOWN_HTML_TAG_PATTERN =
  /<\s*\/?\s*(?:script|style|iframe|frame|frameset|object|embed|applet|svg|math|img|video|audio|source|track|link|meta|base|form|input|button|textarea|select|option|div|span|a|p|br|hr|pre|code|html|head|body|title|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|h[1-6]|template|slot|portal|marquee|details|summary|dialog|canvas|noscript)\b[^>]*>?/i;
const CLOSING_TAG_PATTERN = /<\/[a-zA-Z][a-zA-Z0-9.:-]*\s*>/;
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
  if (
    DANGEROUS_URI_PATTERN.test(value) ||
    INLINE_CSS_OR_SINK_PATTERN.test(value) ||
    EXECUTABLE_EXPR_PATTERN.test(value)
  ) {
    return false;
  }
  return true;
}

const safeTextFilter = Schema.makeFilter(isSafeRichUiText, {
  expected: "safe plain text without HTML, JSX, inline CSS, or executable expressions",
});

export const SafeRichString = (maxLength: number) =>
  Schema.String.check(Schema.isMaxLength(maxLength), safeTextFilter);

export const SafeRichNonEmptyText = (maxLength: number) =>
  TrimmedNonEmptyString.check(Schema.isMaxLength(maxLength), safeTextFilter);

const SafePreviewText = (maxLength: number) =>
  SafeRichNonEmptyText(maxLength).check(
    Schema.makeFilter((value) => !RAW_HOST_DISK_PATH_PATTERN.test(value), {
      expected: "preview display text without raw host disk paths",
    }),
  );

export const SafeRichComponentId = RichComponentId.check(safeTextFilter);

export const strictRichStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const RichTableValueType = Schema.Literals(["text", "number", "boolean", "date"]);
export type RichTableValueType = typeof RichTableValueType.Type;

export const RichTableColumnAlign = Schema.Literals(["left", "center", "right"]);
export type RichTableColumnAlign = typeof RichTableColumnAlign.Type;

export const RichTableColumn = strictRichStruct({
  key: SafeRichNonEmptyText(64),
  label: SafeRichNonEmptyText(128),
  valueType: Schema.optionalKey(RichTableValueType),
  sortable: Schema.optionalKey(Schema.Boolean),
  filterable: Schema.optionalKey(Schema.Boolean),
  align: Schema.optionalKey(RichTableColumnAlign),
});
export type RichTableColumn = typeof RichTableColumn.Type;

export const RichTableCellValue = Schema.Union([
  SafeRichString(RICH_UI_TABLE_MAX_CELL_CHARS),
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
]);
export type RichTableCellValue = typeof RichTableCellValue.Type;

export const RichTableRow = strictRichStruct({
  rowId: Schema.optionalKey(SafeRichNonEmptyText(64)),
  cells: Schema.Record(SafeRichNonEmptyText(64), RichTableCellValue),
});
export type RichTableRow = typeof RichTableRow.Type;

export const RichTableSortSpec = strictRichStruct({
  columnKey: SafeRichNonEmptyText(64),
  direction: Schema.Literals(["asc", "desc"]),
});
export type RichTableSortSpec = typeof RichTableSortSpec.Type;

export const RichTableComponent = strictRichStruct({
  kind: Schema.Literal("table"),
  componentId: SafeRichComponentId,
  title: Schema.optionalKey(SafeRichNonEmptyText(160)),
  columns: Schema.Array(RichTableColumn).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(RICH_UI_TABLE_MAX_COLUMNS),
  ),
  rows: Schema.Array(RichTableRow).check(Schema.isMaxLength(RICH_UI_TABLE_MAX_ROWS)),
  defaultSort: Schema.optionalKey(RichTableSortSpec),
  filterPlaceholder: Schema.optionalKey(SafeRichNonEmptyText(120)),
}).check(
  Schema.makeFilter(
    (table) => {
      const columnByKey = new Map<string, RichTableColumn>();
      for (const column of table.columns) {
        if (columnByKey.has(column.key)) return false;
        columnByKey.set(column.key, column);
      }
      if (table.defaultSort !== undefined) {
        const sortColumn = columnByKey.get(table.defaultSort.columnKey);
        if (sortColumn === undefined || sortColumn.sortable === false) return false;
      }
      const rowIds = new Set<string>();
      for (const row of table.rows) {
        if (row.rowId !== undefined) {
          if (rowIds.has(row.rowId)) return false;
          rowIds.add(row.rowId);
        }
        for (const key of Object.keys(row.cells)) {
          if (!columnByKey.has(key)) return false;
        }
      }
      return utf8ByteLength(JSON.stringify(table)) <= RICH_UI_TABLE_MAX_BYTES;
    },
    { expected: "unique table columns, declared cell keys, and size within 64 KiB" },
  ),
);
export type RichTableComponent = typeof RichTableComponent.Type;

export const RichMetricItem = strictRichStruct({
  metricId: Schema.optionalKey(SafeRichNonEmptyText(64)),
  label: SafeRichNonEmptyText(128),
  value: Schema.Union([SafeRichNonEmptyText(128), Schema.Finite]),
  unit: Schema.optionalKey(SafeRichNonEmptyText(32)),
  delta: Schema.optionalKey(Schema.Union([SafeRichNonEmptyText(64), Schema.Finite])),
  baseline: Schema.optionalKey(Schema.Union([SafeRichNonEmptyText(128), Schema.Finite])),
  trend: Schema.optionalKey(Schema.Literals(["up", "down", "neutral"])),
});
export type RichMetricItem = typeof RichMetricItem.Type;

export const RichMetricCompareComponent = strictRichStruct({
  kind: Schema.Literal("metric_compare"),
  componentId: SafeRichComponentId,
  title: Schema.optionalKey(SafeRichNonEmptyText(160)),
  items: Schema.Array(RichMetricItem).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(RICH_UI_METRIC_COMPARE_MAX_ITEMS),
  ),
});
export type RichMetricCompareComponent = typeof RichMetricCompareComponent.Type;

export const RichExcerptRange = strictRichStruct({
  startLine: Schema.optionalKey(PositiveInt),
  endLine: Schema.optionalKey(PositiveInt),
  startOffset: Schema.optionalKey(NonNegativeInt),
  endOffset: Schema.optionalKey(NonNegativeInt),
  anchor: Schema.optionalKey(SafeRichNonEmptyText(256)),
}).check(
  Schema.makeFilter(
    (range) =>
      (range.startLine === undefined ||
        range.endLine === undefined ||
        range.endLine >= range.startLine) &&
      (range.startOffset === undefined ||
        range.endOffset === undefined ||
        range.endOffset >= range.startOffset),
    { expected: "ordered excerpt line and offset bounds" },
  ),
);
export type RichExcerptRange = typeof RichExcerptRange.Type;

export const RichExcerptComponent = strictRichStruct({
  kind: Schema.Literal("excerpt"),
  componentId: SafeRichComponentId,
  title: Schema.optionalKey(SafeRichNonEmptyText(160)),
  sourceRef: SourceRevisionRef,
  author: SourceAuthor,
  snippet: SafeRichNonEmptyText(RICH_UI_EXCERPT_MAX_CHARS),
  range: Schema.optionalKey(RichExcerptRange),
});
export type RichExcerptComponent = typeof RichExcerptComponent.Type;

export const RichChoiceOption = strictRichStruct({
  optionId: SafeRichNonEmptyText(64),
  label: SafeRichNonEmptyText(160),
  description: Schema.optionalKey(SafeRichNonEmptyText(512)),
  selected: Schema.optionalKey(Schema.Boolean),
  disabled: Schema.optionalKey(Schema.Boolean),
});
export type RichChoiceOption = typeof RichChoiceOption.Type;

export const RichChoiceChecklistComponent = strictRichStruct({
  kind: Schema.Literal("choice_checklist"),
  componentId: SafeRichComponentId,
  title: Schema.optionalKey(SafeRichNonEmptyText(160)),
  prompt: Schema.optionalKey(SafeRichNonEmptyText(512)),
  selectionMode: Schema.Literals(["single", "multiple"]),
  minSelections: Schema.optionalKey(NonNegativeInt),
  maxSelections: Schema.optionalKey(PositiveInt),
  options: Schema.Array(RichChoiceOption).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(RICH_UI_CHECKLIST_MAX_OPTIONS),
  ),
  submitLabel: Schema.optionalKey(SafeRichNonEmptyText(80)),
  allowContinue: Schema.optionalKey(Schema.Boolean),
}).check(
  Schema.makeFilter(
    (checklist) => {
      const seen = new Set<string>();
      let defaultSelected = 0;
      for (const option of checklist.options) {
        if (seen.has(option.optionId)) return false;
        seen.add(option.optionId);
        if (option.selected) defaultSelected += 1;
      }
      if (checklist.selectionMode === "single") {
        if (defaultSelected > 1) return false;
        if (checklist.maxSelections !== undefined && checklist.maxSelections !== 1) return false;
      }
      const min = checklist.minSelections ?? 0;
      const max = checklist.maxSelections ?? checklist.options.length;
      return min <= max && min <= checklist.options.length;
    },
    { expected: "unique checklist options and valid selection bounds" },
  ),
);
export type RichChoiceChecklistComponent = typeof RichChoiceChecklistComponent.Type;

const formFieldBase = {
  name: SafeRichNonEmptyText(64),
  label: SafeRichNonEmptyText(160),
  required: Schema.optionalKey(Schema.Boolean),
  helpText: Schema.optionalKey(SafeRichNonEmptyText(256)),
};

export const RichFormTextField = strictRichStruct({
  ...formFieldBase,
  fieldKind: Schema.Literal("text"),
  defaultValue: Schema.optionalKey(SafeRichString(1024)),
  placeholder: Schema.optionalKey(SafeRichNonEmptyText(160)),
  minLength: Schema.optionalKey(NonNegativeInt.check(Schema.isLessThanOrEqualTo(4_000))),
  maxLength: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(4_000))),
}).check(
  Schema.makeFilter(
    (field) =>
      (field.minLength === undefined ||
        field.maxLength === undefined ||
        field.minLength <= field.maxLength) &&
      (field.defaultValue === undefined ||
        ((field.minLength === undefined || field.defaultValue.length >= field.minLength) &&
          (field.maxLength === undefined || field.defaultValue.length <= field.maxLength))),
    { expected: "valid text field length bounds" },
  ),
);
export type RichFormTextField = typeof RichFormTextField.Type;

export const RichFormNumberField = strictRichStruct({
  ...formFieldBase,
  fieldKind: Schema.Literal("number"),
  defaultValue: Schema.optionalKey(Schema.Finite),
  min: Schema.optionalKey(Schema.Finite),
  max: Schema.optionalKey(Schema.Finite),
  step: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
}).check(
  Schema.makeFilter(
    (field) =>
      (field.min === undefined || field.max === undefined || field.min <= field.max) &&
      (field.defaultValue === undefined ||
        ((field.min === undefined || field.defaultValue >= field.min) &&
          (field.max === undefined || field.defaultValue <= field.max))),
    { expected: "valid numeric field bounds" },
  ),
);
export type RichFormNumberField = typeof RichFormNumberField.Type;

export const RichFormToggleField = strictRichStruct({
  ...formFieldBase,
  fieldKind: Schema.Literal("toggle"),
  defaultValue: Schema.optionalKey(Schema.Boolean),
});
export type RichFormToggleField = typeof RichFormToggleField.Type;

export const RichFormSelectOption = strictRichStruct({
  value: SafeRichNonEmptyText(128),
  label: SafeRichNonEmptyText(160),
});
export type RichFormSelectOption = typeof RichFormSelectOption.Type;

export const RichFormSelectField = strictRichStruct({
  ...formFieldBase,
  fieldKind: Schema.Literal("select"),
  options: Schema.Array(RichFormSelectOption).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  defaultValue: Schema.optionalKey(SafeRichNonEmptyText(128)),
}).check(
  Schema.makeFilter(
    (field) => {
      const seen = new Set<string>();
      for (const option of field.options) {
        if (seen.has(option.value)) return false;
        seen.add(option.value);
      }
      return field.defaultValue === undefined || seen.has(field.defaultValue);
    },
    { expected: "unique select option values matching any defaultValue" },
  ),
);
export type RichFormSelectField = typeof RichFormSelectField.Type;

export const RichFormRangeField = strictRichStruct({
  ...formFieldBase,
  fieldKind: Schema.Literal("range"),
  min: Schema.Finite,
  max: Schema.Finite,
  step: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  defaultValue: Schema.optionalKey(Schema.Finite),
}).check(
  Schema.makeFilter(
    (field) =>
      field.min < field.max &&
      (field.defaultValue === undefined ||
        (field.defaultValue >= field.min && field.defaultValue <= field.max)),
    { expected: "valid range min < max and defaultValue within bounds" },
  ),
);
export type RichFormRangeField = typeof RichFormRangeField.Type;

export const RichFormField = Schema.Union([
  RichFormTextField,
  RichFormNumberField,
  RichFormToggleField,
  RichFormSelectField,
  RichFormRangeField,
]);
export type RichFormField = typeof RichFormField.Type;

export const RichFormComponent = strictRichStruct({
  kind: Schema.Literal("form"),
  componentId: SafeRichComponentId,
  title: Schema.optionalKey(SafeRichNonEmptyText(160)),
  submitLabel: Schema.optionalKey(SafeRichNonEmptyText(80)),
  fields: Schema.Array(RichFormField).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(RICH_UI_FORM_MAX_FIELDS),
  ),
}).check(
  Schema.makeFilter(
    (form) => {
      const names = new Set<string>();
      for (const field of form.fields) {
        if (names.has(field.name)) return false;
        names.add(field.name);
      }
      return true;
    },
    { expected: "unique field names within a form component" },
  ),
);
export type RichFormComponent = typeof RichFormComponent.Type;

export const RichArtifactPreviewMode = Schema.Literals(["file", "diff", "table"]);
export type RichArtifactPreviewMode = typeof RichArtifactPreviewMode.Type;

export const RichArtifactPreviewComponent = strictRichStruct({
  kind: Schema.Literal("artifact_preview"),
  componentId: SafeRichComponentId,
  title: Schema.optionalKey(SafePreviewText(160)),
  summary: Schema.optionalKey(SafePreviewText(512)),
  sourceRef: SourceRevisionRef,
  previewMode: Schema.optionalKey(RichArtifactPreviewMode),
  metadata: Schema.optionalKey(SourceResourceMetadata),
});
export type RichArtifactPreviewComponent = typeof RichArtifactPreviewComponent.Type;

export const RichUiInputComponent = Schema.Union([
  RichTableComponent,
  RichMetricCompareComponent,
  RichExcerptComponent,
  RichChoiceChecklistComponent,
  RichFormComponent,
  RichArtifactPreviewComponent,
]);
export type RichUiInputComponent = typeof RichUiInputComponent.Type;
export type RichUiComponentKind = RichUiInputComponent["kind"];

export const RICH_UI_COMPONENT_KINDS = [
  "table",
  "metric_compare",
  "excerpt",
  "choice_checklist",
  "form",
  "artifact_preview",
] as const;

export const RichComponentDegradeReason = Schema.Literals([
  "unsupported_kind",
  "unsafe_content",
  "size_limit_exceeded",
  "duplicate_component_id",
  "invalid_schema",
]);
export type RichComponentDegradeReason = typeof RichComponentDegradeReason.Type;

export const RichUiDegradedComponent = strictRichStruct({
  kind: Schema.Literal("degraded"),
  componentId: SafeRichComponentId,
  originalKind: Schema.NullOr(SafeRichNonEmptyText(64)),
  reason: RichComponentDegradeReason,
});
export type RichUiDegradedComponent = typeof RichUiDegradedComponent.Type;

export const RichComponentInvalidationReason = Schema.Literals([
  "not_found",
  "deleted",
  "revision_mismatch",
  "project_grant_revoked",
  "unauthorized",
]);
export type RichComponentInvalidationReason = typeof RichComponentInvalidationReason.Type;

export const RichUiInvalidatedComponent = strictRichStruct({
  kind: Schema.Literal("invalidated"),
  componentId: SafeRichComponentId,
  originalKind: Schema.Literals(["excerpt", "artifact_preview"]),
  sourceRef: SourceRevisionRef,
  reason: RichComponentInvalidationReason,
});
export type RichUiInvalidatedComponent = typeof RichUiInvalidatedComponent.Type;

export const RichUiPersistedComponent = Schema.Union([
  RichUiInputComponent,
  RichUiDegradedComponent,
  RichUiInvalidatedComponent,
]);
export type RichUiPersistedComponent = typeof RichUiPersistedComponent.Type;

export const RichUiComponent = Schema.Union([
  RichUiInputComponent,
  RichUiDegradedComponent,
  RichUiInvalidatedComponent,
]);
export type RichUiComponent = typeof RichUiComponent.Type;
