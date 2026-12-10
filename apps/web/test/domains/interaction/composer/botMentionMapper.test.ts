import { BotId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";
import { serializeBotMention } from "~/domains/interaction/controls/botMention";
import {
  applyDisplayEditToSerialized,
  buildDisplayMentions,
  displayOffsetToRawOffset,
  insertBotMentionAtSelection,
  rawOffsetToDisplayOffset,
  resolveAtomicMentionRemoval,
} from "~/domains/interaction/composer/mention/botMentionMapper";

const ALPHA = BotId.make("alpha-bot");
const BETA = BotId.make("beta-bot");

describe("botMentionMapper", () => {
  it("builds display spans and maps offsets cleanly across multiple mentions", () => {
    const a = serializeBotMention({ botId: ALPHA, label: "Researcher" });
    const b = serializeBotMention({ botId: BETA, label: "Reviewer" });
    const serialized = `Ask ${a} and ${b} today`;

    const display = buildDisplayMentions(serialized);
    expect(display.displayText).toBe("Ask @Researcher and @Reviewer today");
    expect(display.spans).toEqual([
      {
        botId: ALPHA,
        label: "Researcher",
        displayLabel: "@Researcher",
        source: a,
        rawStart: 4,
        rawEnd: 4 + a.length,
        displayStart: 4,
        displayEnd: 15,
      },
      {
        botId: BETA,
        label: "Reviewer",
        displayLabel: "@Reviewer",
        source: b,
        rawStart: 4 + a.length + 5,
        rawEnd: 4 + a.length + 5 + b.length,
        displayStart: 20,
        displayEnd: 29,
      },
    ]);

    expect(rawOffsetToDisplayOffset(serialized, 4)).toBe(4);
    expect(rawOffsetToDisplayOffset(serialized, 4 + a.length)).toBe(15);
    expect(displayOffsetToRawOffset(serialized, 15, display)).toBe(4 + a.length);
    expect(displayOffsetToRawOffset(serialized, 8, display)).toBe(4 + a.length);
  });

  it("preserves untouched mention tokens when typing repeated characters before, between, or after mentions", () => {
    const token = serializeBotMention({ botId: ALPHA, label: "aba" });
    const initial = `aa ${token} aa`;

    // Insert "a" inside leading "aa"
    expect(applyDisplayEditToSerialized(initial, "aaa @aba aa", 1)).toEqual({
      text: `aaa ${token} aa`,
      cursor: 1,
    });

    // Insert text strictly right after mention
    expect(applyDisplayEditToSerialized(initial, "aa @abax aa", 8)).toEqual({
      text: `aa ${token}x aa`,
      cursor: 3 + token.length + 1,
    });

    // Typing strictly inside the mention unwraps only that mention without leaving raw syntax
    const edited = applyDisplayEditToSerialized(initial, "aa @axba aa", 6);
    expect(edited.text).toBe("aa @axba aa");
    expect(edited.cursor).toBe(6);
  });

  it("removes an entire mention atomically on Backspace or Delete and supports direct insertion", () => {
    const token = serializeBotMention({ botId: ALPHA, label: "研究员" });
    const serialized = `请让${token}看看`;

    expect(
      resolveAtomicMentionRemoval({
        serialized,
        key: "Backspace",
        selectionStart: 6,
        selectionEnd: 6,
      }),
    ).toEqual({
      text: "请让看看",
      rawCursor: 2,
      displayCursor: 2,
    });

    expect(
      resolveAtomicMentionRemoval({
        serialized,
        key: "Delete",
        selectionStart: 2,
        selectionEnd: 2,
      }),
    ).toEqual({
      text: "请让看看",
      rawCursor: 2,
      displayCursor: 2,
    });

    expect(
      resolveAtomicMentionRemoval({
        serialized,
        key: "Backspace",
        selectionStart: 2,
        selectionEnd: 2,
      }),
    ).toBeNull();

    const betaToken = serializeBotMention({ botId: BETA, label: "Planner" });
    expect(
      insertBotMentionAtSelection({
        serialized,
        selectionStart: 6,
        selectionEnd: 6,
        mention: { botId: BETA, label: "Planner" },
      }),
    ).toEqual({
      text: `请让${token}${betaToken} 看看`,
      rawCursor: `请让${token}${betaToken} `.length,
      displayCursor: "请让@研究员@Planner ".length,
    });
  });
});
