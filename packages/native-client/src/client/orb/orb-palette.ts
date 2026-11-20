import { IDENTITY_HUE_KEYS, type AvatarCrop, type AvatarSpec, type IdentityHueKey } from '@exodus/protocol'

export type RgbTuple = readonly [number, number, number]

export type IdentityHueSpec = {
  readonly key: IdentityHueKey | 'custom'
  readonly label: string
  readonly primary: string
  readonly skyTop: string
  readonly skyMid: string
  readonly skyWarm: string
  readonly skyHorizon: string
  readonly mistTint: string
  readonly soft: string
  readonly ink: string
  readonly glazeDeep: string
  readonly glazeMid: string
  readonly glazeLight: string
}

type PresetStop = {
  readonly key: IdentityHueKey
  readonly label: string
  readonly primary: string
  readonly warmHex: string
}

// Powdery Impressionist mineral pigments tuned for diagonal wet-on-wet oil brushwork:
// each hue pairs a calm sky pigment with an analogous warm atmospheric glaze so sky and
// cumulus clouds unify on one canvas instead of splitting into stark horizontal bands.
export const CURATED_ORB_HUES: readonly PresetStop[] = [
  { key: 'blue-violet', label: '蓝紫', primary: '#8F95C8', warmHex: '#DCBAC6' },
  { key: 'sea-blue', label: '海蓝', primary: '#7898BE', warmHex: '#E0C5B8' },
  { key: 'sky-blue', label: '天蓝', primary: '#8EB2CE', warmHex: '#E6CFB9' },
  { key: 'teal', label: '青', primary: '#7CB0AC', warmHex: '#E6C9A6' },
  { key: 'violet', label: '紫罗兰', primary: '#A897C6', warmHex: '#E0B9C0' },
  { key: 'coral', label: '珊瑚', primary: '#C89489', warmHex: '#EBD4BE' },
  { key: 'orange', label: '橙', primary: '#D3A882', warmHex: '#F0DEC4' },
  { key: 'amber', label: '琥珀', primary: '#D2B788', warmHex: '#EFE2C6' },
  { key: 'rose', label: '玫红', primary: '#C4929E', warmHex: '#EAD0C6' },
  { key: 'peach', label: '桃粉', primary: '#B995B4', warmHex: '#E7CCC8' },
]

const CANVAS_RGB: RgbTuple = [250, 252, 251]
const LINEN_CREAM_RGB: RgbTuple = [248, 241, 229]
const SUNLIT_LINEN_RGB: RgbTuple = [244, 232, 217]
const COOL_SLATE_RGB: RgbTuple = [118, 122, 146]
const HEX_PATTERN = /^#[0-9A-Fa-f]{6}$/

