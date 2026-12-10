import { describe, expect, it } from "@effect/vitest";
import { RichComponentId } from "@exodus/contracts/content";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Schema from "effect/Schema";

import {
  displayableSubmittedFormValues,
  extractReferencedSourcesFromComponents,
  formatRichSelectionContinuationSummary,
  formatRichViewWriteFailure,
  isSensitiveRichFormFieldName,
  parseRichViewComponents,
  validateRichChoiceSelection,
  validateRichFormSubmission,
  validateRichViewWriteInput,
} from "../../../src/content/rich/richContentValidation.ts";

const decodeSourceRef = Schema.decodeSync(SourceRevisionRef);
const sourceRef = decodeSourceRef({ sourceId: "src-1", revision: 3 });

const tableComponent = {
  kind: "table" as const,
  componentId: RichComponentId.make("tbl-1"),
  title: "Latency Breakdown",
  columns: [
    { key: "service", label: "Service", valueType: "text" as const, sortable: true },
    { key: "p95", label: "P95 ms", valueType: "number" as const, align: "right" as const },
  ],
  rows: [{ rowId: "r1", cells: { service: "gateway", p95: 42 } }],
};

const metricCompareComponent = {
  kind: "metric_compare" as const,
  componentId: RichComponentId.make("metrics-1"),
  items: [{ metricId: "throughput", label: "Throughput", value: 120, unit: "req/s" }],
};

const excerptComponent = {
  kind: "excerpt" as const,
  componentId: RichComponentId.make("excerpt-1"),
  sourceRef,
  author: { kind: "user" as const },
  snippet: "Agreed on the staged rollout plan for Monday.",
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
    { name: "workers", label: "Workers", fieldKind: "number" as const, min: 1, max: 8 },
    { name: "strict", label: "Strict", fieldKind: "toggle" as const },
    {
      name: "profile",
      label: "Profile",
      fieldKind: "select" as const,
      options: [
        { value: "fast", label: "Fast" },
        { value: "safe", label: "Safe" },
      ],
    },
    { name: "confidence", label: "Confidence", fieldKind: "range" as const, min: 0, max: 100 },
  ],
};

