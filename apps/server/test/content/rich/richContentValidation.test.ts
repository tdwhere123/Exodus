import { describe, expect, it } from "@effect/vitest";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Schema from "effect/Schema";

import {
  extractReferencedSourcesFromComponents,
  formatRichSelectionContinuationSummary,
  formatRichViewWriteFailure,
  validateRichViewWriteInput,
} from "../../../src/content/rich/richContentValidation.ts";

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
    const decodeSourceRef = Schema.decodeSync(SourceRevisionRef);
    const sourceRef = decodeSourceRef({ sourceId: "src-1", revision: 3 });
    const newerSourceRef = decodeSourceRef({ sourceId: "src-1", revision: 4 });
    const excerpt = {
      kind: "excerpt",
      componentId: "excerpt-1",
      sourceRef,
      author: { kind: "user" },
      snippet: "Agreed on the rollout plan.",
    };
    const validated = validateRichViewWriteInput({
      components: [
        excerpt,
        {
          kind: "artifact_preview",
          componentId: "preview-1",
          title: "Verification Report",
          sourceRef,
          previewMode: "diff",
        },
        { ...excerpt, componentId: "excerpt-2", sourceRef: newerSourceRef },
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
    if (validated.ok) return;
    expect(validated.error._tag).toBe("invalid_view");
    if (validated.error._tag !== "invalid_view") return;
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
    if (validated.ok) return;
    expect(validated.error._tag).toBe("invalid_view");
    if (validated.error._tag !== "invalid_view") return;
    const message = formatRichViewWriteFailure(components, validated.error.reason);
    expect(message).toContain("options");
    expect(message).toContain("value");
    expect(message).toContain("min");
    expect(message).toContain("max");
    expect(message).toContain("nothing was stored");
    expect(message).not.toContain("invalid_schema");
    expect(message).not.toContain("no_renderable_component");
  });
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
    if (result.ok || result.error._tag !== "invalid_view")
      throw new Error("Expected an invalid view");
    const message = formatRichViewWriteFailure(components, result.error.reason);
    for (const name of required) expect(message).toContain(name);
    expect(message).toContain("nothing was stored");
  }
});
