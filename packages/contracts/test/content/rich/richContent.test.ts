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
  isSensitiveRichFormFieldName,
  displayableSubmittedFormValues,
  parseRichViewComponents,
  validateRichChoiceSelection,
  validateRichFormSubmission,
} from "@exodus/contracts/content";
import { SourceRevisionRef } from "@exodus/contracts/source";

const decodeSourceRef = Schema.decodeSync(SourceRevisionRef);
const decodeTable = Schema.decodeSync(RichTableComponent);
const decodeTableUnknown = Schema.decodeUnknownResult(RichTableComponent);
const decodeMetric = Schema.decodeSync(RichMetricCompareComponent);
const decodeMetricUnknown = Schema.decodeUnknownResult(RichMetricCompareComponent);
const decodeExcerpt = Schema.decodeSync(RichExcerptComponent);
const decodeExcerptUnknown = Schema.decodeUnknownResult(RichExcerptComponent);
const decodeChecklist = Schema.decodeSync(RichChoiceChecklistComponent);
const decodeChecklistUnknown = Schema.decodeUnknownResult(RichChoiceChecklistComponent);
const decodeForm = Schema.decodeSync(RichFormComponent);
const decodeFormUnknown = Schema.decodeUnknownResult(RichFormComponent);
const decodePreview = Schema.decodeSync(RichArtifactPreviewComponent);
const decodePreviewUnknown = Schema.decodeUnknownResult(RichArtifactPreviewComponent);
const decodeEnvelope = Schema.decodeSync(RichViewActionEnvelope);
const decodeEnvelopeUnknown = Schema.decodeUnknownResult(RichViewActionEnvelope);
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

    const parsed = parseRichViewComponents([
      tableComponent,
      metricCompareComponent,
      excerptComponent,
      checklistComponent,
      formComponent,
      artifactPreviewComponent,
    ]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.validCount).toBe(6);
      expect(parsed.degradedCount).toBe(0);
    }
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
      const parsed = parseRichViewComponents([{ ...excerptComponent, snippet: bad }]);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.degradedCount).toBe(1);
        expect(parsed.components[0]).toMatchObject({
          kind: "degraded",
          reason: "unsafe_content",
        });
      }
    }

    const withExcessProp = parseRichViewComponents([
      { ...metricCompareComponent, style: { color: "red" } },
    ]);
    expect(withExcessProp.ok).toBe(true);
    if (withExcessProp.ok) {
      expect(withExcessProp.components[0]).toMatchObject({
        kind: "degraded",
        reason: "unsafe_content",
      });
    }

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

  it("degrades only the failing component while preserving healthy siblings in original order", () => {
    const parsed = parseRichViewComponents([
      metricCompareComponent,
      {
        kind: "html_widget",
        componentId: "bad-2",
        html: "<script>evil()</script>",
      },
      tableComponent,
      {
        kind: "form",
        componentId: "bad-form",
        fields: [{ name: "bad", label: "Bad", fieldKind: "date" }],
      },
      excerptComponent,
    ]);

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.validCount).toBe(3);
      expect(parsed.degradedCount).toBe(2);
      expect(parsed.components.map((c) => c.kind)).toEqual([
        "metric_compare",
        "degraded",
        "table",
        "degraded",
        "excerpt",
      ]);
      expect(parsed.components[1]).toEqual({
        kind: "degraded",
        componentId: RichComponentId.make("bad-2"),
        originalKind: "html_widget",
        reason: "unsupported_kind",
      });
      expect(parsed.components[3]).toEqual({
        kind: "degraded",
        componentId: RichComponentId.make("bad-form"),
        originalKind: "form",
        reason: "invalid_schema",
      });
      expect(parsed.components[0]).toEqual(metricCompareComponent);
      expect(parsed.components[2]).toEqual(tableComponent);
      expect(parsed.components[4]).toEqual(excerptComponent);
    }

    expect(parseRichViewComponents([])).toEqual({ ok: false, reason: "empty_components" });
    expect(parseRichViewComponents("bad")).toEqual({ ok: false, reason: "components_not_array" });
  });

  it("disambiguates malformed component ids so they never shadow subsequent valid siblings", () => {
    const parsed = parseRichViewComponents([
      {
        kind: "html_widget",
        componentId: "choice-1",
        html: "<script>evil()</script>",
      },
      checklistComponent,
    ]);

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.validCount).toBe(1);
      expect(parsed.degradedCount).toBe(1);
      expect(parsed.components[0]).toEqual({
        kind: "degraded",
        componentId: RichComponentId.make("degraded-0"),
        originalKind: "html_widget",
        reason: "unsupported_kind",
      });
      expect(parsed.components[1]).toEqual(checklistComponent);
    }
  });
});

