import { RichComponentId, RichViewId, type RichExcerptComponent } from "@exodus/contracts/content";
import { Revision, SourceId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { RichExcerptCard } from "~/domains/conversation/rich-content/display/RichExcerptCard";
import { render } from "../../../../render";

const viewId = RichViewId.make("standalone-excerpt-test");
const excerpt: RichExcerptComponent = {
  kind: "excerpt",
  componentId: RichComponentId.make("meeting-notes"),
  sourceRef: { sourceId: SourceId.make("source-meeting-notes"), revision: Revision.make(1) },
  author: { kind: "user" },
  title: "Meeting notes",
  snippet: [
    "The design team checks the draft first.",
    "The rollout starts with a small group on Tuesday.",
    "The second group follows after the first one finishes.",
    "The group writes down the next decision in this note.",
  ].join("\n"),
  range: { startLine: 14, endLine: 17 },
};

describe("standalone long citation disclosure", () => {
  it("expands with Tab and Enter, keeps focus on collapse, and does not jump or fold when clicking the passage", async () => {
    const jump = vi.fn();
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ width: "min(420px, 100%)" }}>
          <button type="button">Before citation</button>
          <RichExcerptCard component={excerpt} onJumpToSource={jump} viewId={viewId} />
        </div>
      </GTProvider>,
    );
    const passage = screen
      .getByRole("region", { name: "Meeting notes", exact: true })
      .getByText(excerpt.snippet.replaceAll("\n", " "), { exact: true });
    const open = screen.getByRole("button", { name: "Show details", exact: true });
    const close = screen.getByRole("button", { name: "Hide details", exact: true });
    const source = screen.getByRole("button", { name: "Jump to source", exact: true });
    const height = () => passage.element().getBoundingClientRect().height;

    await expect.element(passage).toHaveAttribute("data-clamped", "true");
    const collapsedHeight = height();
    await screen.getByRole("button", { name: "Before citation", exact: true }).click();
    await userEvent.tab();
    await expect.element(open).toHaveFocus();
    expect(open.element().getAttribute("aria-controls")).toBe(passage.element().id);
    await userEvent.keyboard("{Enter}");
    await expect.element(close).toHaveFocus();
    await expect.element(close).toHaveAttribute("aria-expanded", "true");
    expect(height()).toBeGreaterThan(collapsedHeight + 5);
    expect(jump).not.toHaveBeenCalled();

    await passage.click();
    await expect.element(close).toHaveAttribute("aria-expanded", "true");
    expect(jump).not.toHaveBeenCalled();

    await close.click();
    await expect.element(open).toHaveFocus();
    await expect.element(passage).toHaveAttribute("data-clamped", "true");
    expect(height()).toBe(collapsedHeight);
    await userEvent.tab();
    await expect.element(source).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(jump).toHaveBeenCalledExactlyOnceWith({
      viewId,
      componentId: excerpt.componentId,
      sourceRef: excerpt.sourceRef,
      range: excerpt.range,
    });
    await expect.element(open).toHaveAttribute("aria-expanded", "false");
  });
});
