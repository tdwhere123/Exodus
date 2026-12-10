import { describe, expect, it } from "@effect/vitest";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { ProjectId } from "@exodus/contracts/protocol/identity";
import {
  RICH_UI_CHECKLIST_MAX_OPTIONS,
  RICH_UI_COMPONENT_KINDS,
  RICH_UI_COMPONENT_SPECS,
  RICH_UI_EXCERPT_MAX_CHARS,
  RICH_UI_FORM_MAX_FIELDS,
  RICH_UI_METRIC_COMPARE_MAX_ITEMS,
  RICH_UI_TABLE_MAX_BYTES,
  RICH_UI_TABLE_MAX_CELL_CHARS,
  RICH_UI_TABLE_MAX_COLUMNS,
  RICH_UI_TABLE_MAX_ROWS,
  RICH_UI_VIEW_LIMITS,
  RichActionId,
  RichArtifactPreviewComponent,
  RichChoiceChecklistComponent,
  RichComponentId,
  RichExcerptComponent,
  RichFormComponent,
  RichMetricCompareComponent,
  RichTableComponent,
  RichViewActionEnvelope,
  RichViewActionError,
  RichViewId,
  exceedsRichUiComponentLimit,
  getRichUiComponentSpec,
  isRichUiComponentKind,
} from "@exodus/contracts/content";
import { SourceRevisionRef } from "@exodus/contracts/source";

const decodeSourceRef = Schema.decodeSync(SourceRevisionRef);
const decodeTable = Schema.decodeSync(RichTableComponent);
const decodeTableUnknown = Schema.decodeUnknownResult(RichTableComponent, {
  onExcessProperty: "error",
});
const decodeMetric = Schema.decodeSync(RichMetricCompareComponent);
const decodeMetricUnknown = Schema.decodeUnknownResult(RichMetricCompareComponent, {
  onExcessProperty: "error",
});
const decodeExcerpt = Schema.decodeSync(RichExcerptComponent);
const decodeExcerptUnknown = Schema.decodeUnknownResult(RichExcerptComponent, {
  onExcessProperty: "error",
});
const decodeChecklist = Schema.decodeSync(RichChoiceChecklistComponent);
const decodeChecklistUnknown = Schema.decodeUnknownResult(RichChoiceChecklistComponent, {
  onExcessProperty: "error",
});
const decodeForm = Schema.decodeSync(RichFormComponent);
const decodeFormUnknown = Schema.decodeUnknownResult(RichFormComponent, {
  onExcessProperty: "error",
});
const decodePreview = Schema.decodeSync(RichArtifactPreviewComponent);
const decodePreviewUnknown = Schema.decodeUnknownResult(RichArtifactPreviewComponent, {
  onExcessProperty: "error",
});
const decodeEnvelope = Schema.decodeSync(RichViewActionEnvelope);
const decodeEnvelopeUnknown = Schema.decodeUnknownResult(RichViewActionEnvelope, {
  onExcessProperty: "error",
});
const decodeActionError = Schema.decodeSync(RichViewActionError);

const sourceRef = decodeSourceRef({
  sourceId: "src-1",
  revision: 3,
});

const tableComponent = {
  kind: "table" as const,
  componentId: RichComponentId.make("tbl-1"),
  title: "Latency Breakdown",
  columns: [
    {
      key: "service",
      label: "Service",
      valueType: "text" as const,
      sortable: true,
      filterable: true,
    },
    { key: "p95", label: "P95 ms", valueType: "number" as const, align: "right" as const },
  ],
  rows: [
    { rowId: "r1", cells: { service: "gateway", p95: 42 } },
    { rowId: "r2", cells: { service: "worker", p95: 19 } },
  ],
  defaultSort: { columnKey: "p95", direction: "desc" as const },
};

const metricCompareComponent = {
  kind: "metric_compare" as const,
  componentId: RichComponentId.make("metrics-1"),
  items: [
    {
      metricId: "throughput",
      label: "Throughput",
      value: 120,
      unit: "req/s",
      delta: "+12%",
      baseline: 107,
      trend: "up" as const,
    },
  ],
};

const excerptComponent = {
  kind: "excerpt" as const,
  componentId: RichComponentId.make("excerpt-1"),
  sourceRef,
  author: { kind: "user" as const },
  snippet: "Agreed on the staged rollout plan for Monday.",
  range: { startLine: 10, endLine: 12, anchor: "rollout-plan" },
};

const checklistComponent = {
  kind: "choice_checklist" as const,
  componentId: RichComponentId.make("choice-1"),
  selectionMode: "single" as const,
  minSelections: 1,
  maxSelections: 1,
  allowContinue: true,
  options: [
    { optionId: "opt-a", label: "Use SQLite WAL mode", selected: true },
    { optionId: "opt-b", label: "Keep journal mode" },
  ],
};

