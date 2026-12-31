import "../../conversation.test.css";
import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { act, render } from "../../../../render";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  chatMarkdownClipboardPayload,
  serializeRenderedMarkdownFragment,
} from "~/domains/conversation/markdown/syntax/markdown-clipboard";
import { setMarkdownTaskChecked } from "@exodus/shared/markdownTaskEdits";
import type { MarkdownExtensions } from "~/domains/conversation/markdown/syntax/markdownHast";

import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import { splitMarkdownBlocks } from "~/domains/conversation/markdown/pipeline/markdownStreamBlocks";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ChatMarkdownImage } from "~/domains/conversation/markdown/blocks/ChatMarkdownMedia";

const USER_MESSAGE: MarkdownExtensions = { userMessage: true };

// Instrument only the local benchmark. Delegate all HAST and island decisions to production.
const streamBench = vi.hoisted(() => ({
  enabled: false,
  closed: new Set<string>(),
  sourceByTree: new WeakMap<object, string>(),
  parses: 0,
  closedParses: 0,
  walks: 0,
  closedWalks: 0,
  closedNodes: 0,
}));
vi.mock(import("~/domains/conversation/markdown/pipeline/markdownIslands"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    renderHastWithIslands: (tree, options) => {
      if (!streamBench.enabled) return actual.renderHastWithIslands(tree, options);
      const source = streamBench.sourceByTree.get(tree);
      const closed = source !== undefined && streamBench.closed.has(source);
      let visited = false;
      return actual.renderHastWithIslands(tree, {
        ...options,
        isIsland(node) {
          if (!visited) {
            streamBench.walks++;
            if (closed) streamBench.closedWalks++;
            visited = true;
          }
          if (closed) streamBench.closedNodes++;
          return options.isIsland(node);
        },
      });
    },
  };
});

const parsedSources = vi.hoisted(() => [] as string[]);
vi.mock(import("~/domains/conversation/markdown/syntax/markdownHast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    renderMarkdownHast: (source, options) => {
      parsedSources.push(source);
      const tree = actual.renderMarkdownHast(source, options);
      if (streamBench.enabled) {
        streamBench.parses++;
        if (streamBench.closed.has(source)) streamBench.closedParses++;
        streamBench.sourceByTree.set(tree, source);
      }
      return tree;
    },
  };
});

function withRecordedParses(): Disposable {
  parsedSources.length = 0;
  return {
    [Symbol.dispose]: () => {
      parsedSources.length = 0;
    },
  };
}

function renderText(text: string, props: Partial<Parameters<typeof ChatMarkdown>[0]> = {}) {
  return render(<ChatMarkdown cwd="/tmp/project" text={text} {...props} />);
}

function buttonsLabelled(container: HTMLElement, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.getAttribute("aria-label") === label,
  );
}

it("keeps decimal markers in nested user lists while documents keep their counter styles", async () => {
  const text = "1. Outer\n   1. Nested\n   7. Skipped\n      1. Deeper\n      4. Fourth";
  await using screen = await render(
    <div className="grid grid-cols-2 gap-8 p-8">
      <section>
        <h2>User message</h2>
        <ChatMarkdown
          cwd={undefined}
          text={text}
          className="user-message-markdown"
          extensions={USER_MESSAGE}
        />
      </section>
      <section>
        <h2>Markdown preview</h2>
        <ChatMarkdown cwd={undefined} text={text} />
      </section>
    </div>,
  );
  await expect.element(screen.getByText("User message", { exact: true })).toBeVisible();
  const [message, preview] = screen.container.querySelectorAll(".chat-markdown");
  expect(
    [...message!.querySelectorAll("ol")].map((list) => getComputedStyle(list).listStyleType),
  ).toEqual(["decimal", "decimal", "decimal"]);
  expect(
    [...preview!.querySelectorAll("ol")].map((list) => getComputedStyle(list).listStyleType),
  ).toEqual(["decimal", "lower-alpha", "lower-roman"]);
});

