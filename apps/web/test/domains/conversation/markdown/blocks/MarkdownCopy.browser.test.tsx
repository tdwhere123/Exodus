import "../../conversation.test.css";
import { render } from "../../../../render";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  chatMarkdownClipboardPayload,
  serializeRenderedMarkdownFragment,
} from "~/domains/conversation/markdown/syntax/markdown-clipboard";
import type { MarkdownExtensions } from "~/domains/conversation/markdown/syntax/markdownHast";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { MarkdownCodeBlock } from "~/domains/conversation/markdown/blocks/MarkdownCodeBlock";
import { MarkdownTable } from "~/domains/conversation/markdown/blocks/MarkdownTable";

const USER_MESSAGE: MarkdownExtensions = { userMessage: true };

function renderMarkdown(text: string, props: Partial<Parameters<typeof ChatMarkdown>[0]> = {}) {
  return render(<ChatMarkdown cwd="/tmp/project" text={text} {...props} />);
}

describe("Markdown clipboard copy", () => {
  it("copies a fully selected callout as alert Markdown and a partial one as text", async () => {
    await using screen = await renderMarkdown("> [!WARNING]\n> Back up first.");
    const [label, body] = screen.container.querySelectorAll('[role="note"] > p');
    const select = (startNode: Node, endNode: Node, endOffset: number) => {
      const range = document.createRange();
      range.setStart(startNode, 0);
      range.setEnd(endNode, endOffset);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return chatMarkdownClipboardPayload(selection)?.text;
    };
    const labelText = label!.lastChild!;
    const bodyText = body!.firstChild!;

    expect(select(labelText, bodyText, bodyText.textContent!.length)).toBe(
      "> [!WARNING]\n> Back up first.",
    );
    expect(select(labelText, bodyText, "Back up".length)).toBe("Warning\n\nBack up");
  });

  it.each([
    { text: "   Plan\nnext" },
    { text: "Plan\n            Deep\n                        Deeper" },
    { text: "Plan\n\tTabbed\n \t Mixed" },
    { text: "- item\n    more\n      deeper\n- next" },
    { text: "Plan\n   Step one\n        Detail a", from: "Step one" },
  ])(
    "copies user lines identically whether leading whitespace markers are active: $text",
    async (copy: { text: string; from?: string }) => {
      const copied = async (extensions: MarkdownExtensions) => {
        await using screen = await renderMarkdown(copy.text, {
          className: "user-message-markdown",
          lineBreaks: true,
          parseRawHtml: false,
          extensions,
        });
        const range = document.createRange();
        range.selectNodeContents(screen.container);
        if (copy.from) {
          const walker = document.createTreeWalker(screen.container, NodeFilter.SHOW_TEXT);
          let line = walker.nextNode();
          while (line && !line.textContent!.includes(copy.from)) line = walker.nextNode();
          range.setStart(line!, line!.textContent!.indexOf(copy.from) + 3);
        }
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        return { payload: chatMarkdownClipboardPayload(selection), selected: selection.toString() };
      };
      const shown = await copied({ userMessage: true, leadingWhitespace: true });
      expect(shown).toEqual(await copied({ userMessage: true }));
    },
  );

  it("copies partial inline code without prose escapes", async () => {
    await using screen = await renderMarkdown("Read `items[0]*_x` and a*b*c.");
    const code = screen.container.querySelector("p code")!.firstChild!;
    const range = document.createRange();
    range.setStart(code, 0);
    range.setEnd(code, "items[0]*_".length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("items[0]*_");
  });

  it.each([
    {
      source: "10. First\n11. Second\n12. Third\n\nAfter.",
      from: "Second",
      text: "11. Second\n12. Third\n\nAfter.",
    },
    {
      source: "1. A\n2. B\n7. C\n8. D\n\nAfter.",
      from: "D",
      userMessage: true,
      text: "8. D\n\nAfter.",
    },
    {
      source: "1. Outer\n2. Next\n   1. Inner\n   2. Deeper\n\nAfter.",
      from: "Deeper",
      text: "2. 2. Deeper\n\nAfter.",
    },
    {
      source: "1. Install\n2. Configure\n3. Deploy",
      from: "Configure",
      to: "Deploy",
      text: "2. Configure\n3. Deploy",
    },
    {
      source: "1. A\n2. B\n7. C\n8. D",
      from: "B",
      to: "C",
      userMessage: true,
      text: "2. B\n7. C",
    },
    {
      source: "- Install\n- Configure\n- Deploy",
      from: "Configure",
      to: "Deploy",
      text: "- Configure\n- Deploy",
    },
  ])(
    "copies $text with list markers preserved",
    async ({
      source,
      from,
      to,
      userMessage,
      text,
    }: {
      source: string;
      from: string;
      to?: string;
      userMessage?: boolean;
      text: string;
    }) => {
      await using screen = await renderMarkdown(
        source,
        userMessage ? { extensions: USER_MESSAGE } : {},
      );
      const itemText = (shown: string) =>
        [...screen.container.querySelectorAll("li")]
          .flatMap((item) => [...item.childNodes])
          .find((node) => node.nodeType === Node.TEXT_NODE && node.textContent === shown)!;
      const end = to
        ? itemText(to)
        : [...screen.container.querySelectorAll("p")].at(-1)!.firstChild!;
      const range = document.createRange();
      range.setStart(itemText(from), 0);
      range.setEnd(end, end.textContent!.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const payload = chatMarkdownClipboardPayload(selection);
      expect(payload?.text).toBe(text);
      expect(
        serializeRenderedMarkdownFragment(
          new DOMParser().parseFromString(payload!.html, "text/html").body,
        ),
      ).toBe(text);
    },
  );
});

describe("markdown copy without async clipboard and rich table HTML", () => {
  const originalClipboard = navigator.clipboard;

  function withMockClipboard(value: unknown): Disposable {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value });
    return {
      [Symbol.dispose]: () => {
        vi.restoreAllMocks();
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: originalClipboard,
        });
      },
    };
  }

  it("copies code and table blocks through the execCommand fallback when clipboard writeText is unavailable", async () => {
    using _clipboard = withMockClipboard(undefined);
    const execCommand = vi.spyOn(document, "execCommand").mockReturnValue(true);

    await using screen = await render(
      <div>
        <MarkdownCodeBlock
          code={"echo hi\n"}
          language="sh"
          fenceTitle={null}
          theme="light"
          isStreaming={false}
        >
          <pre>
            <code>echo hi</code>
          </pre>
        </MarkdownCodeBlock>
        <MarkdownTable>
          <thead>
            <tr>
              <th>Col</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Val</td>
            </tr>
          </tbody>
        </MarkdownTable>
      </div>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await vi.waitFor(() => expect(execCommand).toHaveBeenCalledWith("copy"));

    execCommand.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Copy table" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Copy as Markdown" }));
    await vi.waitFor(() => expect(execCommand).toHaveBeenCalledWith("copy"));
  });

  it("writes table HTML as plain text and rich text/html flavor", async () => {
    const writes: Array<Record<string, string>> = [];
    using _clipboard = withMockClipboard({
      writeText: vi.fn().mockResolvedValue(undefined),
      write: vi.fn(async (items: ClipboardItem[]) => {
        const entry: Record<string, string> = {};
        for (const item of items) {
          for (const type of item.types) {
            const blob = await item.getType(type);
            entry[type] = await blob.text();
          }
        }
        writes.push(entry);
      }),
    });

    await using screen = await render(
      <MarkdownTable>
        <thead>
          <tr>
            <th>Item</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Book</td>
          </tr>
        </tbody>
      </MarkdownTable>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Copy table" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Copy as HTML" }));
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!["text/plain"]).toMatch(/^<table[\s>]/);
    expect(writes[0]!["text/html"]).toContain('<meta charset="utf-8">');
  });

  it("loads KaTeX on demand, renders accessible MathML, and copies the original LaTeX", async () => {
    await using screen = await renderMarkdown("Area $\\pi r^2$ and\n\n$$\nE = mc^2\n$$");
    // Until KaTeX loads, the formulas stay readable as their TeX source.
    await vi.waitFor(() =>
      expect(screen.container.querySelectorAll("[data-markdown-math] .katex")).toHaveLength(2),
    );
    const mathNodes = [...screen.container.querySelectorAll<HTMLElement>("[data-markdown-math]")];
    expect(mathNodes.map((node) => node.dataset.markdownMath)).toEqual(["inline", "display"]);
    for (const node of mathNodes) {
      expect(node.querySelector(".katex")).not.toBeNull();
      // The stylesheet loads with KaTeX itself, not with the markdown styles.
      expect(getComputedStyle(node.querySelector(".katex")!).fontFamily).toContain("KaTeX_Main");
      expect(node.querySelector(".katex-mathml math")).not.toBeNull();
      expect(node.querySelector(".katex-html[aria-hidden='true']")).not.toBeNull();
      const box = node.getBoundingClientRect();
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
    }

    const paragraph = screen.container.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const payload = chatMarkdownClipboardPayload(selection);
    expect(payload?.text).toBe("Area \\(\\pi r^2\\) and");
    selection.removeAllRanges();
  });
});
