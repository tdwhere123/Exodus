import { describe, expect, it } from "vite-plus/test";

import {
  commitMarkdown,
  editorToMarkdown,
  parseMarkdown,
} from "~/domains/editing/markdownDocument";

const source = [
  "# Title",
  "",
  "A **bold** and *italic* line.",
  "",
  "- [ ] open",
  "- [x] done",
  "",
  "```ts",
  "const value = 1",
  "```",
  "",
  "| a | b |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
].join("\n");

describe("markdown documents", () => {
  it("round-trips headings, marks, tasks, code, and tables", () => {
    const parsed = parseMarkdown(source);
    const again = editorToMarkdown(parsed);
    expect(parseMarkdown(again)).toEqual(parsed);
    expect(again).toContain("# Title");
    expect(again).toContain("**bold**");
    expect(again).toContain("- [ ] open");
    expect(again).toContain("- [x] done");
    expect(again).toContain("```ts\nconst value = 1\n```");
    expect(again).toContain("| a | b |");
  });

  it("keeps a child task and a continuation paragraph when only the heading changes", () => {
    const nested = ["# Title", "", "- [ ] parent", "  keeps going", "", "  - [ ] child", ""].join("\n");
    const parsed = parseMarkdown(nested);
    const edited = {
      ...parsed,
      content: (parsed.content ?? []).map((node) =>
        node.type === "heading" ? { ...node, content: [{ type: "text", text: "Renamed" }] } : node,
      ),
    };
    const markdown = editorToMarkdown(edited);
    expect(markdown).toContain("# Renamed");
    expect(markdown).toContain("- [ ] parent");
    expect(markdown).toContain("keeps going");
    expect(markdown).toContain("- [ ] child");
    expect(markdown.indexOf("keeps going")).toBeLessThan(markdown.indexOf("- [ ] child"));
  });

  it("returns the original bytes until the rich-text document changes", () => {
    const original = "# Title\r\n\r\n  spaced  \r\n";
    const baseline = JSON.stringify(parseMarkdown(original));
    expect(commitMarkdown(original, baseline, baseline)).toBe(original);
    const edited = JSON.stringify(parseMarkdown("# Changed\n"));
    expect(commitMarkdown(original, baseline, edited)).toBe("# Changed\n");
  });
});
