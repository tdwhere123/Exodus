import { expect, it } from "vite-plus/test";
import { readRenderedMarkdownSpan } from "~/domains/files/preview-core/source/renderedMarkdownSelection";

function fromRendered(markup: string, paragraph: number, source: string) {
  const root = document.createElement("div");
  // Test fixtures supply visible paragraphs; we never render this HTML in the app.
  root.innerHTML = `<div class="chat-markdown">${markup}</div>`;
  const target = root.querySelectorAll("p")[paragraph]!;
  const range = document.createRange();
  range.selectNodeContents(target);
  return readRenderedMarkdownSpan(root, range, source);
}

it("maps the selected duplicate to its own paragraph in the source", () => {
  const source = "# Start\n\n检查结果\n\n# End\n\n检查结果\n";
  const render = "<h1>Start</h1><p>检查结果</p><h1>End</h1><p>检查结果</p>";
  expect(fromRendered(render, 0, source)).toEqual({
    excerpt: "检查结果",
    startLine: 3,
    endLine: 3,
  });
  expect(fromRendered(render, 1, source)).toEqual({
    excerpt: "检查结果",
    startLine: 7,
    endLine: 7,
  });
});

it("keeps the exact line through inline emphasis but omits an unproven line", () => {
  expect(
    fromRendered("<p>A <strong>bold</strong> paragraph</p>", 0, "A **bold** paragraph"),
  ).toEqual({
    excerpt: "A bold paragraph",
    startLine: 1,
    endLine: 1,
  });
  expect(fromRendered("<p>from a transformed block</p>", 0, "# different source")).toEqual({
    excerpt: "from a transformed block",
  });
  expect(fromRendered("<p>same raw text</p>", 0, "<p>same raw text</p>")).toEqual({
    excerpt: "same raw text",
  });
});

it("keeps the physical source offsets when YAML frontmatter is hidden", () => {
  const source = "---\r\ntitle: Fixture\r\n---\r\n\r\n# Start\r\n\r\n引用示例";
  expect(fromRendered("<h1>Start</h1><p>引用示例</p>", 0, source)).toEqual({
    excerpt: "引用示例",
    startLine: 7,
    endLine: 7,
  });
});
