import {
  USER_AVATAR_PRESET_IDS,
  formatUserAvatarPreset,
  parseUserAvatarPresetId,
  type UserAvatarPresetId,
} from "@exodus/contracts/host";

import { MARBLE_PRESETS, marbleAvatarSvg, type MarblePreset } from "./marblePresets";

export interface UserAvatarPreset {
  readonly id: UserAvatarPresetId;
  readonly value: `preset:${UserAvatarPresetId}`;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly marble: MarblePreset;
}

const PRESET_LABELS: Record<UserAvatarPresetId, { readonly zh: string; readonly en: string }> = {
  "marble-1": { zh: "杏黄珊瑚", en: "Apricot Coral" },
  "marble-2": { zh: "西瓜青釉", en: "Watermelon Celadon" },
  "marble-3": { zh: "薰衣草桃", en: "Lavender Peach" },
  "marble-4": { zh: "晴空海盐", en: "Clear Sky Sea Salt" },
  "marble-5": { zh: "琥珀金橙", en: "Amber Gold" },
  "marble-6": { zh: "珊瑚莓粉", en: "Coral Berry" },
  "marble-7": { zh: "紫藤蓝", en: "Wisteria Blue" },
  "marble-8": { zh: "青柠翡翠", en: "Lime Jade" },
};

export const USER_AVATAR_PRESETS: ReadonlyArray<UserAvatarPreset> = USER_AVATAR_PRESET_IDS.map(
  (id, index) => {
    const marble = MARBLE_PRESETS[index];
    if (!marble || marble.id !== index + 1 || marble.name !== PRESET_LABELS[id].zh) {
      throw new Error(`Marble preset ${id} does not match the sample order.`);
    }
    return {
      id,
      value: formatUserAvatarPreset(id),
      labelZh: PRESET_LABELS[id].zh,
      labelEn: PRESET_LABELS[id].en,
      marble,
    };
  },
);

export function getUserAvatarPreset(
  value: string | null | undefined,
): UserAvatarPreset | undefined {
  const id = parseUserAvatarPresetId(value);
  if (!id) return undefined;
  return USER_AVATAR_PRESETS.find((preset) => preset.id === id);
}

/**
 * Standalone SVG document (data URI) for <img> and canvas consumers. Each image
 * document resolves its own ids, so a fixed per-preset instance id is safe here.
 */
export function userAvatarPresetDataUri(value: string | null | undefined): string | null {
  const preset = getUserAvatarPreset(value);
  if (!preset) return null;
  const svg = marbleAvatarSvg(preset.marble, { size: 240, instanceId: `data-${preset.id}` });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function resolveRenderableUserAvatarSrc(value: string | null | undefined): string | null {
  if (!value) return null;
  const presetUri = userAvatarPresetDataUri(value);
  if (presetUri) return presetUri;
  if (value.startsWith("data:image/")) return value;
  return null;
}
