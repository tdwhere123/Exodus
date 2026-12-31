import { describe, expect, it } from "vite-plus/test";

import {
  BUILT_IN_BOT_PORTRAIT_IDS,
  PAINTED_BOT_PORTRAIT_IDS,
  botLookKey,
  botAppearanceKey,
  botLookOptions,
  normalizeBotLook,
  formatBotLook,
  parseBotLook,
} from "../../../src/bot/identity/builtInBotPortraits.ts";

describe("built-in Bot portraits", () => {
  it("round-trips the original IDs and the full palette, including the legacy ren ID", () => {
    for (const id of BUILT_IN_BOT_PORTRAIT_IDS) {
      const base = parseBotLook(` ${id.toUpperCase()}  `)!;
      expect(formatBotLook(base)).toBe(id);
      expect(parseBotLook(`look1:${id}:0000000`)).toEqual(base);
      const look = {
        id,
        hair: 1,
        hairColor: 3,
        skin: 2,
        outfit: 1,
        color: 3,
        accessories: 7,
        habit: 3,
      };
      expect(formatBotLook(look)).toBe(`look1:${id}:1321373`);
      expect(parseBotLook(formatBotLook(look))).toEqual(look);
    }
  });

  it("round-trips the expanded palette as a compact, fixed-width identifier", () => {
    for (const id of BUILT_IN_BOT_PORTRAIT_IDS) {
      const look = {
        id,
        hair: 3,
        hairColor: 10,
        skin: 8,
        outfit: 16,
        color: 12,
        accessories: 7,
        habit: 9,
        frames: 5,
        ear: 5,
        hat: 8,
        beard: 5,
      };
      const token = formatBotLook(look);
      expect(token.length).toBeLessThanOrEqual(32);
      const parsed = parseBotLook(token.toUpperCase())!;
      expect(formatBotLook(parsed)).toBe(token);
      expect(parsed).toMatchObject({
        id,
        hair: 3,
        hairColor: 10,
        skin: 8,
        outfit: 16,
        color: 12,
        accessories: 7,
        habit: 9,
        ear: 5,
      });
      expect(parsed.hat).toBe(id === "hugo" ? undefined : 8);
      expect(parsed.frames).toBe(id === "ren" ? undefined : 5);
      expect(parsed.beard).toBe(
        ["noah", "finn", "ren", "arun", "ellis", "hugo"].includes(id) ? 5 : undefined,
      );
      expect(botLookKey(token)).toBe(formatBotLook({ ...look, habit: 0 }));
      if (id === "noah") {
        expect(token).toBe("look2:noah:3a8gc795585");
        expect(botLookKey(token)).toBe("look2:noah:3a8gc705585");
      }
    }
  });

  it("collapses equivalent looks across versions and ignores inactive frames", () => {
    expect(botLookKey("look2:mira:00000080000")).toBe("mira");
    expect(botLookKey("look2:mira:01213570000")).toBe("look1:mira:0121350");
    expect(formatBotLook(parseBotLook("look2:mira:01213520000")!)).toBe("look1:mira:0121352");
    const base = parseBotLook("mira")!;
    expect(formatBotLook({ ...base, frames: 3, ear: 0, hat: 0, beard: 0 })).toBe("mira");
    expect(parseBotLook("look2:mira:00000003000")).toEqual(base);
    const glasses = { ...parseBotLook("noah")!, accessories: 1 };
    const keys = ["frames", "ear", "hat", "beard"].map((field) =>
      botLookKey(formatBotLook({ ...glasses, [field]: 1 })),
    );
    expect(new Set([...keys, formatBotLook(glasses)]).size).toBe(5);
  });

  it("keeps the original wire constraints for saved looks", () => {
    for (const id of BUILT_IN_BOT_PORTRAIT_IDS) {
      const beard = !["xi", "mira", "ada", "nila", "clara", "lan"].includes(id);
      expect(Boolean(parseBotLook(`look2:${id}:00000000004`))).toBe(beard);
      const hats =
        id === "hugo"
          ? [0, 1, 2]
          : ["xi", "noah", "mira", "finn", "ren", "ellis"].includes(id)
            ? [0, 1, 2, 3, 4, 5, 6, 7, 8]
            : [0, 5, 6, 7, 8];
      for (let hat = 1; hat <= 8; hat++) {
        expect(Boolean(parseBotLook(`look2:${id}:000000000${hat}0`))).toBe(hats.includes(hat));
      }
    }
    const mira = parseBotLook("mira")!;
    expect(parseBotLook("look2:mira:00000000210")).toBeNull();
    expect(normalizeBotLook({ ...mira, ear: 2, hat: 1 })).toMatchObject({
      id: "mira",
      outfit: 19,
      ear: 2,
    });
    expect(parseBotLook("look2:mira:00000030200")).toEqual({ ...mira, ear: 2, habit: 3 });
    expect(parseBotLook("look2:ren:00000103000")).toBeNull();
    expect(formatBotLook({ ...parseBotLook("ren")!, accessories: 1, frames: 3 })).toBe(
      "look1:ren:0000010",
    );
  });

  it("keeps the key of a saved look until its replacement is actually applied", () => {
    const legacy = "look2:mira:100g0730220";
    const old = parseBotLook(legacy)!;
    expect(formatBotLook(old)).toBe(legacy);
    expect(botLookKey(legacy)).toBe("look2:mira:100g0700220");
    const edited = normalizeBotLook(old);
    expect(edited).toMatchObject({ id: "mira", hair: 1, outfit: 19, accessories: 1, hat: 1 });
    expect(normalizeBotLook(edited)).toEqual(edited);
    expect(botAppearanceKey(legacy)).toBe(formatBotLook(edited));
    expect(botAppearanceKey(formatBotLook(edited))).toBe(botAppearanceKey(legacy));
    expect(botAppearanceKey("mira")).toBe("mira");
    expect(formatBotLook(old)).toBe(legacy);
  });

  it("offers every authored hairstyle and outfit and keeps default keys stable", () => {
    let count = 0;
    for (const id of PAINTED_BOT_PORTRAIT_IDS) {
      const look = normalizeBotLook(parseBotLook(id)!);
      const options = botLookOptions(look);
      expect(botLookKey(formatBotLook(look))).toBe(id);
      expect(options.outfits).toEqual([19, 20, 21, 22, 23]);
      const keys = new Set<string | null>();
      for (const hair of options.hair)
        for (const outfit of options.outfits) {
          const pick = { ...look, hair, outfit };
          const token = formatBotLook(pick);
          expect(normalizeBotLook(parseBotLook(token)!)).toEqual(pick);
          keys.add(botLookKey(token));
          count++;
        }
      expect(keys.size).toBe(options.hair.length * 5);
    }
    expect(count).toBe(155);
  });
  it("keeps the outfit and action ranges disjoint across versions", () => {
    const v2 = "look2:mira:000g0090000";
    expect(formatBotLook(parseBotLook(v2)!)).toBe(v2);
    for (const t of [
      "look2:mira:000h0000000",
      "look2:mira:000i0000000",
      "look3:mira:000g0000000",
      "look3:mira:000j0000000",
      "look3:mira:000h0010000",
      "look3:mira:000i0090000",
      "look3:mira:000h000000",
      "look4:mira:000h0000000",
      "look4:lan:000j0000000",
      "look4:xi:300j0000000",
    ])
      expect(parseBotLook(t)).toBeNull();
    const dressed = { ...parseBotLook("xi")!, outfit: 17 };
    expect(() => formatBotLook({ ...dressed, habit: 7 })).toThrow(RangeError);
    const styled = { ...dressed, hair: 2, accessories: 3, frames: 5, ear: 2, hat: 6, color: 12 };
    expect(parseBotLook(formatBotLook(styled))).toEqual(styled);
    expect(botLookKey(formatBotLook(styled))).not.toBe(botLookKey(formatBotLook(dressed)));
  });

  it("preserves saved legacy accessories but curates only fitted static accessories", () => {
    const old = "look2:noah:00000000530";
    expect(formatBotLook(parseBotLook(old)!)).toBe(old);
    const noah = normalizeBotLook(parseBotLook("noah")!);
    expect(normalizeBotLook(parseBotLook(old)!)).toEqual({ ...noah, ear: 5 });
    expect(botLookOptions(noah).eyewear).toEqual([0, 1, 2, 3, 4, 5]);
    expect(botLookOptions(noah).earrings).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const mira = normalizeBotLook(parseBotLook("mira")!);
    expect(botLookOptions({ ...mira, hair: 2 }).hats).toContain(7);
    expect(botLookOptions(mira).hats).not.toContain(7);
    const bald = normalizeBotLook({
      ...normalizeBotLook(parseBotLook("ellis")!),
      hair: 2,
      hat: 1,
      hairColor: 3,
    });
    expect(bald.hat).toBeUndefined();
    expect(bald.hairColor).toBe(0);
    const fit = {
      ...mira,
      hair: 2,
      outfit: 23,
      hairColor: 1,
      skin: 2,
      color: 12,
      accessories: 1,
      frames: 4,
      ear: 6,
      hat: 7,
    };
    expect(parseBotLook(formatBotLook(fit))).toEqual(fit);
    expect(botLookKey(formatBotLook(fit))).not.toBe(botLookKey("mira"));
  });
  it("rejects missing or surplus digits, invalid IDs and out-of-range look2 values", () => {
    for (const token of [
      "look2:mira:0000000000",
      "look2:mira:000000000000",
      "look3:mira:00000000000",
      "look2:other:00000000000",
      "look2:mira:0000-000000",
    ])
      expect(parseBotLook(token)).toBeNull();
    const invalid = {
      hair: 4,
      hairColor: 11,
      skin: 9,
      outfit: 24,
      color: 13,
      accessories: 8,
      habit: 10,
      frames: 6,
      ear: 7,
      hat: 9,
      beard: 6,
    };
    for (const [index, [key, value]] of Object.entries(invalid).entries()) {
      const token = Array<string>(11).fill("0");
      token[index] = value.toString(36);
      expect(parseBotLook(`look2:mira:${token.join("")}`)).toBeNull();
      expect(() => formatBotLook({ ...parseBotLook("mira")!, [key]: value })).toThrow(RangeError);
    }
  });

  it("reserves visible combinations, excluding only the assigned activity", () => {
    expect(botLookKey("look1:mira:0000002")).toBe(botLookKey("mira"));
    expect(botLookKey("LOOK1:MIRA:0121351")).toBe("look1:mira:0121350");
    const base = parseBotLook("mira")!;
    const keys = ["hair", "hairColor", "skin", "outfit", "color", "accessories"].map((field) =>
      botLookKey(formatBotLook({ ...base, [field]: 1 })),
    );
    expect(new Set([...keys, botLookKey("mira"), botLookKey("ren")]).size).toBe(8);
  });

  it("does not reinterpret other avatars, malformed fields, or unsupported versions", () => {
    for (const value of [
      undefined,
      null,
      "",
      "file:///mira.webp",
      "data:image/png;base64,AAAA",
      "look2:mira:0000000",
      "look1:missing:0000000",
      "look1:../mira:0000000",
      "look1:mira:000000",
      "look1:mira:00000000",
      "look1:mira:2000000",
      "look1:mira:0400000",
      "look1:mira:0030000",
      "look1:mira:0002000",
      "look1:mira:0000400",
      "look1:mira:0000080",
      "look1:mira:0000004",
    ]) {
      expect(parseBotLook(value)).toBeNull();
      expect(botLookKey(value)).toBeNull();
    }
    for (const hair of [-1, 0.5, 4, 10, NaN]) {
      expect(() => formatBotLook({ ...parseBotLook("mira")!, hair })).toThrow(RangeError);
    }
  });
});
