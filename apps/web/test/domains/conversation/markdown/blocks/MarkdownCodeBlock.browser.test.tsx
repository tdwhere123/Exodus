import "../../conversation.test.css";
import { render } from "../../../../render";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { resolveDiffThemeName } from "~/ui/code/diffRendering";
import { getSyntaxHighlighterPromise } from "~/ui/code/syntaxHighlighting";

import {
  MarkdownCodeBlock,
  SuspenseShikiCodeBlock,
} from "~/domains/conversation/markdown/blocks/MarkdownCodeBlock";
import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";

const originalClipboard = navigator.clipboard;

function withMockClipboard(value: unknown): Disposable {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });
  return {
    [Symbol.dispose]: () => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
    },
  };
}

it("strips a single trailing newline when copying and toggles line wrapping", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  using _clipboard = withMockClipboard({ writeText });

  await using screen = await render(
    <MarkdownCodeBlock
      code={"console.log('hi')\n"}
      language="ts"
      fenceTitle="demo.ts"
      theme="light"
      isStreaming={false}
    >
      <pre>
        <code>console.log('hi')</code>
      </pre>
    </MarkdownCodeBlock>,
  );

  await expect.element(screen.getByText("demo.ts")).toBeVisible();
  const wrapButton = screen.getByRole("button", { name: "Disable line wrap" });
  await wrapButton.click();
  await expect
    .element(screen.getByRole("button", { name: "Wrap lines" }))
    .toHaveAttribute("aria-pressed", "false");

  await screen.getByRole("button", { name: "Copy code" }).click();
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith("console.log('hi')"));
  await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
});

it("runs single-line complete shell commands only when streaming finishes", async () => {
  const onRun = vi.fn();
  const block = (isStreaming: boolean, code = "pnpm test\n") => (
    <MarkdownCodeBlock
      code={code}
      language="bash"
      fenceTitle={null}
      theme="light"
      isStreaming={isStreaming}
      onRunShellCommand={onRun}
    >
      <pre>
        <code>{code}</code>
      </pre>
    </MarkdownCodeBlock>
  );

  await using screen = await render(block(true));
  expect(screen.container.querySelector('button[aria-label="Run in terminal"]')).toBeNull();

  await screen.rerender(block(false));
  await userEvent.click(screen.getByRole("button", { name: "Run in terminal" }));
  expect(onRun).toHaveBeenCalledExactlyOnceWith("pnpm test");

  await screen.rerender(block(false, "line one\nline two\n"));
  expect(screen.container.querySelector('button[aria-label="Run in terminal"]')).toBeNull();
});

it("uses MarkdownHostContext defaultCodeWrap and renderLanguageIcon", async () => {
  await using screen = await render(
    <MarkdownHostContext
      value={{
        defaultCodeWrap: false,
        renderLanguageIcon: ({ pathValue }) => <span data-custom-icon={pathValue}>icon</span>,
      }}
    >
      <MarkdownCodeBlock
        code={"fn main() {}\n"}
        language="rust"
        fenceTitle="main.rs"
        theme="dark"
        isStreaming={false}
      >
        <pre>
          <code>fn main() {"{}"}</code>
        </pre>
      </MarkdownCodeBlock>
    </MarkdownHostContext>,
  );

  expect(screen.container.querySelector('[data-wrap="false"]')).not.toBeNull();
  expect(screen.container.querySelector('[data-custom-icon="main.rs"]')?.textContent).toBe("icon");
});

it("highlights code blocks with identical length and hash independently", async () => {
  await getSyntaxHighlighterPromise("ts");
  const first = 'const commitSha = "f36a6d8fe0aa";';
  const second = 'const commitSha = "cb06f8d135b3";';
  const textOf = (container: HTMLElement) =>
    container.querySelector(".chat-markdown-shiki")?.textContent?.trim();

  {
    await using screen = await render(
      <SuspenseShikiCodeBlock
        className={["language", "ts"].join("-")}
        code={first}
        themeName={resolveDiffThemeName("light")}
        isStreaming={false}
      />,
    );
    await vi.waitFor(() => expect(textOf(screen.container)).toBe(first));
  }

  await using screen = await render(
    <SuspenseShikiCodeBlock
      className={["language", "ts"].join("-")}
      code={second}
      themeName={resolveDiffThemeName("light")}
      isStreaming={false}
    />,
  );
  await vi.waitFor(() => expect(textOf(screen.container)).toBe(second));
});
