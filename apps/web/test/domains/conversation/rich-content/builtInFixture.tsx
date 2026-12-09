import type { RichViewRecord } from "@exodus/contracts/content";
import { BindingId, BotId, ConversationId } from "@exodus/contracts/protocol/identity";
import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";
import { RichContentHost } from "~/domains/conversation/rich-content/registry/RichContentHostView";

export function registeredCards() {
  return registerDefaultRichContent(createRichContentRegistry());
}

export function builtInView(
  registry: ReturnType<typeof registeredCards>,
  viewId: RichViewRecord["viewId"],
  sourceVersion: RichViewRecord["sourceVersion"],
  components: RichViewRecord["components"],
) {
  const at = "2026-11-30T10:00:00.000Z" as RichViewRecord["createdAt"];
  return (
    <RichContentHost
      registry={registry}
      view={{
        viewId,
        sourceVersion,
        components,
        title: null,
        status: "active",
        deletedAt: null,
        author: {
          kind: "bot",
          botId: BotId.make("rich-render-bot"),
          originBindingId: BindingId.make("rich-render-binding"),
        },
        conversationId: ConversationId.make("rich-render-context"),
        roomId: null,
        workItemId: null,
        projectId: null,
        referencedSources: [],
        createdAt: at,
        updatedAt: at,
      }}
    />
  );
}
