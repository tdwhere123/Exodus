import { BotId } from "@exodus/contracts/protocol/identity";

export interface BotMention {
  botId: BotId;
  label: string;
}

export const BOT_MENTION_NODE_NAME = "composer-bot-mention";

export function serializeBotMention({ botId, label }: BotMention): string {
  return `@{bot:${encodeURIComponent(botId)}:${encodeURIComponent(label)}}`;
}

export function collectBotMentionTokens(text: string) {
  return Array.from(text.matchAll(/@\{bot:([\w.!~*'()%-]+):([\w.!~*'()%-]+)\}/g)).flatMap(
    (match) => {
      const [source, id, name] = match;
      const start = match.index;
      try {
        const botId = BotId.make(decodeURIComponent(id!));
        const label = decodeURIComponent(name!);
        if (!label.trim()) return [];
        return [
          { type: "bot-mention" as const, botId, label, source, start, end: start + source.length },
        ];
      } catch {
        return [];
      }
    },
  );
}
