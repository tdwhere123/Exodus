import * as Schema from "effect/Schema";

import {
  RICH_UI_CHART_MAX_BYTES,
  RICH_UI_CHART_MAX_POINTS,
  RICH_UI_CHART_MAX_SERIES,
  RICH_UI_CHECKLIST_MAX_OPTIONS,
  RICH_UI_EXCERPT_MAX_CHARS,
  RICH_UI_FORM_MAX_FIELDS,
  RICH_UI_METRIC_COMPARE_MAX_ITEMS,
  RICH_UI_OPTION_COMPARE_MAX_OPTIONS,
  RICH_UI_OPTION_COMPARE_MAX_POINTS,
  RICH_UI_OPTION_COMPARE_MIN_OPTIONS,
  RICH_UI_SPEC_SHEET_MAX_ITEMS,
  RICH_UI_STEPS_MAX_ITEMS,
  RICH_UI_TABLE_MAX_BYTES,
  RICH_UI_TABLE_MAX_CELL_CHARS,
  RICH_UI_TABLE_MAX_COLUMNS,
  RICH_UI_TABLE_MAX_ROWS,
  RICH_UI_VIEW_MAX_BYTES,
  RICH_UI_VIEW_MAX_COMPONENTS,
  RichArtifactPreviewComponent,
  RichChartComponent,
  RichChoiceChecklistComponent,
  RichExcerptComponent,
  RichFormComponent,
  RichMetricCompareComponent,
  RichOptionCompareComponent,
  RichSpecSheetComponent,
  RichStepsComponent,
  RichTableComponent,
  RichUiDegradedComponent,
  RichUiInvalidatedComponent,
  utf8ByteLength,
} from "./schemas.ts";

const RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH = 8;

export const RICH_UI_VIEW_LIMITS = {
  maxComponents: RICH_UI_VIEW_MAX_COMPONENTS,
  maxBytes: RICH_UI_VIEW_MAX_BYTES,
  maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
} as const;

const tableLimits = {
  maxColumns: RICH_UI_TABLE_MAX_COLUMNS,
  maxRows: RICH_UI_TABLE_MAX_ROWS,
  maxCellChars: RICH_UI_TABLE_MAX_CELL_CHARS,
  maxBytes: RICH_UI_TABLE_MAX_BYTES,
} as const;

const chartLimits = {
  maxPoints: RICH_UI_CHART_MAX_POINTS,
  maxSeries: RICH_UI_CHART_MAX_SERIES,
  maxBytes: RICH_UI_CHART_MAX_BYTES,
} as const;

const metricCompareLimits = {
  maxItems: RICH_UI_METRIC_COMPARE_MAX_ITEMS,
} as const;

const specSheetLimits = {
  maxItems: RICH_UI_SPEC_SHEET_MAX_ITEMS,
} as const;

const stepsLimits = {
  maxItems: RICH_UI_STEPS_MAX_ITEMS,
} as const;

const excerptLimits = {
  maxSnippetChars: RICH_UI_EXCERPT_MAX_CHARS,
} as const;

const choiceChecklistLimits = {
  maxOptions: RICH_UI_CHECKLIST_MAX_OPTIONS,
} as const;

const optionCompareLimits = {
  minOptions: RICH_UI_OPTION_COMPARE_MIN_OPTIONS,
  maxOptions: RICH_UI_OPTION_COMPARE_MAX_OPTIONS,
  maxPoints: RICH_UI_OPTION_COMPARE_MAX_POINTS,
} as const;

const formLimits = {
  maxFields: RICH_UI_FORM_MAX_FIELDS,
} as const;

const artifactPreviewLimits = {
  maxTitleChars: 160,
  maxSummaryChars: 512,
} as const;

/**
 * Declarative specification catalog for interactive and display rich UI components.
 * Wire unions, kind tuples, interaction capabilities, source scoping, and hard size
 * bounds are all derived from this table.
 */