it("shows unavailable audio when a workspace embed has no thread", async () => {
  await using screen = await renderText("![recording](clip.wav)");
  expect(screen.container.textContent).toContain("Audio unavailable");
  expect(screen.container.querySelector("audio")).toBeNull();
});

it("loads the <picture> source matching the explicit theme prop and updates on change", async () => {
  const pixel =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const assetUrls = new Map<string, string>([
    ["/work/dark.png", `${pixel}#dark`],
    ["/work/light.png", `${pixel}#light`],
  ]);
  const markup =
    '<picture><source media="(prefers-color-scheme: dark)" srcset="/work/dark.png"><img src="/work/light.png" alt="Shot"></picture>';
  const threadRef = {
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("thread-1"),
  };
  const renderPicture = (theme: "light" | "dark") => (
    <MarkdownHostContext
      value={{
        renderAssetMedia: (asset) => {
          const url =
            asset.resource._tag === "media-file"
              ? (assetUrls.get(asset.resource.path) ?? null)
              : null;
          return (
            <ChatMarkdownImage
              src={url}
              alt={asset.alt}
              copyMarkdown={asset.copyMarkdown}
              standalone={asset.standalone ?? false}
              style={asset.style}
              className={asset.className}
              imageProps={asset.imageProps}
              actionsSource={{ kind: "image", name: asset.alt, src: url }}
              onImageExpand={asset.onImageExpand}
            />
          );
        },
      }}
    >
      <ChatMarkdown cwd={undefined} threadRef={threadRef} theme={theme} text={markup} />
    </MarkdownHostContext>
  );

  await using screen = await render(renderPicture("light"));
  await expect.element(screen.getByAltText("Shot")).toHaveAttribute("src", `${pixel}#light`);

  await screen.rerender(renderPicture("dark"));
  await expect.element(screen.getByAltText("Shot")).toHaveAttribute("src", `${pixel}#dark`);
});

it("sizes a raw HTML image by width and height written with px units", async () => {
  const largeImage = `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>',
  )}`;
  const threadRef = {
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("thread-1"),
  };
  await using screen = await render(
    <MarkdownHostContext
      value={{
        renderAssetMedia: (asset) => {
          const url =
            asset.resource._tag === "media-file" && asset.resource.path === "/work/spinner.gif"
              ? largeImage
              : null;
          return (
            <ChatMarkdownImage
              src={url}
              alt={asset.alt}
              copyMarkdown={asset.copyMarkdown}
              standalone={asset.standalone ?? false}
              style={asset.style}
              className={asset.className}
              imageProps={asset.imageProps}
              actionsSource={{ kind: "image", name: asset.alt, src: url }}
              onImageExpand={asset.onImageExpand}
            />
          );
        },
      }}
    >
      <ChatMarkdown
        cwd={undefined}
        threadRef={threadRef}
        parseRawHtml
        text={
          '### PR Review in progress <img src="/work/spinner.gif" alt="spinner" width="14px" height="7px" />'
        }
      />
    </MarkdownHostContext>,
  );
  const image = screen.getByAltText("spinner");
  await expect.element(image).toHaveAttribute("src", largeImage);
  const element = image.element() as HTMLImageElement;
  await element.decode();
  const { width, height } = element.getBoundingClientRect();
  expect({ width, height }).toEqual({ width: 14, height: 7 });
});

