import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "@effect/vitest";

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
    const nested = ["# Title", "", "- [ ] parent", "  keeps going", "", "  - [ ] child", ""].join(
      "\n",
    );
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

  it("keeps table alignment and the exact source of other blocks during a cell edit", () => {
    const original = [
      "# 标题",
      "",
      "* 一项",
      "",
      ">引用",
      "",
      "| 栏 | 值 |",
      "| :--- | ---: |",
      "| 单位 | 旧值 |",
      "",
      "末尾  ",
      "",
      "",
    ].join("\r\n");
    const baseline = parseMarkdown(original);
    const edited = {
      ...baseline,
      content: baseline.content?.map((node) =>
        node.type === "markdownTable"
          ? {
              ...node,
              attrs: {
                ...node.attrs,
                rows: [
                  ["栏", "值"],
                  ["单位", "新值"],
                ],
              },
            }
          : node,
      ),
    };
    expect(commitMarkdown(original, JSON.stringify(baseline), JSON.stringify(edited))).toBe(
      original.replace("旧值", "新值"),
    );
  });

  it.effect("saves a new paragraph to disk without rewriting a literal Markdown example", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-md-" });
      const file = paths.join(dir, "notes.md");
      const initial = [
        "~~~md",
        "  ```",
        "## literal heading",
        "````",
        "",
        "~~~",
        "",
        "Notes",
        "",
      ].join("\r\n");
      yield* fs.writeFileString(file, initial);
      const original = yield* fs.readFileString(file);
      const baseline = parseMarkdown(original);
      const edited = {
        ...baseline,
        content: [...(baseline.content ?? []), ...(parseMarkdown("One more").content ?? [])],
      };
      const saved = commitMarkdown(original, JSON.stringify(baseline), JSON.stringify(edited));
      yield* fs.writeFileString(file, saved);
      const reopened = yield* fs.readFileString(file);
      expect(reopened).toBe(initial + "\r\nOne more\r\n");
      expect(parseMarkdown(reopened)).toEqual(edited);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("uses a collision-free fence after editing a block and preserves its final blank line", () => {
    const original = ["~~~md", "```", "example", "~~~", "", "Notes", ""].join("\n");
    const baseline = parseMarkdown(original);
    const body = "```\n  ```` \n## literal\n~~~\n";
    const edited = {
      ...baseline,
      content: baseline.content?.map((node) =>
        node.type === "codeBlock" ? { ...node, content: [{ type: "text", text: body }] } : node,
      ),
    };
    const saved = commitMarkdown(original, JSON.stringify(baseline), JSON.stringify(edited));
    expect(saved).toMatch(/^`{5}md\n/u);
    expect(parseMarkdown(saved)).toEqual(edited);
  });

  it("requires a compatible fence of at least the opening length and permits a longer closer", () => {
    const doc = parseMarkdown(
      ["~~~~example text", "~~~", "````", "    ~~~~", "~~~~~", "", "Outside"].join("\n"),
    );
    expect(doc.content?.map((node) => node.type)).toEqual(["codeBlock", "paragraph"]);
    expect(doc.content?.[0]?.content?.[0]?.text).toBe("~~~\n````\n    ~~~~");
    expect(parseMarkdown(editorToMarkdown(doc))).toEqual(doc);
  });

  it("closes a previously unterminated fence before adding a block beyond EOF", () => {
    const original = "~~~md\n```";
    const baseline = parseMarkdown(original);
    const edited = {
      ...baseline,
      content: [...(baseline.content ?? []), ...(parseMarkdown("Outside").content ?? [])],
    };
    const saved = commitMarkdown(original, JSON.stringify(baseline), JSON.stringify(edited));
    expect(parseMarkdown(saved)).toEqual(edited);
  });

  it("returns the original bytes until the rich-text document changes", () => {
    const original = "# Title\r\n\r\n  spaced  \r\n";
    const baseline = JSON.stringify(parseMarkdown(original));
    expect(commitMarkdown(original, baseline, baseline)).toBe(original);
    const edited = JSON.stringify(parseMarkdown("# Changed\n"));
    expect(commitMarkdown(original, baseline, edited)).toBe("# Changed\n");
  });
});