describe("Rich content validation", () => {
  it("formats continuation summaries and ignores unsafe notes", () => {
    expect(formatRichSelectionContinuationSummary([" Option A ", "Option B"], "urgent")).toBe(
      "Option A, Option B (urgent)",
    );
    expect(formatRichSelectionContinuationSummary(["Option A"], "<script>evil()</script>")).toBe(
      "Option A",
    );
    expect(formatRichSelectionContinuationSummary([], null)).toBe("none");
    expect(formatRichSelectionContinuationSummary(["x".repeat(2200)])).toHaveLength(2_000);
  });

  it("deduplicates source references across persisted components by source and revision", () => {
    const newerSourceRef = decodeSourceRef({ sourceId: "src-1", revision: 4 });
    const validated = validateRichViewWriteInput({
      components: [
        excerptComponent,
        {
          kind: "artifact_preview",
          componentId: "preview-1",
          title: "Verification Report",
          sourceRef,
          previewMode: "diff",
        },
        { ...excerptComponent, componentId: "excerpt-2", sourceRef: newerSourceRef },
      ],
    });

    if (!validated.ok) throw new Error("Expected valid rich view input");
    expect(validated.components.map(({ kind }) => kind)).toEqual([
      "excerpt",
      "artifact_preview",
      "excerpt",
    ]);
    expect(extractReferencedSourcesFromComponents(validated.components)).toEqual([
      sourceRef,
      newerSourceRef,
    ]);
  });

  it("names missing option_compare and table fields and does not describe a stored placeholder", () => {
    const components = [
      { kind: "option_compare", componentId: "oc1" },
      { kind: "table", componentId: "t1" },
    ];
    const validated = validateRichViewWriteInput({ components });
    expect(validated.ok).toBe(false);
    if (validated.ok || validated.error._tag !== "invalid_view") return;
    const message = formatRichViewWriteFailure(components, validated.error.reason);
    expect(message).toContain("options");
    expect(message).toContain("optionId");
    expect(message).toContain("columns");
    expect(message).toContain("key");
    expect(message).toContain("nothing was stored");
    expect(message).not.toContain("invalid_schema");
    expect(message).not.toContain("no_renderable_component");
  });

  it("names missing select options and range bounds and does not describe a stored placeholder", () => {
    const components = [
      {
        kind: "form",
        componentId: "f-select",
        fields: [{ name: "choice", label: "Choice", fieldKind: "select" }],
      },
      {
        kind: "form",
        componentId: "f-range",
        fields: [{ name: "amount", label: "Amount", fieldKind: "range" }],
      },
    ];
    const validated = validateRichViewWriteInput({ components });
    expect(validated.ok).toBe(false);
    if (validated.ok || validated.error._tag !== "invalid_view") return;
    const message = formatRichViewWriteFailure(components, validated.error.reason);
    expect(message).toContain("options");
    expect(message).toContain("value");
    expect(message).toContain("min");
    expect(message).toContain("max");
    expect(message).toContain("nothing was stored");
    expect(message).not.toContain("invalid_schema");
    expect(message).not.toContain("no_renderable_component");
  });

  it("diagnoses each canonical kind without duplicating its full schema in the tool", () => {
    const missing = {
      table: ["columns", "rows"],
      chart: ["chartType", "labels", "series"],
      metric_compare: ["items"],
      spec_sheet: ["items"],
      steps: ["steps"],
      excerpt: ["sourceRef", "author", "snippet"],
      choice_checklist: ["selectionMode", "options"],
      option_compare: ["options"],
      form: ["fields"],
      artifact_preview: ["sourceRef"],
    };
    for (const [kind, required] of Object.entries(missing)) {
      const components = [{ kind, componentId: "missing" }];
      const result = validateRichViewWriteInput({ components });
      expect(result.ok).toBe(false);
      if (result.ok || result.error._tag !== "invalid_view") {
        throw new Error("Expected an invalid view");
      }
      const message = formatRichViewWriteFailure(components, result.error.reason);
      for (const name of required) expect(message).toContain(name);
      expect(message).toContain("nothing was stored");
    }
  });

  it("degrades unsafe or invalid components independently and disambiguates duplicate IDs", () => {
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
        expect(parsed.components[0]).toMatchObject({ kind: "degraded", reason: "unsafe_content" });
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

    const parsed = parseRichViewComponents([
      metricCompareComponent,
      { kind: "html_widget", componentId: "bad-2", html: "<script>evil()</script>" },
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
    }

    expect(parseRichViewComponents([])).toEqual({ ok: false, reason: "empty_components" });
    expect(parseRichViewComponents("bad")).toEqual({ ok: false, reason: "components_not_array" });

    const shadowed = parseRichViewComponents([
      { kind: "html_widget", componentId: "choice-1", html: "<script>evil()</script>" },
      checklistComponent,
    ]);
    expect(shadowed.ok).toBe(true);
    if (shadowed.ok) {
      expect(shadowed.validCount).toBe(1);
      expect(shadowed.degradedCount).toBe(1);
      expect(shadowed.components[0]).toEqual({
        kind: "degraded",
        componentId: RichComponentId.make("degraded-0"),
        originalKind: "html_widget",
        reason: "unsupported_kind",
      });
      expect(shadowed.components[1]).toEqual(checklistComponent);
    }
  });

  it("validates structured bundles, charts, choice selections, form submissions, and sensitive fields", () => {
    const fields = ["note", "API_KEY", "clientSecret", "backupPasscode"].map((name) => ({ name }));
    expect(fields.filter(({ name }) => isSensitiveRichFormFieldName(name))).toEqual(
      fields.slice(1),
    );
    expect(
      displayableSubmittedFormValues(fields, {
        note: "keep",
        API_KEY: "example",
        clientSecret: "example",
        backupPasscode: "example",
      }),
    ).toEqual({ note: "keep" });

    expect(validateRichChoiceSelection(checklistComponent, ["opt-a"])).toEqual({
      ok: true,
      selectedOptionIds: ["opt-a"],
      selectedLabels: ["Use SQLite WAL mode"],
    });
    expect(validateRichChoiceSelection(checklistComponent, ["opt-a", "opt-b"])).toEqual({
      ok: false,
    });

    expect(
      validateRichFormSubmission(formComponent, {
        branchName: "feat/rich",
        workers: 4,
        strict: true,
        profile: "fast",
        confidence: 90,
      }),
    ).toBe(true);
    expect(validateRichFormSubmission(formComponent, { workers: 4 })).toBe(false);
    expect(
      validateRichFormSubmission(formComponent, { branchName: "feat/rich", unknownField: "x" }),
    ).toBe(false);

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
          { title: "Canary 10%", status: "active", description: "Monitoring P95 latency" },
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
            summary: "Single-file transactional durability.",
            points: ["Atomic commit", "Sub-ms reads"],
            selected: true,
          },
          { optionId: "dual-write", label: "Dual-write queue" },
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
  });
});