it("reuses the parse of a streaming reply's finished blocks and stable extensions on remount", async () => {
  using _parses = withRecordedParses();
  const message = (
    <ChatMarkdown cwd="/tmp/project" text={"Finished block\n\nStill growing"} isStreaming />
  );
  {
    await using first = await render(
      <ChatMarkdown cwd="/tmp/project" text={"Finished block\n\n"} isStreaming />,
    );
    await first.rerender(message);
  }
  await using screen = await render(message);
  await expect.element(screen.getByText("Still growing")).toBeVisible();
  const finishedCalls = parsedSources.filter((source) => source.includes("Finished block"));
  expect(finishedCalls).toHaveLength(1);

  parsedSources.length = 0;
  const extensions = { userMessage: true };
  const stableMsg = (
    <ChatMarkdown cwd="/tmp/project" text="Stable cache test" extensions={extensions} />
  );
  {
    await using first = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        text="Stable cache test"
        extensions={extensions}
        isStreaming
      />,
    );
    await first.rerender(stableMsg);
  }
  await using cachedScreen = await render(stableMsg);
  const countStable = () => parsedSources.filter((source) => source === "Stable cache test").length;
  expect(countStable()).toBe(1);
  await cachedScreen.rerender(
    <ChatMarkdown cwd="/tmp/project" text="Stable cache test" extensions={{ userMessage: true }} />,
  );
  expect(countStable()).toBe(2);
});

it("keeps the same completed paragraph while an incomplete list marker arrives", async () => {
  const prefix = "一段已经写完的内容。\n\n### 每周回顾\n\n- 周末回顾。\n- 整理已有笔记。\n";
  await using screen = await renderText(prefix, { isStreaming: true });
  const previous = screen.getByText("一段已经写完的内容。", { exact: true }).element();
  for (const suffix of ["-", "- ", "- 写", "- 写下新的问题。"]) {
    await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={prefix + suffix} isStreaming />);
    expect(screen.getByText("一段已经写完的内容。", { exact: true }).element()).toBe(previous);
  }
  await screen.rerender(
    <ChatMarkdown cwd="/tmp/project" text={prefix + "- 写下新的问题。"} isStreaming={false} />,
  );
  expect(screen.getByText("一段已经写完的内容。", { exact: true }).element()).toBe(previous);
  await expect.element(screen.getByText("写下新的问题。", { exact: true })).toBeVisible();
});

it("performs zero completed-block reparses or HAST re-walks across streaming deltas", async () => {
  const full = [
    "## Step 1: Setup",
    "",
    "Initial setup paragraph stays complete while following deltas arrive.",
    "",
    "```ts",
    "export const ready = true;",
    "```",
    "",
    "[Step 1]:Setup note stays a normal paragraph without whole-doc fallback.",
    "",
    "## Step 2: Verification",
    "",
    "Streaming tail paragraph that keeps growing across deltas before settlement.",
  ].join("\n");

  const splitPoints = [
    full.indexOf("Initial"),
    full.indexOf("```ts"),
    full.indexOf("export const"),
    full.indexOf("## Step 2: Verification"),
    full.indexOf("that keeps growing"),
    full.length,
  ];

  await using screen = await renderText("", { isStreaming: true });
  let wholeDocumentFallbacks = 0;
  streamBench.enabled = true;
  streamBench.parses = 0;
  streamBench.closedParses = 0;
  streamBench.walks = 0;
  streamBench.closedWalks = 0;
  streamBench.closedNodes = 0;
  try {
    for (const end of splitPoints) {
      const source = full.slice(0, end);
      await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={source} isStreaming />);
      const blocks = splitMarkdownBlocks(source);
      if (!blocks) {
        wholeDocumentFallbacks += 1;
      } else {
        for (const block of blocks.slice(0, -1)) {
          streamBench.closed.add(block);
        }
      }
    }
    await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={full} isStreaming={false} />);
    await expect.element(screen.getByText(/Streaming tail paragraph/)).toBeVisible();

    expect(wholeDocumentFallbacks).toBe(0);
    expect(streamBench.closed.size).toBeGreaterThanOrEqual(3);
    expect(streamBench.closedParses).toBe(0);
    expect(streamBench.closedWalks).toBe(0);
    expect(streamBench.closedNodes).toBe(0);
  } finally {
    streamBench.enabled = false;
    streamBench.closed.clear();
  }
});

