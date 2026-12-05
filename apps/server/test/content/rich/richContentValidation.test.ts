import { describe, expect, it } from "@effect/vitest";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Schema from "effect/Schema";

import {
  extractReferencedSourcesFromComponents,
  formatRichViewWriteFailure,
  validateRichViewWriteInput,
} from "../../../src/content/rich/richContentValidation.ts";

describe("Rich content validation", () => {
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
