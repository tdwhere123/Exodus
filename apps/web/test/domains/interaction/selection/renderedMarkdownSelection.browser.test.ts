import { expect, it } from "vite-plus/test";

import {
  attachmentInlineSelectionSource,
  renderedMarkdownFileInlineSelectionSource,
} from "~/domains/interaction/selection/InlineSelectionRoot";
import { readRenderedMarkdownSpan } from "~/domains/interaction/selection/renderedMarkdownSelection";

function renderedRange(markup: string, paragraph: number) {
  const root = document.createElement("div");
  // Test fixtures supply visible paragraphs; we never render this HTML in the app.
  root.innerHTML = `<div class="chat-markdown">${markup}</div>`;
  const target = root.querySelectorAll("p")[paragraph]!;
  const range = document.createRange();
  range.selectNodeContents(target);
  return { root, range };
}

function fromRendered(markup: string, paragraph: number, source: string) {
  const { root, range } = renderedRange(markup, paragraph);
  return readRenderedMarkdownSpan(root, range, source);
}

it("keeps the rendered quote source on its file and exact line", () => {
  const getText = () => "# Notes\n\nRepeated\n\nRepeated\n";
  const path = "project/outline.md";
  const projectId = "project-one";
  const selection = renderedMarkdownFileInlineSelectionSource({ path, projectId, getText });
  expect(selection).toEqual({
    kind: "file",
    label: "outline.md",
    path,
    projectId,
    getText,
    readRenderedSpan: readRenderedMarkdownSpan,
  });
  const { root, range } = renderedRange("<h1>Notes</h1><p>Repeated</p><p>Repeated</p>", 1);
  expect(selection.readRenderedSpan?.(root, range, selection.getText())).toEqual({
    excerpt: "Repeated",
    startLine: 5,
    endLine: 5,
  });
  expect(renderedMarkdownFileInlineSelectionSource({ path, getText })).not.toHaveProperty(
    "projectId",
  );
  expect(attachmentInlineSelectionSource({ name: path, getText })).toEqual({
    kind: "attachment",
    label: "outline.md",
    getText,
  });
});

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
