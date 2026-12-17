import "../../conversation.test.css";
import {
  BindingId,
  ConversationId,
  EnvironmentId,
  MessageId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { formatAssistantCitationHref } from "@exodus/shared/assistantCitations";
import { formatHistoryLinkHref } from "@exodus/shared/historyLinks";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import type { ReadHistoryPreview } from "~/domains/conversation/history/historyCitation";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { markdownUrlTransform } from "~/domains/conversation/markdown/pipeline/markdownHast.logic";
import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";

import { render } from "../../../../render";

it("underlines the original phrase and navigates even when preview is unavailable", async () => {
  const target = {
    conversationId: ConversationId.make("historical-conversation"),
    bindingId: BindingId.make("historical-binding"),
    turnItemId: TurnItemId.make("historical-item"),
  };
  const href = formatHistoryLinkHref(target);
  const onOpenHistoryLink = vi.fn();
  const text = `See [the earlier plan](${href}).`;
  expect(markdownUrlTransform(href)).toBe(href);
  expect(markdownUrlTransform("exodus://history?roomSeq=0")).toBe("");
  await using screen = await render(
    <MarkdownHostContext value={{ onOpenHistoryLink }}>
      <ChatMarkdown text={text} cwd={undefined} />
    </MarkdownHostContext>,
  );
  const chip = screen.getByRole("button", { name: "the earlier plan" });
  await chip.click();
  expect(onOpenHistoryLink).toHaveBeenCalledExactlyOnceWith(target);
  expect(getComputedStyle(chip.element()).textDecorationLine).toBe("underline");
  expect(chip.element().querySelector("svg")).toBeNull();

  await screen.rerender(<ChatMarkdown text={text} cwd={undefined} />);
  await expect.element(screen.getByText("the earlier plan", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "the earlier plan" }))
    .not.toBeInTheDocument();
});

it("cancels a hover preview on dismissal and never navigates on a failed lookup", async () => {
  const href = formatHistoryLinkHref({
    conversationId: ConversationId.make("room-history"),
    messageId: "previous",
  });
  const onOpenHistoryLink = vi.fn();
  const pending = Promise.withResolvers<Awaited<ReturnType<ReadHistoryPreview>>>();
  const readHistoryPreview = vi
    .fn<ReadHistoryPreview>()
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error("private failure"));
  await using screen = await render(
    <MarkdownHostContext value={{ onOpenHistoryLink, readHistoryPreview }}>
      <ChatMarkdown text={`As [we discussed](${href}).`} cwd={undefined} />
      <button type="button" style={{ position: "fixed", right: 8, bottom: 8 }}>
        Elsewhere
      </button>
    </MarkdownHostContext>,
  );
  expect(readHistoryPreview).not.toHaveBeenCalled();
  const chip = screen.getByRole("button", { name: "we discussed" });
  expect(getComputedStyle(chip.element()).textDecorationLine).toBe("underline");
  const top = chip.element().getBoundingClientRect().top;
  await userEvent.hover(chip);
  await expect.poll(() => readHistoryPreview.mock.calls.length).toBe(1);
  const preview = document.querySelector('[data-slot="markdown-memory-preview"]')!;
  expect(preview.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    chip.element().getBoundingClientRect().bottom,
  );
  expect(chip.element().getBoundingClientRect().top).toBe(top);
  const signal = readHistoryPreview.mock.calls[0]![1];
  await userEvent.hover(screen.getByRole("button", { name: "Elsewhere" }));
  await expect.poll(() => signal.aborted).toBe(true);
  await userEvent.hover(chip);
  await expect.element(screen.getByText("Referenced message unavailable.")).toBeVisible();
  pending.resolve({
    original: { text: "Stale reply", author: "user", createdAt: "2026-01-01T00:00:00Z" },
  });
  await expect.element(screen.getByText("Stale reply")).not.toBeInTheDocument();
  expect(document.body.textContent).not.toContain("private failure");
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByText("Referenced message unavailable.")).not.toBeInTheDocument();
  expect(onOpenHistoryLink).not.toHaveBeenCalled();
});

it("uses reading paper under the excerpt in light mode and the local surface in dark mode", async () => {
  await using screen = await render(
    <div
      data-exodus-shell=""
      style={{ color: "var(--ex-reading-paper)", backgroundColor: "var(--ex-surface)" }}
    >
      <div data-slot="markdown-memory-preview">Earlier reply</div>
    </div>,
  );
  const preview = screen.getByText("Earlier reply").element();
  const shell = preview.parentElement!;
  const gradient = () => getComputedStyle(preview, "::before").backgroundImage;
  expect(gradient()).toContain(getComputedStyle(shell).color);
  shell.setAttribute("data-exodus-theme", "dark");
  expect(gradient()).toContain(getComputedStyle(shell).backgroundColor);
  expect(gradient()).not.toContain(getComputedStyle(shell).color);
});

