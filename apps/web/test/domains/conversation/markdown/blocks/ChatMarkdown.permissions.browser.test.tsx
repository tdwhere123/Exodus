import "../../conversation.test.css";
import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { render } from "../../../../render";
import { userEvent } from "vite-plus/test/browser";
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
  it("distinguishes keyboard vs mouse context menu activation and preserves target coordinates", async () => {
    const showFileContextMenu = vi.fn();

    await using screen = await render(
      <MarkdownHostContext
        value={{
          showFileContextMenu,
          resolveFileLinkActions: ({ meta }) => ({
            openInEditorMenuLabel: "Open in editor",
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

    const trigger = screen.container.querySelector(".chat-markdown-file-link") as HTMLElement;
    trigger.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await vi.waitFor(() => expect(showFileContextMenu).toHaveBeenCalledTimes(1));
    const bounds = trigger.getBoundingClientRect();
    expect(showFileContextMenu.mock.calls[0]![0].position).toEqual({
      x: bounds.left,
      y: bounds.bottom,
    });

    await userEvent.click(trigger, { button: "right" });
    await vi.waitFor(() => expect(showFileContextMenu).toHaveBeenCalledTimes(2));
  });

  it("blocks denied/revoked actions cleanly and exposes exact allowed action flags to the host menu", async () => {
    let allowed = true;
    const onOpenEditor = vi.fn<() => Promise<MarkdownHostActionResult>>();
    const showFileContextMenu = vi.fn();

    await using screen = await render(
      <MarkdownHostContext
        value={{
          showFileContextMenu,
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
    expect(showFileContextMenu.mock.calls[0]![0]).toMatchObject({
      hasOpen: true,
      hasReveal: false,
      targetPath: "/work/docs/readme.md",
    });

    allowed = false;
    await screen.rerender(
      <MarkdownHostContext
        value={{
          showFileContextMenu,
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
    expect(showFileContextMenu.mock.calls[1]![0]).toMatchObject({
      hasOpen: false,
      hasReveal: false,
    });
    expect(onOpenEditor).not.toHaveBeenCalled();
  });

  it("triggers context menu actions via Enter, Space, and Click on button-mode MarkdownFileLink", async () => {
    const showFileContextMenu = vi.fn();
    await using screen = await render(
      <MarkdownHostContext value={{ showFileContextMenu }}>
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
      await vi.waitFor(() => expect(showFileContextMenu).toHaveBeenCalledTimes(1));
      showFileContextMenu.mockClear();
    }
    await userEvent.click(button);
    await vi.waitFor(() => expect(showFileContextMenu).toHaveBeenCalledTimes(1));
  });
});
