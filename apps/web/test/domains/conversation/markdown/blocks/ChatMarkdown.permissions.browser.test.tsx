import "../../conversation.test.css";
import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { render } from "../../../../render";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  MarkdownHostContext,
  type MarkdownHostActionResult,
} from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import { SharedTooltipProvider } from "~/domains/conversation/markdown/sharedTooltip";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { MarkdownFileLink } from "~/domains/conversation/markdown/blocks/MarkdownFileLink";

const THREAD_REF = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};

describe("MarkdownFileLink and MarkdownHostContext permissions", () => {
  it("opens the accessible file options menu on mouse right-click and Shift+F10", async () => {
    const onOpenInPanel = vi.fn();

    await using screen = await render(
      <MarkdownHostContext
        value={{
          resolveFileLinkActions: ({ meta }) => ({
            openInEditorMenuLabel: "Open in editor",
            onOpenInPanel,
            resolveDragPath: async () => meta.filePath,
            resolveCopyPaths: async () => ({
              relativePath: meta.workspaceRelativePath,
              fullPath: meta.filePath,
            }),
          }),
        }}
      >
        <ChatMarkdown cwd="/work" threadRef={THREAD_REF} text="[Readme](docs/readme.md)" />
      </MarkdownHostContext>,
    );

    const trigger = screen.container.querySelector("a.chat-markdown-file-link") as HTMLElement;
    await userEvent.click(trigger, { button: "right" });
    await vi.waitFor(() => {
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
    });
    await expect.element(page.getByRole("menuitem", { name: "Open in file panel" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Copy relative path" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Copy full path" })).toBeVisible();

    await userEvent.click(page.getByRole("menuitem", { name: "Open in file panel" }));
    expect(onOpenInPanel).toHaveBeenCalledWith("docs/readme.md", undefined);

    trigger.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await vi.waitFor(() => {
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
    });
  });

  it("blocks denied/revoked actions cleanly and omits revoked entries from the menu", async () => {
    let allowed = true;
    const onOpenEditor = vi.fn<() => Promise<MarkdownHostActionResult>>();

    await using screen = await render(
      <MarkdownHostContext
        value={{
          resolveFileLinkActions: ({ meta }) => ({
            openInEditorMenuLabel: "Open in editor",
            onOpen: allowed ? () => onOpenEditor() : undefined,
            onOpenInPanel: (path) => void path,
            resolveDragPath: async () => meta.filePath,
            resolveCopyPaths: async () => ({
              relativePath: meta.workspaceRelativePath,
              fullPath: meta.filePath,
            }),
          }),
        }}
      >
        <ChatMarkdown cwd="/work" threadRef={THREAD_REF} text="[Readme](docs/readme.md)" />
      </MarkdownHostContext>,
    );

    const anchor = screen.container.querySelector("a.chat-markdown-file-link") as HTMLElement;
    await userEvent.click(anchor, { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Open in editor" })).toBeVisible();
    await userEvent.keyboard("{Escape}");

    allowed = false;
    await screen.rerender(
      <MarkdownHostContext
        value={{
          resolveFileLinkActions: ({ meta }) => ({
            openInEditorMenuLabel: "Open in editor",
            onOpen: allowed ? () => onOpenEditor() : undefined,
            resolveDragPath: async () => meta.filePath,
            resolveCopyPaths: async () => ({
              relativePath: meta.workspaceRelativePath,
              fullPath: meta.filePath,
            }),
          }),
        }}
      >
        <ChatMarkdown cwd="/work" threadRef={THREAD_REF} text="[Readme](docs/readme.md)" />
      </MarkdownHostContext>,
    );

    const fallbackButton = screen.container.querySelector("button.chat-markdown-file-link")!;
    await userEvent.click(fallbackButton);
    await vi.waitFor(() => {
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
    });
    expect(document.body.textContent).not.toContain("Open in editor");
    expect(onOpenEditor).not.toHaveBeenCalled();
  });

  it("opens the file options menu via Enter, Space, and Click on button-mode MarkdownFileLink", async () => {
    await using screen = await render(
      <MarkdownHostContext value={{}}>
        <SharedTooltipProvider delay={300}>
          <MarkdownFileLink
            environmentId={null}
            href="readme.md"
            targetPath="readme.md"
            iconPath="readme.md"
            workspaceRelativePath="readme.md"
            panelPath={null}
            label="Readme"
            copyMarkdown="[Readme](readme.md)"
            theme="dark"
            onOpenInPanel={vi.fn()}
            resolveDragPath={async () => "/work/readme.md"}
            resolveCopyPaths={async () => ({
              relativePath: "readme.md",
              fullPath: "/work/readme.md",
            })}
            openInEditorMenuLabel="Open in editor"
          />
        </SharedTooltipProvider>
      </MarkdownHostContext>,
    );

    const button = screen.container.querySelector("button")!;
    button.focus();
    for (const key of ["{Enter}", " "]) {
      await userEvent.keyboard(key);
      await vi.waitFor(() => {
        expect(document.querySelector('[role="menu"]')).not.toBeNull();
      });
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => {
        expect(document.querySelector('[role="menu"]')).toBeNull();
      });
      button.focus();
    }
    await userEvent.click(button);
    await vi.waitFor(() => {
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
    });
  });
});
