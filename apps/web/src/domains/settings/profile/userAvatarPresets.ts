// oxlint-disable exodus/no-hardcoded-color-literals -- Built-in soft gradient avatar SVG palette assets.
import {
  USER_AVATAR_PRESET_IDS,
  formatUserAvatarPreset,
  parseUserAvatarPresetId,
  type UserAvatarPresetId,
} from "@exodus/contracts/host";

export interface UserAvatarPreset {
  readonly id: UserAvatarPresetId;
  readonly value: `preset:${UserAvatarPresetId}`;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly svg: string;
}

const RAW_PRESET_SVGS: Record<UserAvatarPresetId, string> = {
  "celadon-mist":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><title>青瓷薄雾</title><defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a4cfc5"/><stop offset=".5" stop-color="#7fb5a3"/><stop offset="1" stop-color="#3f8b80"/></linearGradient><radialGradient id="g0"><stop offset="0" stop-color="#d5ead9" stop-opacity=".96"/><stop offset=".28" stop-color="#d5ead9" stop-opacity=".78"/><stop offset=".55" stop-color="#d5ead9" stop-opacity=".43"/><stop offset=".78" stop-color="#d5ead9" stop-opacity=".13"/><stop offset="1" stop-color="#d5ead9" stop-opacity="0"/></radialGradient><radialGradient id="g1"><stop offset="0" stop-color="#3f8b80" stop-opacity=".96"/><stop offset=".28" stop-color="#3f8b80" stop-opacity=".78"/><stop offset=".55" stop-color="#3f8b80" stop-opacity=".43"/><stop offset=".78" stop-color="#3f8b80" stop-opacity=".13"/><stop offset="1" stop-color="#3f8b80" stop-opacity="0"/></radialGradient><radialGradient id="g2"><stop offset="0" stop-color="#eef1d7" stop-opacity=".96"/><stop offset=".28" stop-color="#eef1d7" stop-opacity=".78"/><stop offset=".55" stop-color="#eef1d7" stop-opacity=".43"/><stop offset=".78" stop-color="#eef1d7" stop-opacity=".13"/><stop offset="1" stop-color="#eef1d7" stop-opacity="0"/></radialGradient><radialGradient id="g3"><stop offset="0" stop-color="#a4cfc5" stop-opacity=".96"/><stop offset=".28" stop-color="#a4cfc5" stop-opacity=".78"/><stop offset=".55" stop-color="#a4cfc5" stop-opacity=".43"/><stop offset=".78" stop-color="#a4cfc5" stop-opacity=".13"/><stop offset="1" stop-color="#a4cfc5" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" fill="url(#base)"/><ellipse cx="43.2" cy="43.2" rx="187.2" ry="167.7" fill="url(#g0)"/><ellipse cx="201.6" cy="206.4" rx="172.8" ry="154.8" fill="url(#g1)"/><ellipse cx="187.2" cy="43.2" rx="156.0" ry="139.8" fill="url(#g2)"/><ellipse cx="48.0" cy="211.2" rx="158.4" ry="141.9" fill="url(#g3)"/></svg>',
  "warm-apricot":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><title>暖杏</title><defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f3a978"/><stop offset=".5" stop-color="#f5b58e"/><stop offset="1" stop-color="#e98e78"/></linearGradient><radialGradient id="g0"><stop offset="0" stop-color="#ffe5bd" stop-opacity=".96"/><stop offset=".28" stop-color="#ffe5bd" stop-opacity=".78"/><stop offset=".55" stop-color="#ffe5bd" stop-opacity=".43"/><stop offset=".78" stop-color="#ffe5bd" stop-opacity=".13"/><stop offset="1" stop-color="#ffe5bd" stop-opacity="0"/></radialGradient><radialGradient id="g1"><stop offset="0" stop-color="#e98e78" stop-opacity=".96"/><stop offset=".28" stop-color="#e98e78" stop-opacity=".78"/><stop offset=".55" stop-color="#e98e78" stop-opacity=".43"/><stop offset=".78" stop-color="#e98e78" stop-opacity=".13"/><stop offset="1" stop-color="#e98e78" stop-opacity="0"/></radialGradient><radialGradient id="g2"><stop offset="0" stop-color="#fbd0ad" stop-opacity=".96"/><stop offset=".28" stop-color="#fbd0ad" stop-opacity=".78"/><stop offset=".55" stop-color="#fbd0ad" stop-opacity=".43"/><stop offset=".78" stop-color="#fbd0ad" stop-opacity=".13"/><stop offset="1" stop-color="#fbd0ad" stop-opacity="0"/></radialGradient><radialGradient id="g3"><stop offset="0" stop-color="#f3a978" stop-opacity=".96"/><stop offset=".28" stop-color="#f3a978" stop-opacity=".78"/><stop offset=".55" stop-color="#f3a978" stop-opacity=".43"/><stop offset=".78" stop-color="#f3a978" stop-opacity=".13"/><stop offset="1" stop-color="#f3a978" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" fill="url(#base)"/><ellipse cx="43.2" cy="43.2" rx="187.2" ry="167.7" fill="url(#g0)"/><ellipse cx="201.6" cy="206.4" rx="172.8" ry="154.8" fill="url(#g1)"/><ellipse cx="187.2" cy="43.2" rx="156.0" ry="139.8" fill="url(#g2)"/><ellipse cx="48.0" cy="211.2" rx="158.4" ry="141.9" fill="url(#g3)"/></svg>',
  "sage-dusk":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><title>鼠尾草暮色</title><defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#bcc6aa"/><stop offset=".5" stop-color="#a7b39a"/><stop offset="1" stop-color="#738e79"/></linearGradient><radialGradient id="g0"><stop offset="0" stop-color="#e2dfc4" stop-opacity=".96"/><stop offset=".28" stop-color="#e2dfc4" stop-opacity=".78"/><stop offset=".55" stop-color="#e2dfc4" stop-opacity=".43"/><stop offset=".78" stop-color="#e2dfc4" stop-opacity=".13"/><stop offset="1" stop-color="#e2dfc4" stop-opacity="0"/></radialGradient><radialGradient id="g1"><stop offset="0" stop-color="#738e79" stop-opacity=".96"/><stop offset=".28" stop-color="#738e79" stop-opacity=".78"/><stop offset=".55" stop-color="#738e79" stop-opacity=".43"/><stop offset=".78" stop-color="#738e79" stop-opacity=".13"/><stop offset="1" stop-color="#738e79" stop-opacity="0"/></radialGradient><radialGradient id="g2"><stop offset="0" stop-color="#d6bcb2" stop-opacity=".96"/><stop offset=".28" stop-color="#d6bcb2" stop-opacity=".78"/><stop offset=".55" stop-color="#d6bcb2" stop-opacity=".43"/><stop offset=".78" stop-color="#d6bcb2" stop-opacity=".13"/><stop offset="1" stop-color="#d6bcb2" stop-opacity="0"/></radialGradient><radialGradient id="g3"><stop offset="0" stop-color="#bcc6aa" stop-opacity=".96"/><stop offset=".28" stop-color="#bcc6aa" stop-opacity=".78"/><stop offset=".55" stop-color="#bcc6aa" stop-opacity=".43"/><stop offset=".78" stop-color="#bcc6aa" stop-opacity=".13"/><stop offset="1" stop-color="#bcc6aa" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" fill="url(#base)"/><ellipse cx="43.2" cy="43.2" rx="187.2" ry="167.7" fill="url(#g0)"/><ellipse cx="201.6" cy="206.4" rx="172.8" ry="154.8" fill="url(#g1)"/><ellipse cx="187.2" cy="43.2" rx="156.0" ry="139.8" fill="url(#g2)"/><ellipse cx="48.0" cy="211.2" rx="158.4" ry="141.9" fill="url(#g3)"/></svg>',
  "ocean-glass":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><title>海玻璃</title><defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#68a9bb"/><stop offset=".5" stop-color="#78b6c5"/><stop offset="1" stop-color="#4d87b4"/></linearGradient><radialGradient id="g0"><stop offset="0" stop-color="#c9ece4" stop-opacity=".96"/><stop offset=".28" stop-color="#c9ece4" stop-opacity=".78"/><stop offset=".55" stop-color="#c9ece4" stop-opacity=".43"/><stop offset=".78" stop-color="#c9ece4" stop-opacity=".13"/><stop offset="1" stop-color="#c9ece4" stop-opacity="0"/></radialGradient><radialGradient id="g1"><stop offset="0" stop-color="#4d87b4" stop-opacity=".96"/><stop offset=".28" stop-color="#4d87b4" stop-opacity=".78"/><stop offset=".55" stop-color="#4d87b4" stop-opacity=".43"/><stop offset=".78" stop-color="#4d87b4" stop-opacity=".13"/><stop offset="1" stop-color="#4d87b4" stop-opacity="0"/></radialGradient><radialGradient id="g2"><stop offset="0" stop-color="#dceff1" stop-opacity=".96"/><stop offset=".28" stop-color="#dceff1" stop-opacity=".78"/><stop offset=".55" stop-color="#dceff1" stop-opacity=".43"/><stop offset=".78" stop-color="#dceff1" stop-opacity=".13"/><stop offset="1" stop-color="#dceff1" stop-opacity="0"/></radialGradient><radialGradient id="g3"><stop offset="0" stop-color="#68a9bb" stop-opacity=".96"/><stop offset=".28" stop-color="#68a9bb" stop-opacity=".78"/><stop offset=".55" stop-color="#68a9bb" stop-opacity=".43"/><stop offset=".78" stop-color="#68a9bb" stop-opacity=".13"/><stop offset="1" stop-color="#68a9bb" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" fill="url(#base)"/><ellipse cx="43.2" cy="43.2" rx="187.2" ry="167.7" fill="url(#g0)"/><ellipse cx="201.6" cy="206.4" rx="172.8" ry="154.8" fill="url(#g1)"/><ellipse cx="187.2" cy="43.2" rx="156.0" ry="139.8" fill="url(#g2)"/><ellipse cx="48.0" cy="211.2" rx="158.4" ry="141.9" fill="url(#g3)"/></svg>',
  "soft-lavender":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><title>柔紫</title><defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c5b9e5"/><stop offset=".5" stop-color="#b8a9db"/><stop offset="1" stop-color="#9089c7"/></linearGradient><radialGradient id="g0"><stop offset="0" stop-color="#eee5f5" stop-opacity=".96"/><stop offset=".28" stop-color="#eee5f5" stop-opacity=".78"/><stop offset=".55" stop-color="#eee5f5" stop-opacity=".43"/><stop offset=".78" stop-color="#eee5f5" stop-opacity=".13"/><stop offset="1" stop-color="#eee5f5" stop-opacity="0"/></radialGradient><radialGradient id="g1"><stop offset="0" stop-color="#9089c7" stop-opacity=".96"/><stop offset=".28" stop-color="#9089c7" stop-opacity=".78"/><stop offset=".55" stop-color="#9089c7" stop-opacity=".43"/><stop offset=".78" stop-color="#9089c7" stop-opacity=".13"/><stop offset="1" stop-color="#9089c7" stop-opacity="0"/></radialGradient><radialGradient id="g2"><stop offset="0" stop-color="#e8c8dc" stop-opacity=".96"/><stop offset=".28" stop-color="#e8c8dc" stop-opacity=".78"/><stop offset=".55" stop-color="#e8c8dc" stop-opacity=".43"/><stop offset=".78" stop-color="#e8c8dc" stop-opacity=".13"/><stop offset="1" stop-color="#e8c8dc" stop-opacity="0"/></radialGradient><radialGradient id="g3"><stop offset="0" stop-color="#c5b9e5" stop-opacity=".96"/><stop offset=".28" stop-color="#c5b9e5" stop-opacity=".78"/><stop offset=".55" stop-color="#c5b9e5" stop-opacity=".43"/><stop offset=".78" stop-color="#c5b9e5" stop-opacity=".13"/><stop offset="1" stop-color="#c5b9e5" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" fill="url(#base)"/><ellipse cx="43.2" cy="43.2" rx="187.2" ry="167.7" fill="url(#g0)"/><ellipse cx="201.6" cy="206.4" rx="172.8" ry="154.8" fill="url(#g1)"/><ellipse cx="187.2" cy="43.2" rx="156.0" ry="139.8" fill="url(#g2)"/><ellipse cx="48.0" cy="211.2" rx="158.4" ry="141.9" fill="url(#g3)"/></svg>',
  "morning-sand":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><title>晨沙</title><defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d9c19b"/><stop offset=".5" stop-color="#e4cfab"/><stop offset="1" stop-color="#cba987"/></linearGradient><radialGradient id="g0"><stop offset="0" stop-color="#fff3d8" stop-opacity=".96"/><stop offset=".28" stop-color="#fff3d8" stop-opacity=".78"/><stop offset=".55" stop-color="#fff3d8" stop-opacity=".43"/><stop offset=".78" stop-color="#fff3d8" stop-opacity=".13"/><stop offset="1" stop-color="#fff3d8" stop-opacity="0"/></radialGradient><radialGradient id="g1"><stop offset="0" stop-color="#cba987" stop-opacity=".96"/><stop offset=".28" stop-color="#cba987" stop-opacity=".78"/><stop offset=".55" stop-color="#cba987" stop-opacity=".43"/><stop offset=".78" stop-color="#cba987" stop-opacity=".13"/><stop offset="1" stop-color="#cba987" stop-opacity="0"/></radialGradient><radialGradient id="g2"><stop offset="0" stop-color="#f1dfbd" stop-opacity=".96"/><stop offset=".28" stop-color="#f1dfbd" stop-opacity=".78"/><stop offset=".55" stop-color="#f1dfbd" stop-opacity=".43"/><stop offset=".78" stop-color="#f1dfbd" stop-opacity=".13"/><stop offset="1" stop-color="#f1dfbd" stop-opacity="0"/></radialGradient><radialGradient id="g3"><stop offset="0" stop-color="#d9c19b" stop-opacity=".96"/><stop offset=".28" stop-color="#d9c19b" stop-opacity=".78"/><stop offset=".55" stop-color="#d9c19b" stop-opacity=".43"/><stop offset=".78" stop-color="#d9c19b" stop-opacity=".13"/><stop offset="1" stop-color="#d9c19b" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" fill="url(#base)"/><ellipse cx="43.2" cy="43.2" rx="187.2" ry="167.7" fill="url(#g0)"/><ellipse cx="201.6" cy="206.4" rx="172.8" ry="154.8" fill="url(#g1)"/><ellipse cx="187.2" cy="43.2" rx="156.0" ry="139.8" fill="url(#g2)"/><ellipse cx="48.0" cy="211.2" rx="158.4" ry="141.9" fill="url(#g3)"/></svg>',
  "slate-sky":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><title>雾蓝</title><defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a9bdcc"/><stop offset=".5" stop-color="#91a6bd"/><stop offset="1" stop-color="#627993"/></linearGradient><radialGradient id="g0"><stop offset="0" stop-color="#d7e0e8" stop-opacity=".96"/><stop offset=".28" stop-color="#d7e0e8" stop-opacity=".78"/><stop offset=".55" stop-color="#d7e0e8" stop-opacity=".43"/><stop offset=".78" stop-color="#d7e0e8" stop-opacity=".13"/><stop offset="1" stop-color="#d7e0e8" stop-opacity="0"/></radialGradient><radialGradient id="g1"><stop offset="0" stop-color="#627993" stop-opacity=".96"/><stop offset=".28" stop-color="#627993" stop-opacity=".78"/><stop offset=".55" stop-color="#627993" stop-opacity=".43"/><stop offset=".78" stop-color="#627993" stop-opacity=".13"/><stop offset="1" stop-color="#627993" stop-opacity="0"/></radialGradient><radialGradient id="g2"><stop offset="0" stop-color="#b4bccb" stop-opacity=".96"/><stop offset=".28" stop-color="#b4bccb" stop-opacity=".78"/><stop offset=".55" stop-color="#b4bccb" stop-opacity=".43"/><stop offset=".78" stop-color="#b4bccb" stop-opacity=".13"/><stop offset="1" stop-color="#b4bccb" stop-opacity="0"/></radialGradient><radialGradient id="g3"><stop offset="0" stop-color="#a9bdcc" stop-opacity=".96"/><stop offset=".28" stop-color="#a9bdcc" stop-opacity=".78"/><stop offset=".55" stop-color="#a9bdcc" stop-opacity=".43"/><stop offset=".78" stop-color="#a9bdcc" stop-opacity=".13"/><stop offset="1" stop-color="#a9bdcc" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" fill="url(#base)"/><ellipse cx="43.2" cy="43.2" rx="187.2" ry="167.7" fill="url(#g0)"/><ellipse cx="201.6" cy="206.4" rx="172.8" ry="154.8" fill="url(#g1)"/><ellipse cx="187.2" cy="43.2" rx="156.0" ry="139.8" fill="url(#g2)"/><ellipse cx="48.0" cy="211.2" rx="158.4" ry="141.9" fill="url(#g3)"/></svg>',
  "rose-quartz":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><title>玫瑰石英</title><defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e5b6c4"/><stop offset=".5" stop-color="#dfacb5"/><stop offset="1" stop-color="#c9879c"/></linearGradient><radialGradient id="g0"><stop offset="0" stop-color="#f8ded9" stop-opacity=".96"/><stop offset=".28" stop-color="#f8ded9" stop-opacity=".78"/><stop offset=".55" stop-color="#f8ded9" stop-opacity=".43"/><stop offset=".78" stop-color="#f8ded9" stop-opacity=".13"/><stop offset="1" stop-color="#f8ded9" stop-opacity="0"/></radialGradient><radialGradient id="g1"><stop offset="0" stop-color="#c9879c" stop-opacity=".96"/><stop offset=".28" stop-color="#c9879c" stop-opacity=".78"/><stop offset=".55" stop-color="#c9879c" stop-opacity=".43"/><stop offset=".78" stop-color="#c9879c" stop-opacity=".13"/><stop offset="1" stop-color="#c9879c" stop-opacity="0"/></radialGradient><radialGradient id="g2"><stop offset="0" stop-color="#f2c9c4" stop-opacity=".96"/><stop offset=".28" stop-color="#f2c9c4" stop-opacity=".78"/><stop offset=".55" stop-color="#f2c9c4" stop-opacity=".43"/><stop offset=".78" stop-color="#f2c9c4" stop-opacity=".13"/><stop offset="1" stop-color="#f2c9c4" stop-opacity="0"/></radialGradient><radialGradient id="g3"><stop offset="0" stop-color="#e5b6c4" stop-opacity=".96"/><stop offset=".28" stop-color="#e5b6c4" stop-opacity=".78"/><stop offset=".55" stop-color="#e5b6c4" stop-opacity=".43"/><stop offset=".78" stop-color="#e5b6c4" stop-opacity=".13"/><stop offset="1" stop-color="#e5b6c4" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" fill="url(#base)"/><ellipse cx="43.2" cy="43.2" rx="187.2" ry="167.7" fill="url(#g0)"/><ellipse cx="201.6" cy="206.4" rx="172.8" ry="154.8" fill="url(#g1)"/><ellipse cx="187.2" cy="43.2" rx="156.0" ry="139.8" fill="url(#g2)"/><ellipse cx="48.0" cy="211.2" rx="158.4" ry="141.9" fill="url(#g3)"/></svg>',
};