it.skipIf(import.meta.env.VITE_EXODUS_BENCH !== "navigation-markdown")(
  "streams the benchmark Markdown fixture",
  async () => {
    using _parses = withRecordedParses();
    const sections = Array.from({ length: 12 }, (_, i) =>
      [
        `## Baseline ${i + 1}: result`,
        `Step ${i + 1} has **two values** to compare before moving on.`,
        ["~~~text", `value ${i + 1} = ${i * 3}`, "~~~"].join("\n"),
        `| item | score |\n| --- | ---: |\n| row-${i + 1} | ${i * 3} |`,
      ].join("\n\n"),
    );
    const text = sections.join("\n\n") + "\n\nMarkdown stream finished.";
    await using screen = await renderText("", { isStreaming: true });
    const frames: number[] = [];
    const frame = () => new Promise<number>((done) => requestAnimationFrame(done));
    let previous = await frame();
    let wholeDocumentFallbacks = 0;
    streamBench.enabled = true;
    try {
      for (let end = 64; end < text.length + 64; end += 64) {
        const source = text.slice(0, end);
        await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={source} isStreaming />);
        const current = await frame();
        frames.push(current - previous);
        previous = current;
        const blocks = splitMarkdownBlocks(source);
        if (!blocks) wholeDocumentFallbacks++;
        for (const block of blocks?.slice(0, -1) ?? []) streamBench.closed.add(block);
      }
      await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={text} isStreaming={false} />);
      await expect.element(screen.getByText("Markdown stream finished.")).toBeVisible();
      expect(screen.container.querySelectorAll("table")).toHaveLength(12);
      expect(wholeDocumentFallbacks).toBe(0);
      expect(streamBench.closedParses).toBe(0);
      expect(streamBench.closedWalks).toBe(0);
      expect(streamBench.parses).toBeGreaterThan(0);
      expect(streamBench.walks).toBeGreaterThan(0);
      console.info(
        "[EXODUS_BENCH_STREAMING_MARKDOWN] " +
          JSON.stringify({
            browser: navigator.userAgent,
            chunkCharacters: 64,
            utf8Bytes: new TextEncoder().encode(text).length,
            frames,
            closedBlocks: streamBench.closed.size,
            wholeDocumentFallbacks,
            parseMisses: streamBench.parses,
            closedBlockReparses: streamBench.closedParses,
            traversals: streamBench.walks,
            closedHastRewalks: streamBench.closedWalks,
            closedVisitedNodes: streamBench.closedNodes,
          }),
      );
    } finally {
      streamBench.enabled = false;
      streamBench.closed.clear();
    }
  },
);

describe("ChatMarkdown favicon privacy and link tooltips", () => {
  it("suppresses private link images while preserving public favicons across updates", async () => {
    const markdown = (url: string) => <ChatMarkdown cwd="/tmp/project" text={`[Link](${url})`} />;
    await using screen = await render(markdown("https://example.com"));
    const { container, rerender } = screen;
    expect([...container.querySelectorAll("img")].map((image) => image.src)).toEqual([
      "https://www.google.com/s2/favicons?domain=example.com&sz=32",
    ]);
    for (const url of ["http://192.168.1.10:8080", "http://localhost:3000", "http://home.arpa"]) {
      await rerender(markdown(url));
      expect(container.querySelectorAll("img")).toHaveLength(0);
    }
    await rerender(markdown("https://example.com"));
    expect(container.querySelectorAll("img")).toHaveLength(1);
  });

  it("shows each link's address on one shared tooltip as the pointer moves between links", async () => {
    await using screen = await renderText(
      "[First](https://example.com/a) and [Second](https://example.org/b)",
    );
    await userEvent.hover(screen.getByRole("link", { name: /First/ }));
    await expect.element(page.getByText("https://example.com/a")).toBeVisible();
    await userEvent.hover(screen.getByRole("link", { name: /Second/ }));
    await expect.element(page.getByText("https://example.org/b")).toBeVisible();
    expect(document.querySelectorAll('[data-slot="tooltip-popup"]')).toHaveLength(1);
  });
});

