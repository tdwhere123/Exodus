import type { Element, ElementContent, Root } from "hast";
import { toHtml } from "hast-util-to-html";
import katex from "katex";
import { describe, expect, it } from "vite-plus/test";

import {
  compileChatMarkdownHast,
  installKatex,
  markdownTree,
} from "../../../src/content/markdown/markdownWebHast.ts";

installKatex(katex);

function findElements(node: Root | Element, predicate: (el: Element) => boolean): Element[] {
  const matches: Element[] = [];
  for (const child of node.children as ElementContent[]) {
    if (child.type !== "element") continue;
    if (predicate(child)) matches.push(child);
    matches.push(...findElements(child, predicate));
  }
  return matches;
}

describe("compileChatMarkdownHast", () => {
  it("renders inline and display math via KaTeX HTML+MathML with clipboard LaTeX", () => {
    const markdown = [
      String.raw`Costs $34.58 and $15.00, then $x^2 \text{ for } n$ and \(y + 1\).`,
      "",
      "$$",
      "a + b",
      "$$",
      "",
      String.raw`\[`,
      "c + d",
      String.raw`\]`,
      "",
      "```math",
      "e^2",
      "```",
    ].join("\n");

    const tree = compileChatMarkdownHast(markdown, { math: true });
    const html = toHtml(tree);
    expect(html).toContain("Costs $34.58 and $15.00, then ");

    const mathNodes = findElements(
      tree,
      (el) => el.tagName === "span" && el.properties.dataMarkdownMath !== undefined,
    );
    expect(mathNodes).toHaveLength(5);
    expect(mathNodes.map((el) => el.properties.dataMarkdownMath)).toEqual([
      "inline",
      "inline",
      "display",
      "display",
      "display",
    ]);
    expect(mathNodes.map((el) => el.properties.dataMarkdownCopy)).toEqual([
      String.raw`\(x^2 \text{ for } n\)`,
      String.raw`\(y + 1\)`,
      "\\[\na + b\n\\]\n\n",
      "\\[\nc + d\n\\]\n\n",
      "\\[\ne^2\n\\]\n\n",
    ]);

    for (const node of mathNodes) {
      expect(findElements(node, (el) => el.tagName === "math").length).toBe(1);
      expect(
        findElements(
          node,
          (el) => el.tagName === "annotation" && el.properties.encoding === "application/x-tex",
        ).length,
      ).toBe(1);
      expect(
        findElements(
          node,
          (el) =>
            Array.isArray(el.properties.className) &&
            el.properties.className.includes("katex-html") &&
            el.properties.ariaHidden === "true",
        ).length,
      ).toBe(1);
    }
  });

  it("handles control bytes, blank display lines, invalid TeX, unclosed fences, and table dollars", () => {
    expect(toHtml(compileChatMarkdownHast("Pasted: $a\u001bb + c$", { math: true }))).toContain(
      'data-markdown-math="inline"',
    );
    expect(
      toHtml(compileChatMarkdownHast("$$\na = 1 \\\\\n\nb = 2\n$$", { math: true })),
    ).toContain('data-markdown-math="display"');
    expect(
      toHtml(compileChatMarkdownHast(String.raw`$\notARealCommand{x}$`, { math: true })),
    ).toContain('data-markdown-math="inline"');
    expect(toHtml(compileChatMarkdownHast("$$\n\\frac{a}{b}", { math: true }))).toBe(
      "<p>$$\n\\frac{a}{b}</p>",
    );
    expect(toHtml(compileChatMarkdownHast("```math\nx^2", { math: true }))).toBe(
      '<pre><code class="language-math">x^2\n</code></pre>',
    );
    expect(
      toHtml(compileChatMarkdownHast("Set $HOME,$PATH and $FOO to `$BAR`.", { math: true })),
    ).toBe('<p>Set $HOME,$PATH and $FOO to <code data-inline-code="">$BAR</code>.</p>');
    expect(
      toHtml(
        compileChatMarkdownHast(
          "| [a](https://example.com/$x) | `$x` | y$ |\n| --- | --- | --- |",
          {
            math: true,
          },
        ),
      ),
    ).toContain("<table>");
  });

  it("sanitizes authored XSS, SVG/MathML, and forged math/directive/history attributes BEFORE restoring nodes", () => {
    const hostile = [
      'Prose <script>alert(1)</script> <svg onload="alert(1)"><a href="javascript:alert(1)"><text>t</text></a></svg>',
      '<math><mi>forged-math</mi></math> <span data-markdown-math="display" data-markdown-copy="forged-copy" id="exodus-math-0">kept</span>',
      String.raw`$\href{javascript:alert(1)}{click}$ and $y$`,
    ].join("\n\n");

    const tree = compileChatMarkdownHast(hostile, { math: true });
    const html = toHtml(tree);

    expect(html).not.toContain("<script");
    expect(html).not.toContain("onload");
    expect(html).not.toContain("forged-copy");
    expect(html).not.toContain("<math><mi>");
    expect(html).toContain('id="user-content-exodus-math-0"');
    expect(html).toContain("kept");
    expect(
      findElements(tree, (el) => el.tagName === "a" && typeof el.properties.href === "string"),
    ).toEqual([]);

    const mathNodes = findElements(
      tree,
      (el) => el.tagName === "span" && el.properties.dataMarkdownMath !== undefined,
    );
    expect(mathNodes).toHaveLength(2);
    expect(mathNodes.map((el) => el.properties.dataMarkdownCopy)).toEqual([
      String.raw`\(\href{javascript:alert(1)}{click}\)`,
      String.raw`\(y\)`,
    ]);
  });

  it("preserves exodus://history links even alongside raw HTML details while blocking forged tokens", () => {
    const markdown =
      "<details><summary>Log</summary>\n\n[Turn 1](exodus://history?conversationId=conv-1&messageId=m-1) and [Fake](#exodus-history-0)\n\n</details>";
    const html = toHtml(compileChatMarkdownHast(markdown));
    expect(html).toContain('href="exodus://history?conversationId=conv-1&#x26;messageId=m-1"');
    expect(html).toContain('href="#exodus-history-0"');
  });

  it("supports escapeHtml, skipHtml, inert, preview, hooks, and userMessage modes", () => {
    expect(
      toHtml(compileChatMarkdownHast("a <b>x</b> and <https://a.dev>", { escapeHtml: true })),
    ).toBe('<p>a &#x3C;b>x&#x3C;/b> and <a href="https://a.dev">https://a.dev</a></p>');
    expect(toHtml(compileChatMarkdownHast("a <b>x</b> tail", { skipHtml: true }))).toBe(
      "<p>a x tail</p>",
    );
    expect(
      toHtml(
        compileChatMarkdownHast(
          "[a](https://x.dev) ![alt](https://x.dev/a.png) `code` <img src=y>\n\n```mermaid\nA\n```",
          { extensions: { inert: true } },
        ),
      ),
    ).toBe('<p>a alt code </p>\n<pre><code class="language-text">A\n</code></pre>');

    const preview = { fallback: "Empty", maxLength: 16 };
    const previewHtml = toHtml(
      compileChatMarkdownHast("# H\n\n- **one**\n\n$$\na\n$$", {
        math: true,
        extensions: { preview },
      }),
    );
    expect(previewHtml).toContain("H one ");
    expect(previewHtml).toContain('data-markdown-math="inline"');
    expect(previewHtml).toContain(String.raw`data-markdown-copy="\(a\)"`);
    expect(toHtml(compileChatMarkdownHast("<!-- comment -->", { extensions: { preview } }))).toBe(
      "Empty",
    );

    const hooked = toHtml(
      compileChatMarkdownHast("Hi :rocket: `#1` #1 and ![shot](/api/1)", {
        extensions: {
          hooks: {
            expandEmoji: (s) => s.replaceAll(":rocket:", "🚀"),
            autolinks: (s) =>
              [...s.matchAll(/#(\d+)/g)].map((m) => ({
                index: m.index,
                text: m[0],
                label: m[0],
                url: `https://example.com/${m[1]}`,
                kind: "ref",
              })),
            resolveImageUrl: (src) => `https://cdn.example.com${src}`,
          },
        },
      }),
    );
    expect(hooked).toContain("Hi 🚀");
    expect(hooked).toContain('<code data-inline-code="">#1</code>');
    expect(hooked).toContain(
      '<a href="https://example.com/1" data-pull-request-autolink="ref">#1</a>',
    );
    expect(hooked).toContain('src="https://cdn.example.com/api/1"');

    expect(
      toHtml(
        compileChatMarkdownHast("~one~ ~~two~~\n\n3. a\n7. b\n\n-      wide\n         next", {
          breaks: true,
          extensions: { userMessage: true, leadingWhitespace: true },
        }),
      ),
    ).toBe(
      '<p>~one~ <del>two</del></p>\n<ol start="3">\n<li>a</li>\n<li value="7">b</li>\n</ol>\n<ul>\n<li>wide<br>\n<span data-leading-whitespace="">  </span>next</li>\n</ul>',
    );
  });

  it("parses unsanitized structural trees via markdownTree", () => {
    const html = toHtml(
      markdownTree("~single~ ~~double~~ and $x^2$", { singleTilde: false, math: true }),
    );
    expect(html).toContain("~single~ <del>double</del> and ");
    expect(html).toContain('data-markdown-math="inline"');
    expect(html).toContain(String.raw`data-markdown-copy="\(x^2\)"`);
  });
});
