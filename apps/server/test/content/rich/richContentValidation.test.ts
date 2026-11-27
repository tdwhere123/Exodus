import { describe, expect, it } from "@effect/vitest";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Schema from "effect/Schema";

import {
  extractReferencedSourcesFromComponents,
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
});