describe("ChatMarkdown details", () => {
  it("opens collapsed details by click, and by keyboard without losing focus", async () => {
    await using screen = await renderText(
      "<details><summary>First</summary>\n\nHidden one\n\n</details>\n\n<details><summary>Second</summary>\n\nHidden two\n\n</details>",
    );
    await userEvent.click(screen.getByRole("button", { name: "First" }));
    await expect.element(screen.getByText("Hidden one")).toBeVisible();
    await userEvent.tab();
    const second = screen.getByRole("button", { name: "Second" });
    await expect.element(second).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Hidden two")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  });
});

describe("ChatMarkdown streaming and task editing", () => {
  it("runs only a complete single-line shell block after click", async () => {
    const onRunShellCommand = vi.fn();
    const message = (text: string, isStreaming = false) => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        isStreaming={isStreaming}
        onRunShellCommand={onRunShellCommand}
      />
    );
    await using screen = await render(message("```bash\necho hello\n```", true));
    const { container, rerender } = screen;
    const runButtons = () => buttonsLabelled(container, "Run in terminal");
    expect(runButtons()).toHaveLength(0);

    await rerender(message("```bash\necho hello\n```"));
    await act(async () => runButtons()[0]!.click());
    expect(onRunShellCommand).toHaveBeenCalledExactlyOnceWith("echo hello");

    for (const text of [
      "~~~bash\necho tilde\n~~~",
      "> ```bash\n> echo quote\n> ```",
      "````bash\necho four\n````",
      "- Command\n\n  ```bash\n  echo list\n  ```",
      "```bash\r\necho crlf\r\n```\r",
    ]) {
      await rerender(message(text));
      expect(runButtons()).toHaveLength(1);
    }

    for (const text of [
      "```bash\necho one\necho two\n```",
      "```typescript\necho hello\n```",
      "```bash\n\n```",
      "```bash\necho hello\n\n```",
      "```bash\necho hello\\\n```",
      "```bash\necho safe \u202e#\n```",
      "```bash\necho incomplete",
      "~~~bash\necho incomplete",
      "````bash\necho incomplete\n```",
      '<pre><code class="language-bash">echo html</code></pre>',
    ]) {
      await rerender(message(text));
      expect(runButtons()).toHaveLength(0);
    }
  });

  it("edits task text by offset and re-syncs checkboxes when earlier checked items disappear", async () => {
    let editedText: string | undefined;
    let rerender: (next: ReactElement) => Promise<void> = async () => {};
    const message = (text: string): ReactElement => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        onTaskListChange={({ markerOffset, checked }) => {
          const nextText = setMarkdownTaskChecked(text, markerOffset, checked);
          editedText = nextText;
          void rerender(message(nextText));
        }}
      />
    );
    await using rendered = await render(message("- [ ] First\n- [ ] Second"));
    rerender = rendered.rerender;
    const { container } = rendered;
    const checkboxes = () => container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const original = checkboxes()[1]!;
    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]).toBe(original);

    await act(async () => original.click());
    expect(editedText).toBe("- [ ] A longer first task\n- [x] Second");
    await vi.waitFor(() => expect(checkboxes()[1]!.checked).toBe(true));

    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]!.checked).toBe(false);

    await using syncScreen = await renderText("- [x] Completed\n- [ ] Pending", {
      onTaskListChange: () => {},
    });
    await syncScreen.rerender(
      <ChatMarkdown cwd="/tmp/project" text="- [ ] Pending" onTaskListChange={() => {}} />,
    );
    const remaining =
      syncScreen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.checked).toBe(false);
  });
});