it("opens the original directly from the keyboard while its preview is pending", async () => {
  const target = { conversationId: ConversationId.make("room-history"), roomSeq: 1 };
  const onOpenHistoryLink = vi.fn();
  const readHistoryPreview = vi.fn<ReadHistoryPreview>(() => new Promise(() => {}));
  await using screen = await render(
    <MarkdownHostContext value={{ onOpenHistoryLink, readHistoryPreview }}>
      <ChatMarkdown text={`See [our plan](${formatHistoryLinkHref(target)}).`} cwd={undefined} />
    </MarkdownHostContext>,
  );
  await userEvent.tab();
  await expect.element(screen.getByRole("button", { name: "our plan" })).toHaveFocus();
  await expect.poll(() => readHistoryPreview.mock.calls.length).toBe(1);
  expect(onOpenHistoryLink).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(onOpenHistoryLink).toHaveBeenCalledExactlyOnceWith(target);
  await expect.poll(() => readHistoryPreview.mock.calls[0]![1].aborted).toBe(true);
});

it("renders inline assistant citations as a Kokonut monogram chip with a portaled preview card instead of a raw blockquote", async () => {
  const citationHref = formatAssistantCitationHref({
    version: 1,
    environmentId: EnvironmentId.make("env-cite"),
    threadId: ThreadId.make("thread-cite"),
    messageId: MessageId.make("msg-cite"),
    text: "Keep SQLite WAL enabled for non-blocking concurrent reads.",
    start: 0,
    end: 58,
    prefix: "",
    suffix: "",
    comment: "Architecture note",
  });
  await using screen = await render(
    <ChatMarkdown
      text={`Review [Assistant quote](${citationHref}) before cutover.`}
      cwd={undefined}
    />,
  );

  expect(screen.container.querySelector("blockquote")).toBeNull();
  const trigger = screen.getByRole("button", { name: "Architecture note" });
  const chipEl = screen.container.querySelector('[data-slot="markdown-inline-citation-chip"]');
  expect(chipEl).not.toBeNull();
  const chipTypography = getComputedStyle(chipEl!);
  expect(chipTypography.fontSize).toBe(chipTypography.getPropertyValue("--ex-text-micro").trim());
  expect(window.getComputedStyle(chipEl!).borderTopWidth).toBe("0px");

  await trigger.click();

  await expect
    .element(
      screen.getByText("Keep SQLite WAL enabled for non-blocking concurrent reads.", {
        exact: true,
      }),
    )
    .toBeVisible();

  const previewCard = document.querySelector('[data-slot="markdown-citation-preview"]');
  const previewText = document.querySelector('[data-slot="markdown-citation-preview-text"]');
  expect(previewCard).not.toBeNull();
  expect(previewText).not.toBeNull();
  expect(previewCard!.getBoundingClientRect().width).toBeLessThanOrEqual(260.5);
  const previewTypography = getComputedStyle(previewText!);
  expect(previewTypography.fontSize).toBe(
    previewTypography.getPropertyValue("--ex-text-caption").trim(),
  );
});

it("renders Markdown blockquotes as a bar-free warm literary pad while keeping [!NOTE] callouts separate", async () => {
  await using screen = await render(
    <ChatMarkdown
      text={[
        "> Quiet decisions outlast loud scaffolding.",
        ">",
        "> > Nested editorial note with `wal_checkpoint`.",
        "",
        "> [!NOTE]",
        "> Keep alert callouts separate.",
      ].join("\n")}
      cwd={undefined}
    />,
  );

  const outerQuote = screen.container.querySelector('blockquote[data-slot="markdown-blockquote"]');
  expect(outerQuote).not.toBeNull();
  const quoteStyle = window.getComputedStyle(outerQuote!);
  expect(quoteStyle.borderLeftWidth).toBe("0px");
  expect(quoteStyle.borderRadius).toBe("12px");
  expect(window.getComputedStyle(outerQuote!, "::before").content).toContain("\u201C");

  const nestedQuote = outerQuote!.querySelector('blockquote[data-slot="markdown-blockquote"]');
  expect(nestedQuote).not.toBeNull();
  expect(nestedQuote!.querySelector("code")?.textContent).toBe("wal_checkpoint");

  const alertCallout = screen.container.querySelector('[data-markdown-alert="note"]');
  expect(alertCallout).not.toBeNull();
  expect(alertCallout?.tagName).not.toBe("BLOCKQUOTE");
});