const formComponent = {
  kind: "form" as const,
  componentId: RichComponentId.make("form-1"),
  fields: [
    {
      name: "branchName",
      label: "Branch",
      fieldKind: "text" as const,
      required: true,
      minLength: 2,
      maxLength: 64,
    },
    {
      name: "workers",
      label: "Workers",
      fieldKind: "number" as const,
      min: 1,
      max: 8,
      defaultValue: 2,
    },
    { name: "strict", label: "Strict", fieldKind: "toggle" as const, defaultValue: true },
    {
      name: "profile",
      label: "Profile",
      fieldKind: "select" as const,
      options: [
        { value: "fast", label: "Fast" },
        { value: "safe", label: "Safe" },
      ],
      defaultValue: "safe",
    },
    {
      name: "confidence",
      label: "Confidence",
      fieldKind: "range" as const,
      min: 0,
      max: 100,
      step: 5,
      defaultValue: 80,
    },
  ],
};

const artifactPreviewComponent = {
  kind: "artifact_preview" as const,
  componentId: RichComponentId.make("preview-1"),
  title: "Verification Report",
  summary: "Summary attached to work item output.",
  sourceRef,
  previewMode: "diff" as const,
  metadata: {
    resourceKind: "document" as const,
    mimeType: "text/markdown",
    byteSize: 2048,
    location: {
      kind: "project_relative" as const,
      projectId: ProjectId.make("proj-1"),
      relativePath: "reports/verification.md",
    },
  },
};

describe("Rich content fixed component schemas", () => {
  it("accepts all 6 fixed schema component types", () => {
    expect(decodeTable(tableComponent)).toEqual(tableComponent);
    expect(decodeMetric(metricCompareComponent)).toEqual(metricCompareComponent);
    expect(decodeExcerpt(excerptComponent)).toEqual(excerptComponent);
    expect(decodeChecklist(checklistComponent)).toEqual(checklistComponent);
    expect(decodeForm(formComponent)).toEqual(formComponent);
    expect(decodePreview(artifactPreviewComponent)).toEqual(artifactPreviewComponent);
  });

  it("enforces exact boundary limits for table, metrics, excerpt, checklist, and form", () => {
    const oversizedCols = Array.from({ length: RICH_UI_TABLE_MAX_COLUMNS + 1 }, (_, i) => ({
      key: `c${i}`,
      label: `Col ${i}`,
    }));
    expect(
      Result.isFailure(
        decodeTableUnknown({
          ...tableComponent,
          defaultSort: undefined,
          columns: oversizedCols,
          rows: [],
        }),
      ),
    ).toBe(true);

    const oversizedRows = Array.from({ length: RICH_UI_TABLE_MAX_ROWS + 1 }, (_, i) => ({
      rowId: `r${i}`,
      cells: { service: `svc-${i}`, p95: i },
    }));
    expect(
      Result.isFailure(
        decodeTableUnknown({
          ...tableComponent,
          rows: oversizedRows,
        }),
      ),
    ).toBe(true);

    expect(
      Result.isFailure(
        decodeTableUnknown({
          ...tableComponent,
          rows: [
            { rowId: "r-big", cells: { service: "x".repeat(RICH_UI_TABLE_MAX_CELL_CHARS + 1) } },
          ],
        }),
      ),
    ).toBe(true);

    expect(RICH_UI_TABLE_MAX_BYTES).toBe(65_536);
    const byteHeavyCols = Array.from({ length: 4 }, (_, i) => ({
      key: `col_${i}`,
      label: `Column ${i}`,
    }));
    const byteHeavyRows = Array.from({ length: 80 }, (_, i) => ({
      rowId: `heavy-${i}`,
      cells: {
        col_0: "a".repeat(300),
        col_1: "b".repeat(300),
        col_2: "c".repeat(300),
        col_3: "d".repeat(300),
      },
    }));
    expect(
      Result.isFailure(
        decodeTableUnknown({
          kind: "table",
          componentId: "tbl-bytes",
          columns: byteHeavyCols,
          rows: byteHeavyRows,
        }),
      ),
    ).toBe(true);

    expect(
      Result.isFailure(
        decodeMetricUnknown({
          kind: "metric_compare",
          componentId: "m-over",
          items: Array.from({ length: RICH_UI_METRIC_COMPARE_MAX_ITEMS + 1 }, (_, i) => ({
            label: `M${i}`,
            value: i,
          })),
        }),
      ),
    ).toBe(true);

    expect(
      Result.isFailure(
        decodeExcerptUnknown({
          ...excerptComponent,
          snippet: "x".repeat(RICH_UI_EXCERPT_MAX_CHARS + 1),
        }),
      ),
    ).toBe(true);

    expect(
      Result.isFailure(
        decodeChecklistUnknown({
          kind: "choice_checklist",
          componentId: "ch-over",
          selectionMode: "multiple",
          options: Array.from({ length: RICH_UI_CHECKLIST_MAX_OPTIONS + 1 }, (_, i) => ({
            optionId: `o${i}`,
            label: `Option ${i}`,
          })),
        }),
      ),
    ).toBe(true);

    expect(
      Result.isFailure(
        decodeFormUnknown({
          kind: "form",
          componentId: "f-over",
          fields: Array.from({ length: RICH_UI_FORM_MAX_FIELDS + 1 }, (_, i) => ({
            name: `f${i}`,
            label: `Field ${i}`,
            fieldKind: "text",
          })),
        }),
      ),
    ).toBe(true);
  });

  it("rejects arbitrary JSX, HTML/script tags, inline CSS, executable expressions, excess properties, and raw host disk paths", () => {
    const unsafeSnippets = [
      "<script>alert(1)</script>",
      "<div onClick={() => evil()}>hi</div>",
      "Look at <img src=x onerror=alert(1)>",
      'text with style="color:red"',
      "hello {{ process.env.SECRET }}",
      "eval('1+1')",
      "Click javascript:alert(1)",
    ];
    for (const bad of unsafeSnippets) {
      expect(Result.isFailure(decodeExcerptUnknown({ ...excerptComponent, snippet: bad }))).toBe(
        true,
      );
    }

    expect(
      Result.isFailure(decodeMetricUnknown({ ...metricCompareComponent, style: { color: "red" } })),
    ).toBe(true);

    expect(
      Result.isFailure(
        decodePreviewUnknown({
          ...artifactPreviewComponent,
          title: "/home/alice/.ssh/id_rsa",
        }),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        decodePreviewUnknown({
          ...artifactPreviewComponent,
          summary: "Open C:\\Users\\alice\\secrets.txt",
        }),
      ),
    ).toBe(true);
  });
});