describe("ChatMarkdown headings, selection, copy, and links", () => {
  it("keeps insight streaming, reference links, and unique heading anchors", async () => {
    const rule = "─".repeat(20);
    const text = `## Setup\n\nBefore [source][src].\n\n★ Insight ${rule}\nA **streaming** note.`;
    const message = (source: string, isStreaming: boolean) => (
      <ChatMarkdown
        cwd={undefined}
        text={source}
        renderInsights
        lineBreaks
        isStreaming={isStreaming}
      />
    );
    await using screen = await render(message(text, true));
    await expect.element(screen.getByRole("note")).toHaveTextContent("Insight A streaming note.");
    await screen.rerender(
      message(
        `${text}\n${rule}\n\n## Setup\n\nAfter [source][src].\n\n[src]:\n  https://example.com`,
        false,
      ),
    );
    expect([...screen.container.querySelectorAll("h2")].map((heading) => heading.id)).toEqual([
      "user-content-setup",
      "user-content-setup-1",
    ]);
    await expect.element(screen.getByRole("note")).not.toHaveTextContent("After");
  });

  it("never gives two headings the same id even when a suffix matches another heading", async () => {
    await using screen = await renderText(
      '## Setup\n\n## Setup\n\n## Setup-1\n\n<h2 id="install-1">Pinned</h2>\n\n## Install\n\n## Install',
      { parseRawHtml: true },
    );
    expect([...screen.container.querySelectorAll("h2")].map((heading) => heading.id)).toEqual([
      "user-content-setup",
      "user-content-setup-1",
      "user-content-setup-1-1",
      "user-content-install-1",
      "user-content-install",
      "user-content-install-2",
    ]);
  });

  it("selects only a word on double-click and full lines on triple-click beside chips", async () => {
    await using screen = await renderText(
      "Run `migration-gate --dry-run` first.\n\n```txt\nfenced-block word\n```",
    );
    await userEvent.dblClick(screen.getByText("migration-gate --dry-run"), {
      position: { x: 12, y: 8 },
    });
    expect(window.getSelection()?.toString()).toBe("migration");

    await using lineScreen = await renderText(
      "Before [docs](https://example.com/docs) after words\n\nBefore [App.tsx](/tmp/project/src/App.tsx) after words",
    );
    const tripleClickWord = async (paragraph: HTMLElement, word: string) => {
      const text = [...paragraph.childNodes].find((node) => node.textContent?.includes(word))!;
      const range = document.createRange();
      range.setStart(text, text.textContent!.indexOf(word));
      range.setEnd(text, text.textContent!.indexOf(word) + word.length);
      const wordBox = range.getBoundingClientRect();
      const paragraphBox = paragraph.getBoundingClientRect();
      window.getSelection()?.removeAllRanges();
      await userEvent.tripleClick(paragraph, {
        position: {
          x: wordBox.left - paragraphBox.left + wordBox.width / 2,
          y: wordBox.top - paragraphBox.top + wordBox.height / 2,
        },
      });
      return window.getSelection()?.toString().trim();
    };

    const paragraphs = lineScreen.container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    for (const paragraph of paragraphs) {
      expect(await tripleClickWord(paragraph, "Before")).toBe(paragraph.textContent?.trim());
      expect(await tripleClickWord(paragraph, "after")).toBe(paragraph.textContent?.trim());
    }
  });

  it("omits an end item whose selected edge sits inside its link on copy", async () => {
    await using screen = await renderText(
      "1. Install\n2. Configure\n3. Deploy\n4. [Verify](https://example.com/verify)",
    );
    const items = [...screen.container.querySelectorAll("li")];
    const start = items.find((item) => item.textContent === "Configure")!.firstChild!;
    const end = items.at(-1)!.querySelector("a > span")!.lastChild!;
    const range = document.createRange();
    range.setStart(start, 0);
    range.setEnd(end, 0);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const payload = chatMarkdownClipboardPayload(selection);
    expect(payload?.text).toBe("2. Configure\n3. Deploy");
    const pasted = new DOMParser().parseFromString(payload!.html, "text/html");
    expect(serializeRenderedMarkdownFragment(pasted.body)).toBe("2. Configure\n3. Deploy");
  });

  it("keeps file chip tooltips selectable on pointer hover and closes on leave", async () => {
    await using screen = await renderText("[notes](/tmp/project/docs/notes.md)");
    await userEvent.hover(screen.container.querySelector(".chat-markdown-file-link")!);
    const path = page.getByText("/tmp/project/docs/notes.md");
    await expect.element(path).toBeVisible();
    await userEvent.tripleClick(path, { force: true });
    expect(window.getSelection()?.toString().trim()).toBe("/tmp/project/docs/notes.md");
    await commands.resetPointer();
    await expect.element(path).not.toBeInTheDocument();
  });

  it("keeps local editor deep links and rejects unsafe schemes", async () => {
    await using screen = await renderText(
      "[file.md](cursor://file/Users/me/repo/file.md:3) [prompt](cursor://anysphere.cursor-deeplink/prompt) [unsafe](javascript:alert(1))",
    );
    const links = [...screen.container.querySelectorAll("a")];
    const hrefs = links.map((link) => link.getAttribute("href"));
    expect(hrefs.filter(Boolean)).toEqual(["cursor://file/Users/me/repo/file.md:3"]);
    expect(hrefs.slice(1)).toEqual([null, null]);
    expect(screen.container.innerHTML).not.toContain("javascript:");
  });
});

