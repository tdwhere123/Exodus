import {
  BindingId,
  ConversationId,
  PositiveInt,
  Revision,
  SourceId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  extractHistoryLinks,
  formatHistoryLinkHref,
  formatHistoryMarkdownLink,
  hasHistoryLinks,
  parseHistoryLinkHref,
} from "../../src/orchestration/historyLinks.ts";

describe("historyLinks", () => {
  it("formats and parses canonical Main/Fork and Room exodus://history links", () => {
    const timelineTarget = {
      conversationId: ConversationId.make("conv-main-1"),
      bindingId: BindingId.make("bind-seg-1"),
      turnItemId: TurnItemId.make("item-42"),
      messageId: "msg-42",
      sourceId: SourceId.make("main-message:msg-42"),
      revision: Revision.make(2),
    };
    const timelineHref = formatHistoryLinkHref(timelineTarget);
    expect(timelineHref).toBe(
      "exodus://history?conversationId=conv-main-1&bindingId=bind-seg-1&turnItemId=item-42&messageId=msg-42&sourceId=main-message%3Amsg-42&revision=2",
    );
    expect(parseHistoryLinkHref(timelineHref)).toEqual(timelineTarget);

    const roomTarget = {
      conversationId: ConversationId.make("conv-room-1"),
      roomSeq: PositiveInt.make(7),
      messageId: "rmsg-7",
      sourceId: SourceId.make("room-message:rmsg-7"),
      revision: Revision.make(1),
    };
    const roomHref = formatHistoryLinkHref(roomTarget);
    expect(parseHistoryLinkHref(roomHref)).toEqual(roomTarget);

    expect(formatHistoryMarkdownLink(roomTarget, "Design Room #7")).toBe(
      `[Design Room #7](${roomHref})`,
    );
    expect(formatHistoryMarkdownLink(roomTarget)).toBe(`<${roomHref}>`);
  });

  it("rejects malformed hrefs and extracts links outside code blocks", () => {
    expect(parseHistoryLinkHref("https://example.com/history?conversationId=conv-1")).toBeNull();
    expect(parseHistoryLinkHref("exodus://history?")).toBeNull();
    expect(parseHistoryLinkHref("exodus://history?bindingId=bind-1")).toBeNull();
    expect(parseHistoryLinkHref("exodus://history?conversationId=conv-1&roomSeq=0")).toBeNull();
    expect(parseHistoryLinkHref("exodus://history?conversationId=conv-1&roomSeq=abc")).toBeNull();
    expect(parseHistoryLinkHref("exodus://history?conversationId=conv-1&revision=-1")).toBeNull();

    const linkA = formatHistoryLinkHref({
      conversationId: ConversationId.make("conv-a"),
      bindingId: BindingId.make("bind-a"),
      turnItemId: TurnItemId.make("item-a"),
    });
    const linkB = formatHistoryLinkHref({
      conversationId: ConversationId.make("conv-b"),
      roomSeq: PositiveInt.make(3),
    });
    const ignoredCodeLink = formatHistoryLinkHref({
      conversationId: ConversationId.make("conv-ignored"),
      roomSeq: PositiveInt.make(9),
    });

    const markdown = [
      `See [earlier note](${linkA}) and <${linkB}>.`,
      `Inline code \`${ignoredCodeLink}\` should be skipped.`,
      "```",
      ignoredCodeLink,
      "```",
    ].join("\n");

    expect(hasHistoryLinks(markdown)).toBe(true);
    expect(hasHistoryLinks("Plain text without links")).toBe(false);
    expect(extractHistoryLinks(markdown)).toEqual([
      {
        conversationId: ConversationId.make("conv-a"),
        bindingId: BindingId.make("bind-a"),
        turnItemId: TurnItemId.make("item-a"),
      },
      {
        conversationId: ConversationId.make("conv-b"),
        roomSeq: PositiveInt.make(3),
      },
    ]);
  });
});
