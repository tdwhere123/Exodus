import "../../conversation.test.css";
import { BindingId, ConversationId, TurnItemId } from "@exodus/contracts/protocol/identity";
import { formatHistoryLinkHref } from "@exodus/shared/historyLinks";
import { expect, it, vi } from "vite-plus/test";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { markdownUrlTransform } from "~/domains/conversation/markdown/pipeline/markdownHast.logic";
import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";

import { render } from "../../../../render";

it("preserves validated history URLs and opens a Markdown citation through its host", async () => {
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
  await screen.getByRole("button", { name: "the earlier plan" }).click();
  expect(onOpenHistoryLink).toHaveBeenCalledExactlyOnceWith(target);
  await screen.rerender(<ChatMarkdown text={text} cwd={undefined} />);
  await expect.element(screen.getByText("the earlier plan", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "the earlier plan" }))
    .not.toBeInTheDocument();
});