describe("ChatMarkdown host extension slots", () => {
  it("delegates host video player, paragraph chips, citations, and mermaid diagrams via MarkdownHostContext", async () => {
    await using screen = await render(
      <MarkdownHostContext
        value={{
          renderVideoPlayer: ({ label, unavailableDetail }) => (
            <div data-video-fallback={label}>{unavailableDetail ?? "No retry offered"}</div>
          ),
          formatMediaUnavailableError: () => "Missing access",
          hasParagraphChip: (value) => value.includes("$custom"),
          renderParagraphChildren: ({ children }) => <span data-skill-paragraph>{children}</span>,
          renderCitation: ({ citation }) => <cite>{citation.text}</cite>,
        }}
      >
        <ChatMarkdown
          cwd="/tmp/project"
          threadRef={{
            environmentId: EnvironmentId.make("env-1"),
            threadId: ThreadId.make("thread-1"),
          }}
          text={"Use $custom now.\n\n![Demo](/tmp/demo.mp4)"}
        />
      </MarkdownHostContext>,
    );

    expect(screen.container.querySelector("[data-skill-paragraph]")?.textContent).toContain(
      "Use $custom now.",
    );
    expect(screen.container.textContent).not.toContain("Retry video");
  });
});

it("keeps the selected paragraph when a reply settles without changing text", async () => {
  const text = "## 状态\n\n第一段：这是一个已显示的段落。\n\n第二段：我正在读这里。";
  await using screen = await renderText(text, { isStreaming: true });
  const selected = screen.container.querySelectorAll(".chat-markdown p")[1]!;
  const selection = window.getSelection()!;
  selection.selectAllChildren(selected);
  const before = selection.toString();
  expect(before).toBe("第二段：我正在读这里。");
  try {
    await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={text} isStreaming={false} />);
    const afterward = screen.container.querySelectorAll(".chat-markdown p")[1]!;
    expect({
      keptNode: selected === afterward,
      selected: selection.toString(),
    }).toEqual({ keptNode: true, selected: before });
  } finally {
    selection.removeAllRanges();
  }
});

it("still uses whole-document heading ids when late syntax needs it", async () => {
  const text = "## Status\n\nFirst paragraph.\n\nSecond paragraph.";
  await using screen = await renderText(text, { isStreaming: true });
  await screen.rerender(
    <ChatMarkdown cwd="/tmp/project" text={text + "\n\n## Status"} isStreaming />,
  );
  const headingIds = () =>
    Array.from(screen.container.querySelectorAll(".chat-markdown h2")).map((heading) => heading.id);
  expect(headingIds()).toEqual(["user-content-status", "user-content-status-1"]);
  await screen.rerender(
    <ChatMarkdown cwd="/tmp/project" text={text + "\n\n## Status"} isStreaming={false} />,
  );
  expect(headingIds()).toEqual(["user-content-status", "user-content-status-1"]);
});
