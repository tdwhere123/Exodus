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
import {
  USER_AVATAR_PRESETS,
  resolveRenderableUserAvatarSrc,
  userAvatarPresetDataUri,
} from "~/domains/settings/profile/userAvatarPresets";

describe("User avatar soft gradient presets", () => {
  it("provides all 8 built-in soft gradient presets with SVG data URIs", () => {
    expect(USER_AVATAR_PRESET_IDS).toHaveLength(8);
    expect(USER_AVATAR_PRESETS).toHaveLength(8);
    for (const preset of USER_AVATAR_PRESETS) {
      expect(preset.value).toBe(formatUserAvatarPreset(preset.id));
      expect(parseUserAvatarPresetId(preset.value)).toBe(preset.id);
      expect(isValidUserAvatarValue(preset.value)).toBe(true);
      const uri = userAvatarPresetDataUri(preset.value);
      expect(uri).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
      expect(resolveRenderableUserAvatarSrc(preset.value)).toBe(uri);
    }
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