export function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function toHexRgb(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`.toUpperCase()
}

function mixRgb(a: RgbTuple, b: RgbTuple, weightA: number): [number, number, number] {
  const weightB = 1 - weightA
  return [
    a[0] * weightA + b[0] * weightB,
    a[1] * weightA + b[1] * weightB,
    a[2] * weightA + b[2] * weightB,
  ]
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function rgbToHsl(rgb: RgbTuple): [number, number, number] {
  const r = rgb[0] / 255
  const g = rgb[1] / 255
  const b = rgb[2] / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return [h * 360, s, l]
}

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360
  if (s <= 0.0001) {
    const v = l * 255
    return [v, v, v]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue2rgb = (tIn: number) => {
    let t = tIn
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return [hue2rgb(h + 1 / 3) * 255, hue2rgb(h) * 255, hue2rgb(h - 1 / 3) * 255]
}

function channelLuminance(c: number): number {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(rgb: RgbTuple): number {
  return 0.2126 * channelLuminance(rgb[0]) + 0.7152 * channelLuminance(rgb[1]) + 0.0722 * channelLuminance(rgb[2])
}

export function contrastRatio(a: RgbTuple, b: RgbTuple): number {
  const l1 = relativeLuminance(a)
  const l2 = relativeLuminance(b)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

/** Walk the hue's own lightness down (chroma capped) until contrast on Mint Mist canvas >= 4.7:1. */
function deriveWcagInk(h: number, s: number): string {
  const inkSaturation = Math.min(0.4, s)
  for (let step = 0; step <= 40; step += 1) {
    const candidate = hslToRgb(h, inkSaturation, 0.5 - step * 0.01)
    if (contrastRatio(candidate, CANVAS_RGB) >= 4.7) {
      return toHexRgb(candidate[0], candidate[1], candidate[2])
    }
  }
  return '#1B2620'
}

/** Nudge zenith hue slightly toward cool violet/rose so deep mineral pigments never turn olive. */
function mineralZenithHueShift(h: number): number {
  if (h >= 24 && h <= 65) return h - 10
  if (h >= 185 && h <= 235) return h + 10
  return h
}

/** Derive a warm blush/apricot Impressionist counterpoint for custom user hex colors. */
function deriveWarmCounterpoint(h: number, s: number): [number, number, number] {
  if (s <= 0.08) return [...SUNLIT_LINEN_RGB]
  const warmHue = h >= 150 && h <= 290 ? (h > 220 ? 344 : 28) : (h + 18) % 360
  return hslToRgb(warmHue, Math.min(0.42, Math.max(0.24, s * 0.75)), 0.79)
}

export function deriveHueSpec(
  primaryHex: string,
  key: IdentityHueKey | 'custom' = 'custom',
  label = '自定义',
  warmOverrideHex?: string,
): IdentityHueSpec {
  const validHex = HEX_PATTERN.test(primaryHex) ? primaryHex.toUpperCase() : (CURATED_ORB_HUES[0]?.primary ?? '#8F95C8')
  const rgb = parseHexRgb(validHex)
  const [h, s, l] = rgbToHsl(rgb)

  // Pull arbitrary/neon picks into the powdery Monet oil-pigment band so every orb stays calm and matte.
  const hasChroma = s > 0.08
  const skyTopRgb = hslToRgb(
    mineralZenithHueShift(h),
    hasChroma ? clamp01(Math.min(0.36, Math.max(0.24, s * 0.85))) : s,
    clamp01(Math.min(0.67, Math.max(0.57, l * 0.94))),
  )
  const skyMidRgb = hslToRgb(
    h,
    hasChroma ? clamp01(Math.min(0.4, Math.max(0.26, s * 0.92))) : s,
    clamp01(Math.min(0.76, Math.max(0.67, l * 1.06))),
  )
  const skyWarmRgb: RgbTuple = warmOverrideHex && HEX_PATTERN.test(warmOverrideHex)
    ? parseHexRgb(warmOverrideHex)
    : deriveWarmCounterpoint(h, s)
  const skyHorizonRgb = mixRgb(mixRgb(skyMidRgb, skyWarmRgb, 0.55), SUNLIT_LINEN_RGB, 0.56)
  // Luminous cool-tinted shadow for cloud bellies and matte underside roll-off (never muddy brown).
  const mistTintRgb = mixRgb(mixRgb(skyTopRgb, COOL_SLATE_RGB, 0.76), LINEN_CREAM_RGB, 0.72)

  const softRgb = mixRgb(skyMidRgb, CANVAS_RGB, 0.16)
  const glazeDeepRgb = mixRgb(skyTopRgb, COOL_SLATE_RGB, 0.72)

  return {
    key,
    label,
    primary: validHex,
    skyTop: toHexRgb(skyTopRgb[0], skyTopRgb[1], skyTopRgb[2]),
    skyMid: toHexRgb(skyMidRgb[0], skyMidRgb[1], skyMidRgb[2]),
    skyWarm: toHexRgb(skyWarmRgb[0], skyWarmRgb[1], skyWarmRgb[2]),
    skyHorizon: toHexRgb(skyHorizonRgb[0], skyHorizonRgb[1], skyHorizonRgb[2]),
    mistTint: toHexRgb(mistTintRgb[0], mistTintRgb[1], mistTintRgb[2]),
    soft: toHexRgb(softRgb[0], softRgb[1], softRgb[2]),
    ink: deriveWcagInk(h, s),
    glazeDeep: toHexRgb(glazeDeepRgb[0], glazeDeepRgb[1], glazeDeepRgb[2]),
    glazeMid: toHexRgb(skyMidRgb[0], skyMidRgb[1], skyMidRgb[2]),
    glazeLight: toHexRgb(skyHorizonRgb[0], skyHorizonRgb[1], skyHorizonRgb[2]),
  }
}

export const PRESET_ORB_SPECS: readonly IdentityHueSpec[] = CURATED_ORB_HUES.map(stop =>
  deriveHueSpec(stop.primary, stop.key, stop.label, stop.warmHex),
)

export type ResolvedAvatar =
  | { readonly kind: 'orb', readonly spec: IdentityHueSpec }
  | { readonly kind: 'photo', readonly resourceRef: string, readonly crop?: AvatarCrop | undefined }

export function resolveAvatarSpec(avatar: AvatarSpec | undefined): ResolvedAvatar {
  const fallbackSpec = PRESET_ORB_SPECS[0]!
  if (!avatar) return { kind: 'orb', spec: fallbackSpec }
  if (avatar.kind === 'hue') {
    const idx = Math.abs(avatar.hueIndex) % PRESET_ORB_SPECS.length
    return { kind: 'orb', spec: PRESET_ORB_SPECS[idx] ?? fallbackSpec }
  }
  if (avatar.kind === 'orb') {
    const keyIndex = IDENTITY_HUE_KEYS.indexOf(avatar.hue as IdentityHueKey)
    if (keyIndex >= 0) {
      return { kind: 'orb', spec: PRESET_ORB_SPECS[keyIndex] ?? fallbackSpec }
    }
    return { kind: 'orb', spec: deriveHueSpec(avatar.hue, 'custom', '自定义') }
  }
  if (avatar.kind === 'photo') {
    return { kind: 'photo', resourceRef: avatar.resourceRef, crop: avatar.crop }
  }
  return { kind: 'photo', resourceRef: avatar.resourceRef }
}
