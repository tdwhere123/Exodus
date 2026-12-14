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

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { markdownUrlTransform } from "~/domains/conversation/markdown/pipeline/markdownHast.logic";
import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";

import { render } from "../../../../render";

it("preserves validated history URLs and opens a borderless monogram Markdown citation through its host", async () => {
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
  expect(
    screen.container.querySelector('[data-slot="markdown-citation-monogram"]')?.textContent,
  ).toBe("T");
  expect(screen.container.innerHTML).not.toContain("border-(--ex-border)");

  await screen.rerender(<ChatMarkdown text={text} cwd={undefined} />);
  await expect.element(screen.getByText("the earlier plan", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "the earlier plan" }))
    .not.toBeInTheDocument();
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
