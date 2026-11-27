import { describe, expect, it } from "vite-plus/test";

import { RichComponentId } from "@exodus/contracts/content";
import {
  classifyRichExternalUrl,
  extractSafeRichMarkdownLinks,
  formatRichSelectionContinuationSummary,
  normalizeRichViewTitle,
  parseRichUiInputJson,
  summarizeRichUiComponent,
} from "@exodus/shared/content/richContentParsing";

describe("richContentParsing", () => {
  it("normalizes safe view titles and rejects empty or unsafe input", () => {
    expect(normalizeRichViewTitle("  Latency   Breakdown \n ")).toBe("Latency Breakdown");
    expect(normalizeRichViewTitle("   ")).toBeNull();
    expect(normalizeRichViewTitle("<script>alert(1)</script>")).toBeNull();
    expect(normalizeRichViewTitle(null)).toBeNull();
  });

  it("formats continuation summaries and ignores unsafe notes", () => {
    expect(formatRichSelectionContinuationSummary([" Option A ", "Option B"], "urgent")).toBe(
      "Option A, Option B (urgent)",
    );
    expect(
      formatRichSelectionContinuationSummary(["Option A"], "<script>evil()</script>"),
    ).toBe("Option A");
    expect(formatRichSelectionContinuationSummary([], null)).toBe("none");
  });

  it("parses JSON component arrays and object payloads cleanly", () => {
    const valid = parseRichUiInputJson(
      JSON.stringify({
        components: [
          {
            kind: "metric_compare",
            componentId: "m-1",
            items: [{ label: "P95", value: 42 }],
          },
        ],
      }),
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.validCount).toBe(1);
    }

    expect(parseRichUiInputJson("{bad json")).toEqual({ ok: false, reason: "invalid_json" });
  });

  it("summarizes interaction channels and lifecycle state per component spec", () => {
    expect(
      summarizeRichUiComponent({
        kind: "choice_checklist",
        componentId: RichComponentId.make("c-1"),
        selectionMode: "single",
        options: [{ optionId: "a", label: "A" }],
      }),
    ).toEqual({
      componentId: RichComponentId.make("c-1"),
      kind: "choice_checklist",
      interactionChannel: "server",
      sourceScoped: false,
      degraded: false,
      invalidated: false,
    });

    expect(
      summarizeRichUiComponent({
        kind: "degraded",
        componentId: RichComponentId.make("d-1"),
        originalKind: "form",
        reason: "invalid_schema",
      }),
    ).toEqual({
      componentId: RichComponentId.make("d-1"),
      kind: "degraded",
      interactionChannel: "readonly",
      sourceScoped: false,
      degraded: true,
      invalidated: false,
    });
  });

  it("classifies external URLs and filters unsafe markdown links", () => {
    expect(classifyRichExternalUrl("<https://example.com/docs?q=1>")).toEqual({
      ok: true,
      href: "https://example.com/docs?q=1",
      protocol: "https:",
    });
    expect(classifyRichExternalUrl("javascript:alert(1)")).toEqual({
      ok: false,
      reason: "unsafe_protocol",
    });
    expect(classifyRichExternalUrl("not a url")).toEqual({
      ok: false,
      reason: "invalid_url",
    });

    const extracted = extractSafeRichMarkdownLinks(
      "See [Docs](https://example.com/a), [Bad](javascript:alert(1)), [Dup](https://example.com/a), and [Local](./file.ts).",
    );
    expect(extracted).toEqual([
      { href: "https://example.com/a", protocol: "https:" },
    ]);
  });
});
