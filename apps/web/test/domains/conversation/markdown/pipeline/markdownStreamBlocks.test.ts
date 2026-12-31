import { installKatex } from "@exodus/shared/markdownWebHast";
import { toHtml } from "hast-util-to-html";
import katex from "katex";
import { describe, expect, it } from "vite-plus/test";

import { renderMarkdownHast } from "~/domains/conversation/markdown/syntax/markdownHast";
import {
  splitMarkdownBlocks,
  stabilizeStreamingMarkdown,
} from "~/domains/conversation/markdown/pipeline/markdownStreamBlocks";

installKatex(katex);

// Whitespace between top-level blocks collapses in the rendered message.
const renderMarkdown = (source: string, math = false) =>
  toHtml(
    renderMarkdownHast(source, {
      math,
      breaks: false,
      escapeHtml: false,
      insights: source.includes("★ Insight"),
      extensions: {},
    }),
  )
    .replace(/>\s+</g, "><")
    .trim();

const html = (source: string) => renderMarkdown(source);

const punctuatedHeadings = [
  "Step 1: Install",
  "Step 1: Setup",
  "Step 1:Setup",
  "Done:",
  "apps/web",
  "Fix (web)",
  "What's next?",
];

describe("splitMarkdownBlocks", () => {
  it.each([
    "# Title\n\nFirst paragraph with `code` and **bold**.\n\nSecond [link](https://example.com).",
    "## Step 1: Install\n\n## Step 1: Install\n\n[second](#step-1-install-1)",
    "## /home/a/b.ts\n\n## home/a/b.ts",
    "## see https://x.com/a\n\n## see httpsxcoma",
    "## Done:\n\n## Done",
    "## `Setup`\n\n## Setup",
    "## a ` x ` b\n\n## a x b",
    "# Setup\n\n# $$ Setup $$\n\n[second](#setup-1)",
    "# Setup\n\n# Setup\n\n[Second setup](#setup-1)",
    "\ufeff# Setup\n\n# Setup\n\n[second](#setup-1)",
    "> Setup\n> ===\n\n> Setup\n> ===",
    "# onetwo\n\none\ntwo\n===",
    "# Setup\n\n# &#83;etup\n\n[second](#setup-1)",
    "# Setup\n\npara\n\n- a\n\n  ```\n  b\nx\n\nSetup\n===\n",
    "Setup\n===\n\n> ## **Setup**\n\n- # [Setup](https://example.com)\n\n```sh\n# Setup\n```",
    "- one\n- two\n\n- loose three\n\n  continued\n\nAfter the list.",
    "1. first\n\n2. second\n\nText\n\n3) restarted",
    "```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\nafter\n\n~~~\nx\n\n~~~~\n\ny\n~~~\n\nend",
    "> quote\n\n> another quote\n\n> [!NOTE]\n> alert",
    "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter the table.",
    "para\n\n    indented code\n\nnext",
    "Setext\n===\n\nnext\n---\n\n- [ ] task\n- [x] done",
    "- a\n\n  ```\n  x\n\n```\n\nb",
    "- a\n\n  ```\n  x\n\ny\n\n  ```\n\nb",
    "```a``` is inline.\n\nprose\n\n```\none\n\ntwo\n```\n\nafter",
    "intro\n\n★ Insight ─────\nfirst\n\n```\n─────\n```\n\n- point\n─────\n\nafter\n\n`★ Insight ─────`\nsecond\n`─────`\n\nend",
  ])("renders each block as the whole text renders it, at every streamed prefix: %j", (text) => {
    for (let end = 0; end <= text.length; end++) {
      const source = text.slice(0, end);
      const blocks = splitMarkdownBlocks(source) ?? [source];
      expect(blocks.join("")).toBe(source);
      expect(blocks.map(html).join("")).toBe(html(source));
      expect(blocks.map((block) => renderMarkdown(block, true)).join("")).toBe(
        renderMarkdown(source, true),
      );
    }
  });

  it.each(punctuatedHeadings)("keeps splitting headings with prose punctuation: %s", (heading) => {
    expect(splitMarkdownBlocks(`## ${heading}\n\nNext paragraph.`)).toEqual([
      `## ${heading}\n\n`,
      "Next paragraph.",
    ]);
  });

  it("splits paragraphs starting with [label]:text when not a link reference definition", () => {
    expect(splitMarkdownBlocks("[Step 1]:Setup paragraph.\n\nNext paragraph.")).toEqual([
      "[Step 1]:Setup paragraph.\n\n",
      "Next paragraph.",
    ]);
  });

  it("splits only between closed blocks", () => {
    expect(splitMarkdownBlocks("a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf")).toEqual([
      "a\n\n",
      "```\nb\n\nc\n```\n\n- d\n\n- e\n\n",
      "f",
    ]);
    expect(splitMarkdownBlocks("a\n\n---\n\nb")).toEqual(["a\n\n", "---\n\n", "b"]);
  });

  it.each([
    "[ref]\n\n[ref]: /later",
    "a[^x]\n\n[^x]: note",
    "<details>\n\nbody\n\n</details>",
    ":::note\n\ncontent\n\n:::",
    "$$\na\n\nb\n$$",
    "a\r\n\r\nb",
  ])("keeps text with document-wide syntax whole: %j", (text) => {
    expect(splitMarkdownBlocks(text)).toBeNull();
  });
});

describe("stabilizeStreamingMarkdown", () => {
  it("holds back an unclosed trailing table header and partial delimiter while streaming", () => {
    expect(stabilizeStreamingMarkdown("Intro\n\n| 周")).toBe("Intro\n");
    expect(stabilizeStreamingMarkdown("Intro\n\n| 周次 | 主题 | 主要来源 |")).toBe("Intro\n");
    expect(stabilizeStreamingMarkdown("Intro\n\n| 周次 | 主题 |\n| --- |")).toBe("Intro\n");
    const closed = "Intro\n\n| 周次 | 主题 |\n| --- | --- |\n| 1 | 简朴 |";
    expect(stabilizeStreamingMarkdown(closed)).toBe(closed);
  });

  it("keeps closed paragraphs stable while a provider splits the next list marker", () => {
    const prefix = "一段已经写完的内容。\n\n### 每周回顾\n\n- 周末回顾。\n- 整理已有笔记。\n";
    expect(splitMarkdownBlocks(prefix + "-")).toBeNull();
    for (const marker of ["-", "- ", "+", "*", "12.", "12) "]) {
      expect(stabilizeStreamingMarkdown(prefix + marker)).toBe(prefix);
      expect(splitMarkdownBlocks(stabilizeStreamingMarkdown(prefix + marker))).toEqual(
        splitMarkdownBlocks(prefix),
      );
    }
    const complete = prefix + "- 写下新的问题。";
    expect(stabilizeStreamingMarkdown(complete)).toBe(complete);
    expect(splitMarkdownBlocks(complete)).not.toBeNull();
    const code = "```text\n-";
    expect(stabilizeStreamingMarkdown(code)).toBe(code);
    const literal = "正文中的符号 -";
    expect(stabilizeStreamingMarkdown(literal)).toBe(literal);
  });

  it("never trims pipes inside an open fenced code block or ordinary inline prose", () => {
    const fenced = "```txt\n\n| a | b |";
    expect(stabilizeStreamingMarkdown(fenced)).toBe(fenced);
    const prose = "Use foo | bar for union types";
    expect(stabilizeStreamingMarkdown(prose)).toBe(prose);
  });
});
