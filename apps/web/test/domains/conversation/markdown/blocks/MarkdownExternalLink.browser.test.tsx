import "../../conversation.test.css";
import { render } from "../../../../render";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import { SharedTooltipProvider } from "~/domains/conversation/markdown/sharedTooltip";
import {
  MarkdownExternalAnchor,
  MarkdownExternalLinkContent,
} from "~/domains/conversation/markdown/blocks/MarkdownExternalLink";

describe("MarkdownExternalLinkContent", () => {
  it("keeps leading surrogate-pair emojis intact inside a single text node", async () => {
    await using screen = await render(
      <a href="https://example.com">
        <MarkdownExternalLinkContent host="example.com" plainText="😀 Read the docs">
          {"😀 Read the docs"}
        </MarkdownExternalLinkContent>
      </a>,
    );

    const link = screen.container.querySelector("a")!;
    expect(link.textContent).toContain("😀 Read");
    const walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
    const textNodes: string[] = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode.nodeValue ?? "");
    expect(textNodes.filter((node) => /\p{Surrogate}/u.test(node))).toEqual([]);
  });

  it("uses host-provided brand icon renderer when configured", async () => {
    await using screen = await render(
      <MarkdownHostContext
        value={{
          renderExternalHostIcon: (host, className) => (
            <span data-brand={host} className={className} />
          ),
        }}
      >
        <a href="https://github.com/example/repo">
          <MarkdownExternalLinkContent host="github.com" plainText="Example repo">
            Example repo
          </MarkdownExternalLinkContent>
        </a>
      </MarkdownHostContext>,
    );

    expect(screen.container.querySelector('[data-brand="github.com"]')).not.toBeNull();
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("renders a shared hover tooltip and forwards external clicks and context menus", async () => {
    const onLinkClick = vi.fn().mockReturnValue(true);
    const onContextMenu = vi.fn();
    await using screen = await render(
      <MarkdownHostContext
        value={{
          handleExternalLinkClick: onLinkClick,
          showExternalLinkContextMenu: onContextMenu,
        }}
      >
        <SharedTooltipProvider delay={0}>
          <MarkdownExternalAnchor
            href="https://example.com/a"
            environmentId={null}
            textHasIssueHint={false}
            openMarkdownMedia={vi.fn()}
          >
            First link
          </MarkdownExternalAnchor>
          <MarkdownExternalAnchor
            href="https://example.org/b"
            environmentId={null}
            textHasIssueHint={false}
            openMarkdownMedia={vi.fn()}
          >
            Second link
          </MarkdownExternalAnchor>
        </SharedTooltipProvider>
      </MarkdownHostContext>,
    );

    const first = screen.getByRole("link", { name: /First link/ });
    await userEvent.hover(first);
    await expect.element(page.getByText("https://example.com/a")).toBeVisible();
    await userEvent.hover(screen.getByRole("link", { name: /Second link/ }));
    await expect.element(page.getByText("https://example.org/b")).toBeVisible();
    expect(document.querySelectorAll('[data-slot="tooltip-popup"]')).toHaveLength(1);

    await userEvent.click(first, { button: "right" });
    expect(onContextMenu).toHaveBeenCalledOnce();
    expect(onContextMenu.mock.calls[0]![0]).toMatchObject({
      href: "https://example.com/a",
      host: "example.com",
    });
  });
});