const PRESET_LABELS: Record<UserAvatarPresetId, { readonly zh: string; readonly en: string }> = {
  "celadon-mist": {
    zh: "青瓷薄雾",
    en: "Celadon Mist",
  },
  "warm-apricot": {
    zh: "暖杏",
    en: "Warm Apricot",
  },
  "sage-dusk": {
    zh: "鼠尾草暮色",
    en: "Sage Dusk",
  },
  "ocean-glass": {
    zh: "海玻璃",
    en: "Ocean Glass",
  },
  "soft-lavender": {
    zh: "柔紫",
    en: "Soft Lavender",
  },
  "morning-sand": {
    zh: "晨沙",
    en: "Morning Sand",
  },
  "slate-sky": {
    zh: "雾蓝",
    en: "Slate Sky",
  },
  "rose-quartz": {
    zh: "玫瑰石英",
    en: "Rose Quartz",
  },
};

export const USER_AVATAR_PRESETS: ReadonlyArray<UserAvatarPreset> = USER_AVATAR_PRESET_IDS.map(
  (id) => ({
    id,
    value: formatUserAvatarPreset(id),
    labelZh: PRESET_LABELS[id].zh,
    labelEn: PRESET_LABELS[id].en,
    svg: RAW_PRESET_SVGS[id],
  }),
);

function getUserAvatarPreset(value: string | null | undefined): UserAvatarPreset | undefined {
  const id = parseUserAvatarPresetId(value);
  if (!id) return undefined;
  return USER_AVATAR_PRESETS.find((preset) => preset.id === id);
}

export function userAvatarPresetDataUri(value: string | null | undefined): string | null {
  const preset = getUserAvatarPreset(value);
  if (!preset) return null;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(preset.svg)}`;
}

export function resolveRenderableUserAvatarSrc(value: string | null | undefined): string | null {
  if (!value) return null;
  const presetUri = userAvatarPresetDataUri(value);
  if (presetUri) return presetUri;
  if (value.startsWith("data:image/")) return value;
  return null;
}
