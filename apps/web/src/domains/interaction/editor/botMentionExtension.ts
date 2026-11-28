import { Node } from "@tiptap/core";

import { BOT_MENTION_NODE_NAME, serializeBotMention, type BotMention } from "./doc/botMention";

export const BotMentionNode = Node.create({
  name: BOT_MENTION_NODE_NAME,
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      botId: {
        isRequired: true,
        parseHTML: (element) => element.getAttribute("data-bot-id"),
        renderHTML: (attrs) => ({ "data-bot-id": attrs.botId }),
      },
      label: {
        isRequired: true,
        parseHTML: (element) => element.getAttribute("data-bot-label"),
        renderHTML: (attrs) => ({ "data-bot-label": attrs.label }),
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: "span[data-bot-id][data-bot-label]",
        getAttrs: (element) => {
          const id = element.getAttribute("data-bot-id");
          const label = element.getAttribute("data-bot-label");
          return id?.trim() && label?.trim() ? null : false;
        },
      },
    ];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      {
        ...HTMLAttributes,
        contenteditable: "false",
        class:
          "inline-block select-none rounded-(--ex-radius-control) bg-(--ex-surface-subtle) px-1.5 text-(color:--ex-accent)",
      },
      `@${node.attrs.label}`,
    ];
  },
  renderText({ node }) {
    return serializeBotMention(node.attrs as BotMention);
  },
});