export const RICH_UI_COMPONENT_SPECS = {
  table: {
    kind: "table",
    schema: RichTableComponent,
    interactionChannel: "local",
    sourceScoped: false,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: tableLimits,
    exceedsRawLimit: (raw: Readonly<Record<string, unknown>>): boolean => {
      if (Array.isArray(raw.columns) && raw.columns.length > tableLimits.maxColumns) return true;
      if (Array.isArray(raw.rows) && raw.rows.length > tableLimits.maxRows) return true;
      try {
        return utf8ByteLength(JSON.stringify(raw)) > tableLimits.maxBytes;
      } catch {
        return true;
      }
    },
  },
  chart: {
    kind: "chart",
    schema: RichChartComponent,
    interactionChannel: "local",
    sourceScoped: false,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: chartLimits,
    exceedsRawLimit: (raw: Readonly<Record<string, unknown>>): boolean => {
      if (Array.isArray(raw.labels) && raw.labels.length > chartLimits.maxPoints) return true;
      if (Array.isArray(raw.series) && raw.series.length > chartLimits.maxSeries) return true;
      try {
        return utf8ByteLength(JSON.stringify(raw)) > chartLimits.maxBytes;
      } catch {
        return true;
      }
    },
  },
  metric_compare: {
    kind: "metric_compare",
    schema: RichMetricCompareComponent,
    interactionChannel: "readonly",
    sourceScoped: false,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: metricCompareLimits,
    exceedsRawLimit: (raw: Readonly<Record<string, unknown>>): boolean =>
      Array.isArray(raw.items) && raw.items.length > metricCompareLimits.maxItems,
  },
  spec_sheet: {
    kind: "spec_sheet",
    schema: RichSpecSheetComponent,
    interactionChannel: "readonly",
    sourceScoped: false,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: specSheetLimits,
    exceedsRawLimit: (raw: Readonly<Record<string, unknown>>): boolean =>
      Array.isArray(raw.items) && raw.items.length > specSheetLimits.maxItems,
  },
  steps: {
    kind: "steps",
    schema: RichStepsComponent,
    interactionChannel: "readonly",
    sourceScoped: false,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: stepsLimits,
    exceedsRawLimit: (raw: Readonly<Record<string, unknown>>): boolean =>
      Array.isArray(raw.steps) && raw.steps.length > stepsLimits.maxItems,
  },
  excerpt: {
    kind: "excerpt",
    schema: RichExcerptComponent,
    interactionChannel: "readonly",
    sourceScoped: true,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: excerptLimits,
    exceedsRawLimit: (raw: Readonly<Record<string, unknown>>): boolean =>
      typeof raw.snippet === "string" && raw.snippet.length > excerptLimits.maxSnippetChars,
  },
  choice_checklist: {
    kind: "choice_checklist",
    schema: RichChoiceChecklistComponent,
    interactionChannel: "server",
    sourceScoped: false,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: choiceChecklistLimits,
    exceedsRawLimit: (raw: Readonly<Record<string, unknown>>): boolean =>
      Array.isArray(raw.options) && raw.options.length > choiceChecklistLimits.maxOptions,
  },
  option_compare: {
    kind: "option_compare",
    schema: RichOptionCompareComponent,
    interactionChannel: "server",
    sourceScoped: false,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: optionCompareLimits,
    exceedsRawLimit: (raw: Readonly<Record<string, unknown>>): boolean =>
      Array.isArray(raw.options) && raw.options.length > optionCompareLimits.maxOptions,
  },
  form: {
    kind: "form",
    schema: RichFormComponent,
    interactionChannel: "server",
    sourceScoped: false,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: formLimits,
    exceedsRawLimit: (raw: Readonly<Record<string, unknown>>): boolean =>
      Array.isArray(raw.fields) && raw.fields.length > formLimits.maxFields,
  },
  artifact_preview: {
    kind: "artifact_preview",
    schema: RichArtifactPreviewComponent,
    interactionChannel: "local",
    sourceScoped: true,
    maxInspectionDepth: RICH_UI_COMPONENT_MAX_INSPECTION_DEPTH,
    limits: artifactPreviewLimits,
    exceedsRawLimit: (_raw: Readonly<Record<string, unknown>>): boolean => false,
  },
} as const;

export type RichUiComponentSpecs = typeof RICH_UI_COMPONENT_SPECS;
export type RichUiComponentKind = keyof RichUiComponentSpecs;
export type RichUiComponentSpec<Kind extends RichUiComponentKind = RichUiComponentKind> =
  RichUiComponentSpecs[Kind];

export const RICH_UI_COMPONENT_KINDS = [
  RICH_UI_COMPONENT_SPECS.table.kind,
  RICH_UI_COMPONENT_SPECS.chart.kind,
  RICH_UI_COMPONENT_SPECS.metric_compare.kind,
  RICH_UI_COMPONENT_SPECS.spec_sheet.kind,
  RICH_UI_COMPONENT_SPECS.steps.kind,
  RICH_UI_COMPONENT_SPECS.excerpt.kind,
  RICH_UI_COMPONENT_SPECS.choice_checklist.kind,
  RICH_UI_COMPONENT_SPECS.option_compare.kind,
  RICH_UI_COMPONENT_SPECS.form.kind,
  RICH_UI_COMPONENT_SPECS.artifact_preview.kind,
] as const;

export const RichUiInputComponent = Schema.Union([
  RICH_UI_COMPONENT_SPECS.table.schema,
  RICH_UI_COMPONENT_SPECS.chart.schema,
  RICH_UI_COMPONENT_SPECS.metric_compare.schema,
  RICH_UI_COMPONENT_SPECS.spec_sheet.schema,
  RICH_UI_COMPONENT_SPECS.steps.schema,
  RICH_UI_COMPONENT_SPECS.excerpt.schema,
  RICH_UI_COMPONENT_SPECS.choice_checklist.schema,
  RICH_UI_COMPONENT_SPECS.option_compare.schema,
  RICH_UI_COMPONENT_SPECS.form.schema,
  RICH_UI_COMPONENT_SPECS.artifact_preview.schema,
]);
export type RichUiInputComponent = typeof RichUiInputComponent.Type;

export const RichUiPersistedComponent = Schema.Union([
  RichUiInputComponent,
  RichUiDegradedComponent,
  RichUiInvalidatedComponent,
]);
export type RichUiPersistedComponent = typeof RichUiPersistedComponent.Type;

export const RichUiComponent = RichUiPersistedComponent;
export type RichUiComponent = typeof RichUiComponent.Type;

const RICH_UI_KIND_SET: ReadonlySet<string> = new Set<string>(RICH_UI_COMPONENT_KINDS);

export function isRichUiComponentKind(kind: unknown): kind is RichUiComponentKind {
  return typeof kind === "string" && RICH_UI_KIND_SET.has(kind);
}

export function getRichUiComponentSpec<Kind extends RichUiComponentKind>(
  kind: Kind,
): RichUiComponentSpec<Kind> {
  return RICH_UI_COMPONENT_SPECS[kind];
}

export function exceedsRichUiComponentLimit(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const record = raw as Readonly<Record<string, unknown>>;
  if (!isRichUiComponentKind(record.kind)) return false;
  return RICH_UI_COMPONENT_SPECS[record.kind].exceedsRawLimit(record);
}