describe("Rich content envelopes and action error schemas", () => {
  it("validates local vs server action envelopes and payload constraints", () => {
    const localSort = decodeEnvelope({
      channel: "local",
      actionKind: "sort",
      viewId: "view-1",
      componentId: "tbl-1",
      columnKey: "p95",
      direction: "asc",
    });
    expect(localSort.channel).toBe("local");

    const localPreview = decodeEnvelope({
      channel: "local",
      actionKind: "open_artifact_preview",
      viewId: "view-1",
      componentId: "preview-1",
      sourceRef,
      previewMode: "diff",
    });
    expect(localPreview.channel).toBe("local");

    const serverContinue = decodeEnvelope({
      channel: "server",
      actionId: RichActionId.make("act-1"),
      viewId: RichViewId.make("view-1"),
      sourceVersion: 2,
      componentId: RichComponentId.make("choice-1"),
      actionKind: "continue_with_selection",
      payload: { selectedOptionIds: ["opt-a"] },
    });
    expect(serverContinue.channel).toBe("server");

    const invalidLocalWithServerPayload = decodeEnvelopeUnknown({
      channel: "local",
      actionKind: "choice_submit",
      viewId: "view-1",
      componentId: "choice-1",
      payload: { selectedOptionIds: ["opt-a"] },
    });
    expect(Result.isFailure(invalidLocalWithServerPayload)).toBe(true);
  });

  it("decodes explicit action error variants", () => {
    const versionConflict = decodeActionError({
      _tag: "version_conflict",
      viewId: "view-1",
      expectedVersion: 1,
      actualVersion: 2,
    });
    expect(versionConflict._tag).toBe("version_conflict");

    const payloadConflict = decodeActionError({
      _tag: "action_payload_conflict",
      actionId: "act-1",
      viewId: "view-1",
    });
    expect(payloadConflict._tag).toBe("action_payload_conflict");
  });

  it("derives kind metadata, schemas, and raw limits from declarative component specs", () => {
    expect(Object.keys(RICH_UI_COMPONENT_SPECS)).toEqual([...RICH_UI_COMPONENT_KINDS]);
    expect(RICH_UI_VIEW_LIMITS.maxComponents).toBeGreaterThan(0);
    expect(RICH_UI_VIEW_LIMITS.maxBytes).toBeGreaterThan(0);

    expect(isRichUiComponentKind("table")).toBe(true);
    expect(isRichUiComponentKind("chart")).toBe(true);
    expect(isRichUiComponentKind("spec_sheet")).toBe(true);
    expect(isRichUiComponentKind("steps")).toBe(true);
    expect(isRichUiComponentKind("option_compare")).toBe(true);
    expect(isRichUiComponentKind("html_widget")).toBe(false);
    expect(getRichUiComponentSpec("chart").interactionChannel).toBe("local");
    expect(getRichUiComponentSpec("spec_sheet").interactionChannel).toBe("readonly");
    expect(getRichUiComponentSpec("steps").interactionChannel).toBe("readonly");
    expect(getRichUiComponentSpec("choice_checklist").interactionChannel).toBe("server");
    expect(getRichUiComponentSpec("option_compare").interactionChannel).toBe("server");
    expect(getRichUiComponentSpec("artifact_preview").sourceScoped).toBe(true);
    expect(getRichUiComponentSpec("table").limits.maxColumns).toBe(RICH_UI_TABLE_MAX_COLUMNS);

    expect(
      exceedsRichUiComponentLimit({
        kind: "excerpt",
        snippet: "x".repeat(RICH_UI_EXCERPT_MAX_CHARS + 1),
      }),
    ).toBe(true);
    expect(exceedsRichUiComponentLimit(excerptComponent)).toBe(false);
  });
});