describe("Rich content envelopes, validators, and action errors", () => {
  it("exposes the same private-field policy used to suppress submitted form echoes", () => {
    const fields = ["note", "API_KEY", "clientSecret", "backupPasscode"].map((name) => ({ name }));
    expect(fields.filter(({ name }) => isSensitiveRichFormFieldName(name))).toEqual(
      fields.slice(1),
    );
    const values = {
      note: "keep",
      API_KEY: "example",
      clientSecret: "example",
      backupPasscode: "example",
    };
    expect(displayableSubmittedFormValues(fields, values)).toEqual({ note: "keep" });
  });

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

    const parsedChecklist = decodeChecklist(checklistComponent);
    expect(validateRichChoiceSelection(parsedChecklist, ["opt-a"])).toEqual({
      ok: true,
      selectedOptionIds: ["opt-a"],
      selectedLabels: ["Use SQLite WAL mode"],
    });
    expect(validateRichChoiceSelection(parsedChecklist, ["opt-a", "opt-b"])).toEqual({ ok: false });

    const parsedForm = decodeForm(formComponent);
    expect(
      validateRichFormSubmission(parsedForm, {
        branchName: "feat/rich",
        workers: 4,
        strict: true,
        profile: "fast",
        confidence: 90,
      }),
    ).toBe(true);
    expect(validateRichFormSubmission(parsedForm, { workers: 4 })).toBe(false);
    expect(
      validateRichFormSubmission(parsedForm, { branchName: "feat/rich", unknownField: "x" }),
    ).toBe(false);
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

    const structuredBundle = parseRichViewComponents([
      {
        kind: "spec_sheet",
        componentId: "spec-env",
        title: "Deployment configuration",
        items: [
          { label: "Region", value: "ap-northeast-1", mono: true, copyable: true },
          { label: "Replicas", value: 3 },
          { label: "Zero-downtime", value: true },
        ],
      },
      {
        kind: "steps",
        componentId: "steps-rollout",
        title: "Rollout milestones",
        steps: [
          { title: "Schema migration", status: "done", meta: "1.2s" },
          {
            title: "Canary 10% verification",
            status: "active",
            description: "Monitoring P95 latency",
          },
          { title: "Full promotion", status: "waiting" },
        ],
      },
      {
        kind: "option_compare",
        componentId: "compare-db",
        title: "Persistence strategy",
        allowContinue: true,
        options: [
          {
            optionId: "sqlite-wal",
            label: "SQLite WAL + Outbox",
            badge: "Recommended",
            summary: "Single-file transactional durability with zero external broker.",
            points: ["Atomic event + receipt commit", "Sub-millisecond local reads"],
            selected: true,
          },
          {
            optionId: "dual-write",
            label: "Dual-write queue",
            summary: "Separate broker and relational store.",
            points: ["Extra reconciliation surface", "Higher operational overhead"],
          },
        ],
      },
      {
        kind: "option_compare",
        componentId: "compare-bad-single",
        options: [{ optionId: "only-one", label: "Single option" }],
      },
    ]);
    expect(structuredBundle.ok).toBe(true);
    if (structuredBundle.ok) {
      expect(structuredBundle.validCount).toBe(3);
      expect(structuredBundle.degradedCount).toBe(1);
      expect(structuredBundle.components.map((c) => c.kind)).toEqual([
        "spec_sheet",
        "steps",
        "option_compare",
        "degraded",
      ]);
      const compareComp = structuredBundle.components[2];
      if (compareComp?.kind === "option_compare") {
        expect(validateRichChoiceSelection(compareComp, ["sqlite-wal"])).toEqual({
          ok: true,
          selectedOptionIds: ["sqlite-wal"],
          selectedLabels: ["SQLite WAL + Outbox"],
        });
        expect(validateRichChoiceSelection(compareComp, [])).toEqual({ ok: false });
        expect(validateRichChoiceSelection(compareComp, ["sqlite-wal", "dual-write"])).toEqual({
          ok: false,
        });
      }
    }

    const validChart = parseRichViewComponents([
      {
        kind: "chart",
        componentId: "chart-latency",
        chartType: "area",
        title: "P95 latency",
        unit: "ms",
        labels: ["Mon", "Tue", "Wed"],
        series: [
          { label: "Before", values: [48, null, 42] },
          { label: "After", values: [22, 20, 18] },
        ],
      },
      {
        kind: "chart",
        componentId: "chart-bad-donut",
        chartType: "donut",
        labels: ["A", "B"],
        series: [{ label: "Share", values: [-5, 10] }],
      },
      {
        kind: "chart",
        componentId: "chart-mismatched",
        chartType: "bar",
        labels: ["A", "B", "C"],
        series: [{ label: "Count", values: [1, 2] }],
      },
    ]);
    expect(validChart.ok).toBe(true);
    if (validChart.ok) {
      expect(validChart.validCount).toBe(1);
      expect(validChart.degradedCount).toBe(2);
      expect(validChart.components.map((c) => c.kind)).toEqual(["chart", "degraded", "degraded"]);
    }

    expect(
      exceedsRichUiComponentLimit({
        kind: "excerpt",
        snippet: "x".repeat(RICH_UI_EXCERPT_MAX_CHARS + 1),
      }),
    ).toBe(true);
    expect(exceedsRichUiComponentLimit(excerptComponent)).toBe(false);
  });
});
