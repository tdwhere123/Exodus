import {
  DEFAULT_USER_AVATAR_PRESET,
  DEFAULT_USER_PROFILE,
  USER_AVATAR_PRESET_IDS,
  formatUserAvatarPreset,
  isValidUserAvatarValue,
  parseUserAvatarPresetId,
} from "@exodus/contracts/host";
import { describe, expect, it } from "vite-plus/test";

import { shouldSkipOnboardingProfileStep } from "~/domains/relations/onboarding/onboardingTypes";
import { patchToUpdateInput } from "~/domains/settings/connected/profileAutosave";
import { MARBLE_PRESETS, marbleAvatarSvg } from "~/domains/settings/profile/marbleAvatar";
import {
  USER_AVATAR_PRESETS,
  resolveRenderableUserAvatarSrc,
  userAvatarPresetDataUri,
} from "~/domains/settings/profile/userAvatarPresets";

const idsIn = (svg: string): string[] => [...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
const refsIn = (svg: string): string[] =>
  [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]!);

describe("User avatar Marble presets", () => {
  it("aligns the 8 stored preset ids with the first 8 Marble presets", () => {
    expect(USER_AVATAR_PRESET_IDS).toEqual([
      "marble-1",
      "marble-2",
      "marble-3",
      "marble-4",
      "marble-5",
      "marble-6",
      "marble-7",
      "marble-8",
    ]);
    expect(DEFAULT_USER_AVATAR_PRESET).toBe("preset:marble-1");
    expect(MARBLE_PRESETS).toHaveLength(8);
    expect(USER_AVATAR_PRESETS.map((preset) => preset.labelZh)).toEqual([
      "杏黄珊瑚",
      "西瓜青釉",
      "薰衣草桃",
      "晴空海盐",
      "琥珀金橙",
      "珊瑚莓粉",
      "紫藤蓝",
      "青柠翡翠",
    ]);
    for (const preset of USER_AVATAR_PRESETS) {
      expect(preset.value).toBe(formatUserAvatarPreset(preset.id));
      expect(parseUserAvatarPresetId(preset.value)).toBe(preset.id);
      expect(isValidUserAvatarValue(preset.value)).toBe(true);
      const uri = userAvatarPresetDataUri(preset.value);
      expect(uri).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
      const svg = decodeURIComponent(uri!.split(",")[1]!);
      expect(svg).toContain("<feGaussianBlur");
      expect(svg).toContain(`fill="${preset.marble.colors[0]}"`);
      expect(resolveRenderableUserAvatarSrc(preset.value)).toBe(uri);
    }
  });

  it("rejects retired gradient preset ids", () => {
    for (const old of ["celadon-mist", "warm-apricot", "ocean-glass", "rose-quartz"]) {
      expect(parseUserAvatarPresetId(`preset:${old}`)).toBeNull();
      expect(isValidUserAvatarValue(`preset:${old}`)).toBe(false);
    }
  });

  it("gives every inline instance unique clipPath and filter ids that its own markup references", () => {
    const seen = new Set<string>();
    for (const reactId of [":r0:", ":r1:", ":r2:", ":ra:", "«r3»"]) {
      for (const preset of MARBLE_PRESETS) {
        const svg = marbleAvatarSvg(preset, { instanceId: reactId + "-" + preset.id });
        const ids = idsIn(svg);
        expect(ids.length).toBeGreaterThanOrEqual(2);
        for (const id of ids) {
          expect(seen.has(id)).toBe(false);
          seen.add(id);
        }
        expect(new Set(refsIn(svg))).toEqual(new Set(ids));
      }
    }
    const auto = [marbleAvatarSvg(MARBLE_PRESETS[0]!), marbleAvatarSvg(MARBLE_PRESETS[0]!)];
    expect(idsIn(auto[0]!).some((id) => idsIn(auto[1]!).includes(id))).toBe(false);
  });

  it("supports uploaded image data URLs and rejects arbitrary remote URLs", () => {
    const dataUrl = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
    expect(isValidUserAvatarValue(dataUrl)).toBe(true);
    expect(resolveRenderableUserAvatarSrc(dataUrl)).toBe(dataUrl);
    expect(isValidUserAvatarValue("https://evil.example/avatar.png")).toBe(false);
    expect(resolveRenderableUserAvatarSrc("https://evil.example/avatar.png")).toBeNull();
  });

  it("maps avatarUrl patches to contract avatar field", () => {
    expect(
      patchToUpdateInput({
        displayName: "阿黄",
        avatarUrl: DEFAULT_USER_AVATAR_PRESET,
      }),
    ).toEqual({
      displayName: "阿黄",
      avatar: DEFAULT_USER_AVATAR_PRESET,
    });
  });
});

describe("Onboarding Step 1 auto-skip rules", () => {
  it("shows Step 1 when profile has no displayName and not restored from backup", () => {
    expect(
      shouldSkipOnboardingProfileStep({
        userProfile: DEFAULT_USER_PROFILE,
        restoredFromBackup: false,
      }),
    ).toBe(false);
  });

  it("skips Step 1 automatically when user already has a displayName", () => {
    expect(
      shouldSkipOnboardingProfileStep({
        userProfile: { ...DEFAULT_USER_PROFILE, displayName: "阿黄" },
        restoredFromBackup: false,
      }),
    ).toBe(true);
  });

  it("skips Step 1 automatically when entering from backup restore", () => {
    expect(
      shouldSkipOnboardingProfileStep({
        userProfile: DEFAULT_USER_PROFILE,
        restoredFromBackup: true,
      }),
    ).toBe(true);
  });
});
