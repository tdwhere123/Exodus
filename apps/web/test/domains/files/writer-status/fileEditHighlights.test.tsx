import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { ActiveWriterVeil, WriterEditRecap } from "~/domains/files/writer-status/ActiveWriterVeil";
import {
  computeFileEditSummary,
  countPatchStats,
} from "~/domains/files/writer-status/fileEditHighlights";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

describe("file edit highlights", () => {
  it("returns null for identical contents or line-ending-only differences", () => {
    expect(computeFileEditSummary("notes.md", "a\nb\n", "a\nb\n")).toBeNull();
    expect(computeFileEditSummary("notes.md", "a\r\nb\r\n", "a\nb\n")).toBeNull();
  });

  it("identifies changed lines, hunk count, and first changed line for edits", () => {
    const prev = ["line 1", "line 2", "line 3", "line 4", "line 5", "line 6", "line 7"].join("\n");
    const next = [
      "line 1",
      "line 2 updated",
      "line 2.5 inserted",
      "line 3",
      "line 4",
      "line 5",
      "line 6",
      "line 7 updated",
    ].join("\n");
    const summary = computeFileEditSummary("notes.md", prev, next);
    expect(summary).not.toBeNull();
    expect(summary?.firstChangedLine).toBe(2);
    expect(Array.from(summary?.changedLines ?? [])).toEqual([2, 3, 8]);
    expect(summary?.addedLines).toBe(3);
    expect(summary?.removedLines).toBe(2);
    expect(summary?.hunkCount).toBeGreaterThanOrEqual(1);
  });

  it("highlights only the newly appended line when the original file lacks a trailing newline", () => {
    const summary = computeFileEditSummary("notes.md", "line 1\nline 2", "line 1\nline 2\nline 3");
    expect(summary).not.toBeNull();
    expect(Array.from(summary?.changedLines ?? [])).toEqual([3]);
    expect(summary?.firstChangedLine).toBe(3);
    expect(summary?.addedLines).toBe(1);
    expect(summary?.removedLines).toBe(0);
  });

  it("anchors deletion-only edits to a valid 1-based line", () => {
    const summary = computeFileEditSummary("notes.md", "only line\n", "");
    expect(summary).not.toBeNull();
    expect(summary?.changedLines.size).toBe(0);
    expect(summary?.removedLines).toBe(1);
    expect(summary?.firstChangedLine).toBe(1);
  });

  it("counts unified patch stats without counting file headers", () => {
    const patch = [
      '--- "notes.md"',
      '+++ "notes.md"',
      "@@ -1,2 +1,3 @@",
      " keep",
      "-old",
      "+new 1",
      "+new 2",
    ].join("\n");
    expect(countPatchStats(patch)).toEqual({ added: 2, removed: 1, lineCount: 7 });
  });
});

describe("co-reading writer status and recap", () => {
  const writer = { kind: "bot", name: "Mira", portraitSrc: "/mira.webp" } as const;
  const summary = computeFileEditSummary("notes.md", "one\ntwo\n", "one\ntwo updated\nthree\n")!;

  it("shows live diff stats and line jump inside ActiveWriterVeil without obscuring mist", () => {
    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ActiveWriterVeil
          active
          writer={writer}
          editSummary={summary}
          onJumpToChange={vi.fn()}
          onStopWriter={vi.fn()}
        />
      </GTProvider>,
    );
    expect(html).toContain('data-slot="writer-edge-progress"');
    expect(html).not.toContain('data-slot="writer-mist"');
    expect(html).toContain("Mira is editing this file");
    expect(html).toContain("+2");
    expect(html).toContain("−1");
    expect(html).toContain("Line 2");
  });

  it("renders a settled post-edit recap with jump, compare, and dismiss actions", () => {
    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <WriterEditRecap
          writer={writer}
          summary={summary}
          onJumpToChange={vi.fn()}
          onToggleCompare={vi.fn()}
          onDismiss={vi.fn()}
        />
      </GTProvider>,
    );
    expect(html).toContain('data-settled="true"');
    expect(html).toContain("Mira updated this file");
    expect(html).toContain("+2");
    expect(html).toContain("−1");
    expect(html).toContain("Line 2");
    expect(html).toContain(">Compare diff</button>");
    expect(html).toContain('aria-label="Dismiss"');
  });
});
