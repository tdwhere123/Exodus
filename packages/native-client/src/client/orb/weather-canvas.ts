import type { OrbWeatherMood } from './orb-appearance.ts'
import { parseHexRgb, type IdentityHueSpec, type RgbTuple } from './orb-palette.ts'
import type { OrbSeed } from './orb-seed.ts'

const RICH_DETAIL_MIN_SIZE = 28
const PUFF_SPRITE_PX = 64
const PAINT_TEXTURE_PX = 96
const DIAGONAL_RAD = -0.39 // ~-22.5 deg upward-right Impressionist sweep

const LINEN: RgbTuple = [249, 241, 229]
const WARM_CREAM: RgbTuple = [245, 227, 202]
const HONEY_GOLD: RgbTuple = [249, 224, 176]
const PEARL_CELADON: RgbTuple = [216, 233, 222]

export type PreparedOrbCanvas = {
  readonly ctx: CanvasRenderingContext2D
  readonly backingPx: number
  readonly dpr: number
}

/** Size an orb canvas's backing store to its CSS size times a clamped device pixel ratio. */
export function prepareOrbCanvas(canvas: HTMLCanvasElement, size: number): PreparedOrbCanvas | null {
  if (size <= 0) return null
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const dpr = typeof window !== 'undefined' ? Math.min(Math.max(window.devicePixelRatio || 1, 2), 3) : 2
  const backingPx = Math.max(1, Math.round(size * dpr))
  if (canvas.width !== backingPx || canvas.height !== backingPx) {
    canvas.width = backingPx
    canvas.height = backingPx
  }
  return { ctx, backingPx, dpr }
}

type MoodMotion = {
  readonly drift: number
  readonly lift: number
  readonly warm: number
}

const MOOD_MOTION: Readonly<Record<OrbWeatherMood, MoodMotion>> = {
  clear: { drift: 0.055, lift: 0, warm: 0.35 },
  thinking: { drift: 0.068, lift: 0.025, warm: 0.65 },
  breeze: { drift: 0.11, lift: 0.03, warm: 0.58 },
  sunbreak: { drift: 0.04, lift: 0.03, warm: 1 },
  rain: { drift: 0.05, lift: -0.04, warm: 0 },
  mist: { drift: 0, lift: -0.02, warm: 0.15 },
  still: { drift: 0, lift: 0, warm: 0 },
  tombstone: { drift: 0, lift: 0, warm: 0 },
}

const rgbCache = new Map<string, RgbTuple>()
const tintedSprites = new Map<string, HTMLCanvasElement>()
let puffMask: HTMLCanvasElement | null | undefined
let paintTexture: HTMLCanvasElement | null | undefined

function getRgb(hex: string): RgbTuple {
  let cached = rgbCache.get(hex)
  if (!cached) {
    cached = parseHexRgb(hex)
    rgbCache.set(hex, cached)
  }
  return cached
}

function rgba(rgb: RgbTuple, alpha: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${alpha.toFixed(3)})`
}

function mix(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function latticeHash(x: number, y: number): number {
  const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
  return h - Math.floor(h)
}

function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const top = latticeHash(ix, iy) + (latticeHash(ix + 1, iy) - latticeHash(ix, iy)) * ux
  const bottom = latticeHash(ix, iy + 1) + (latticeHash(ix + 1, iy + 1) - latticeHash(ix, iy + 1)) * ux
  return top + (bottom - top) * uy
}

function createSprite(px: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  if (typeof document === 'undefined') return null
  const sprite = document.createElement('canvas')
  sprite.width = px
  sprite.height = px
  const ctx = sprite.getContext('2d')
  return ctx ? [sprite, ctx] : null
}

/** Soft billowing alpha mask, rendered once and reused by every fallback orb. */
function getPuffMask(): HTMLCanvasElement | null {
  if (puffMask !== undefined) return puffMask
  puffMask = null
  const created = createSprite(PUFF_SPRITE_PX)
  if (!created) return null
  const [sprite, ctx] = created
  const image = ctx.createImageData(PUFF_SPRITE_PX, PUFF_SPRITE_PX)
  const half = PUFF_SPRITE_PX / 2
  for (let y = 0; y < PUFF_SPRITE_PX; y += 1) {
    for (let x = 0; x < PUFF_SPRITE_PX; x += 1) {
      const dx = (x - half) / half
      const dy = (y - half) / half
      const n = valueNoise(x / 10, y / 7) * 0.62 + valueNoise(x / 4.5, y / 3.5) * 0.38
      const d = Math.sqrt(dx * dx + dy * dy) * (0.82 + n * 0.34)
      const falloff = Math.max(0, 1 - d * d)
      const i = (y * PUFF_SPRITE_PX + x) * 4
      image.data[i] = 255
      image.data[i + 1] = 255
      image.data[i + 2] = 255
      image.data[i + 3] = Math.round(Math.min(1, falloff * (0.78 + n * 0.22)) * 255)
    }
  }
  ctx.putImageData(image, 0, 0)
  puffMask = sprite
  return sprite
}

/** Diagonal Impressionist brush relief composited with `soft-light` so strokes feel hand-painted. */
function getPaintTexture(): HTMLCanvasElement | null {
  if (paintTexture !== undefined) return paintTexture
  paintTexture = null
  const created = createSprite(PAINT_TEXTURE_PX)
  if (!created) return null
  const [sprite, ctx] = created
  const image = ctx.createImageData(PAINT_TEXTURE_PX, PAINT_TEXTURE_PX)
  for (let y = 0; y < PAINT_TEXTURE_PX; y += 1) {
    for (let x = 0; x < PAINT_TEXTURE_PX; x += 1) {
      const rx = x * 0.92 + y * 0.39
      const ry = -x * 0.39 + y * 0.92
      const bend = Math.sin(rx / 14) * 2.6
      const strokeA = valueNoise(rx / 11, (ry + bend) / 3.2) - 0.5
      const strokeB = valueNoise((rx + 17) / 8, (ry - bend) / 2.6) - 0.5
      const tooth = latticeHash(x, y) - 0.5
      const v = 128 + strokeA * 60 + strokeB * 34 + tooth * 12
      const i = (y * PAINT_TEXTURE_PX + x) * 4
      image.data[i] = v
      image.data[i + 1] = v
      image.data[i + 2] = v
      image.data[i + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  paintTexture = sprite
  return sprite
}

function getTintedPuff(color: string): HTMLCanvasElement | null {
  const cached = tintedSprites.get(color)
  if (cached) return cached
  const mask = getPuffMask()
  const created = mask ? createSprite(PUFF_SPRITE_PX) : null
  if (!mask || !created) return null
  const [sprite, ctx] = created
  ctx.drawImage(mask, 0, 0)
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, PUFF_SPRITE_PX, PUFF_SPRITE_PX)
  tintedSprites.set(color, sprite)
  return sprite
}

function drawSky(ctx: CanvasRenderingContext2D, size: number, spec: IdentityHueSpec, mood: OrbWeatherMood): void {
  const sky = ctx.createLinearGradient(size * 0.16, 0, size * 0.84, size)
  sky.addColorStop(0, spec.skyTop)
  sky.addColorStop(0.46, spec.skyMid)
  sky.addColorStop(0.84, spec.skyHorizon)
  sky.addColorStop(1, spec.mistTint)
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, size, size)

  // Warm rose-apricot Monet atmospheric bloom in upper-left sky.
  const warmRgb = getRgb(spec.skyWarm)
  const warmBloom = ctx.createRadialGradient(size * 0.28, size * 0.26, 0, size * 0.28, size * 0.26, size * 0.72)
  warmBloom.addColorStop(0, rgba(warmRgb, 0.52))
  warmBloom.addColorStop(0.55, rgba(warmRgb, 0.18))
  warmBloom.addColorStop(1, rgba(warmRgb, 0))
  ctx.fillStyle = warmBloom
  ctx.fillRect(0, 0, size, size)

  if (mood === 'rain') {
    const dusk = ctx.createLinearGradient(0, 0, 0, size)
    dusk.addColorStop(0, 'rgba(72, 94, 108, 0.34)')
    dusk.addColorStop(0.7, 'rgba(84, 104, 118, 0.18)')
    dusk.addColorStop(1, 'rgba(84, 104, 118, 0.06)')
    ctx.fillStyle = dusk
    ctx.fillRect(0, 0, size, size)
  }
}

function drawBreezeRibbons(ctx: CanvasRenderingContext2D, size: number, seed: OrbSeed, t: number): void {
  ctx.save()
  ctx.translate(size / 2, size / 2)
  ctx.rotate(DIAGONAL_RAD)
  ctx.translate(-size / 2, -size / 2)
  ctx.lineCap = 'round'
  for (const [idx, yRatio] of [0.34, 0.50, 0.64].entries()) {
    const glide = ((t * (0.40 + idx * 0.06)) + seed.phaseA / (Math.PI * 2) + idx * 0.34) % 1
    const gx = size * (-0.6 + glide * 2.2)
    const tint = idx === 1 ? mix(WARM_CREAM, HONEY_GOLD, 0.44) : WARM_CREAM
    const grad = ctx.createLinearGradient(gx - size * 0.65, 0, gx + size * 0.65, 0)
    grad.addColorStop(0, rgba(tint, 0))
    grad.addColorStop(0.5, rgba(tint, idx === 0 ? 0.52 : idx === 1 ? 0.42 : 0.30))
    grad.addColorStop(1, rgba(tint, 0))
    ctx.strokeStyle = grad
    ctx.lineWidth = size * (idx === 0 ? 0.095 : idx === 1 ? 0.075 : 0.055)
    ctx.beginPath()
    for (let i = 0; i <= 14; i += 1) {
      const u = i / 14
      const y = size * yRatio + Math.sin(u * 3.4 - t * 1.25 + seed.phaseB + idx) * size * 0.05
      if (i === 0) ctx.moveTo(-size * 0.1, y)
      else ctx.lineTo(u * size * 1.2 - size * 0.1, y)
    }
    ctx.stroke()
  }
  ctx.restore()
}

function drawThinkingVortex(ctx: CanvasRenderingContext2D, size: number, seed: OrbSeed, t: number): void {
  const cx = size * 0.48
  const cy = size * 0.47
  const pulse = 0.62 + 0.38 * Math.sin(t * 1.68 + seed.phaseB)
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.44)
  core.addColorStop(0, rgba(mix(PEARL_CELADON, LINEN, 0.56), 0.52 * pulse))
  core.addColorStop(0.55, rgba(PEARL_CELADON, 0.22 * pulse))
  core.addColorStop(1, rgba(PEARL_CELADON, 0))
  ctx.fillStyle = core
  ctx.fillRect(0, 0, size, size)

  ctx.save()
  ctx.lineCap = 'round'
  for (let arm = 0; arm < 3; arm += 1) {
    const baseAngle = seed.phaseA + arm * ((Math.PI * 2) / 3) - t * 0.68
    ctx.strokeStyle = rgba(mix(LINEN, PEARL_CELADON, 0.45), 0.34 * pulse)
    ctx.lineWidth = Math.max(1.2, size * 0.055)
    ctx.beginPath()
    for (let s = 0; s <= 12; s += 1) {
      const u = s / 12
      const rad = size * (0.42 - u * 0.30)
      const ang = baseAngle + u * 1.85
      const px = cx + Math.cos(ang) * rad
      const py = cy + Math.sin(ang) * rad
      if (s === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.stroke()
  }
  ctx.restore()
}

function drawSunRays(ctx: CanvasRenderingContext2D, size: number, seed: OrbSeed, t: number): void {
  const pulse = 0.84 + 0.16 * Math.sin(t * 1.25 + seed.phaseB)
  const ox = size * 0.41
  const oy = -size * 0.12
  const reach = size * 1.25
  ctx.save()
  for (const [i, base] of [-0.42, -0.14, 0.14, 0.42].entries()) {
    const angle = base + Math.sin(t * 0.45 + seed.phaseA + i * 1.4) * 0.05
    const halfWidth = 0.14 + (i % 2) * 0.04
    const grad = ctx.createRadialGradient(ox, oy, 0, ox, oy, reach)
    grad.addColorStop(0, rgba(HONEY_GOLD, 0.36 * pulse))
    grad.addColorStop(0.6, rgba(HONEY_GOLD, 0.14 * pulse))
    grad.addColorStop(1, rgba(HONEY_GOLD, 0))
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.moveTo(ox, oy)
    ctx.lineTo(ox + Math.sin(angle - halfWidth) * reach, oy + Math.cos(angle - halfWidth) * reach)
    ctx.lineTo(ox + Math.sin(angle + halfWidth) * reach, oy + Math.cos(angle + halfWidth) * reach)
    ctx.closePath()
    ctx.fill()
  }
  ctx.restore()
}

function wrapX(v: number): number {
  return ((((v + 0.3) % 1.6) + 1.6) % 1.6) - 0.3
}

/** Diagonal billowing cumulus cluster nestled across the lower-right/center of the matte sphere. */
function drawCloudCluster(
  ctx: CanvasRenderingContext2D,
  size: number,
  spec: IdentityHueSpec,
  seed: OrbSeed,
  mood: OrbWeatherMood,
  t: number,
): void {
  const motion = MOOD_MOTION[mood]
  const overcast = mood === 'rain'
  const bellyRgb = mix(mix(getRgb(spec.mistTint), getRgb(spec.skyMid), 0.38), getRgb(spec.skyWarm), 0.16)
  const shadowRgb = overcast ? mix(bellyRgb, [104, 120, 134], 0.32) : bellyRgb
  const crestBase = overcast ? mix(LINEN, [206, 212, 218], 0.38) : LINEN
  const litRgb = mix(crestBase, HONEY_GOLD, motion.warm * 0.28)
  const shadowSprite = getTintedPuff(rgba(shadowRgb, 1))
  const litSprite = getTintedPuff(rgba(litRgb, 1))
  const baseline = 0.64 - motion.lift
  const drift = t * motion.drift

  ctx.save()
  ctx.translate(size / 2, size / 2)
  ctx.rotate(DIAGONAL_RAD)
  ctx.translate(-size / 2, -size / 2)

  const puffs = size >= RICH_DETAIL_MIN_SIZE ? seed.puffs : seed.puffs.filter((_, i) => i % 2 === 0)
  puffs.forEach((puff, i) => {
    const u = wrapX(puff.xRatio * 1.5 - 0.22 + drift)
    const dome = Math.cos((u - 0.56) * Math.PI * 1.15) * 0.08
    const cx = u * size
    const cy = (baseline + puff.heightOffset * 0.65 - dome) * size
    const rx = puff.radiusRatio * size * 1.38
    const ry = puff.radiusRatio * size * 0.78
    if (!shadowSprite || !litSprite) return
    ctx.globalAlpha = puff.opacity * 0.82
    ctx.drawImage(shadowSprite, cx - rx + rx * 0.08, cy - ry + ry * 0.24, rx * 2, ry * 2)
    ctx.globalAlpha = Math.min(1, puff.opacity + 0.08)
    ctx.drawImage(litSprite, cx - rx * 0.72 - rx * 0.08, cy - ry * 0.74 - ry * 0.16, rx * 1.44, ry * 1.48)
    if (i % 3 === 0) {
      ctx.globalAlpha = 0.32
      ctx.drawImage(litSprite, cx - rx * 0.45, cy - ry * 0.8, rx * 0.9, ry * 0.75)
    }
  })

  if (size >= RICH_DETAIL_MIN_SIZE && litSprite) {
    ctx.globalAlpha = 0.34
    for (let i = 0; i < 3; i += 1) {
      const u = wrapX(i * 0.48 + seed.cumulusCenter + drift * 0.65)
      ctx.drawImage(litSprite, u * size - size * 0.28, size * 0.2, size * 0.56, size * 0.11)
    }
  }
  ctx.globalAlpha = 1
  ctx.restore()
}

function drawRain(ctx: CanvasRenderingContext2D, size: number, seed: OrbSeed, t: number): void {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineWidth = Math.max(0.65, size * 0.015)
  ctx.setLineDash([size * 0.1, size * 0.03, size * 0.05, size * 0.025])
  for (const thread of seed.rainThreads) {
    const cycle = (t * 0.58 + thread.phaseOffset) % 1
    const headY = (0.14 + cycle * 0.92) * size
    const len = thread.lengthRatio * size * 1.45
    const headX = (thread.xRatio - cycle * 0.24 + 0.18) * size
    const fade = Math.sin(cycle * Math.PI)
    ctx.strokeStyle = rgba(LINEN, 0.48 * fade)
    ctx.beginPath()
    ctx.moveTo(headX + len * 0.42, headY - len)
    ctx.lineTo(headX, headY)
    ctx.stroke()
  }
  ctx.restore()
}

function drawVeil(ctx: CanvasRenderingContext2D, size: number, mood: OrbWeatherMood): void {
  if (mood !== 'mist' && mood !== 'still') return
  ctx.save()
  ctx.globalCompositeOperation = 'saturation'
  ctx.fillStyle = `rgba(128, 128, 128, ${mood === 'still' ? 0.54 : 0.44})`
  ctx.fillRect(0, 0, size, size)
  ctx.restore()
  const veil = ctx.createLinearGradient(0, 0, size, size)
  const base = mood === 'still' ? 0.38 : 0.34
  veil.addColorStop(0, `rgba(241, 236, 230, ${base})`)
  veil.addColorStop(0.55, `rgba(238, 234, 229, ${base + 0.05})`)
  veil.addColorStop(1, `rgba(232, 229, 228, ${base + 0.08})`)
  ctx.fillStyle = veil
  ctx.fillRect(0, 0, size, size)
}

/** Cool-luminous matte ceramic shading (never muddy brown, zero specular hotspot or bright rim). */
function drawMatteShading(ctx: CanvasRenderingContext2D, size: number, rich: boolean): void {
  const r = size / 2
  ctx.save()
  ctx.globalCompositeOperation = 'multiply'
  const form = ctx.createRadialGradient(r * 0.66, r * 0.58, r * 0.1, r * 0.92, r * 0.92, r * 1.25)
  form.addColorStop(0, 'rgba(255, 255, 255, 1)')
  form.addColorStop(0.58, 'rgba(242, 242, 247, 1)')
  form.addColorStop(1, rich ? 'rgba(208, 210, 224, 1)' : 'rgba(224, 225, 234, 1)')
  ctx.fillStyle = form
  ctx.fillRect(0, 0, size, size)
  ctx.restore()

  const limb = ctx.createRadialGradient(r, r, r * 0.72, r, r, r)
  limb.addColorStop(0, 'rgba(72, 74, 92, 0)')
  limb.addColorStop(1, `rgba(72, 74, 92, ${rich ? 0.12 : 0.07})`)
  ctx.fillStyle = limb
  ctx.fillRect(0, 0, size, size)
}

function drawPaintTexture(ctx: CanvasRenderingContext2D, size: number, seed: OrbSeed, rich: boolean): void {
  const texture = getPaintTexture()
  if (!texture) return
  const offset = (seed.noiseOffsetX % 1) * PAINT_TEXTURE_PX * 0.5
  ctx.save()
  ctx.globalCompositeOperation = 'soft-light'
  ctx.globalAlpha = rich ? 0.68 : 0.35
  ctx.drawImage(texture, offset, 0, PAINT_TEXTURE_PX * 0.5, PAINT_TEXTURE_PX * 0.5, 0, 0, size, size)
  ctx.restore()
}

/** Canvas 2D fallback when the shared WebGL renderer is unavailable; paints one clipped orb frame. */
export function renderWeatherOrbFrame(
  canvas: HTMLCanvasElement,
  size: number,
  spec: IdentityHueSpec,
  seed: OrbSeed,
  mood: OrbWeatherMood,
  elapsedMs: number,
): void {
  const prepared = prepareOrbCanvas(canvas, size)
  if (!prepared) return
  const { ctx, dpr } = prepared
  const t = (elapsedMs / 1000) % 3600
  const rich = size >= RICH_DETAIL_MIN_SIZE

  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, size, size)
  ctx.beginPath()
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2)
  ctx.clip()

  drawSky(ctx, size, spec, mood)
  if (rich && mood === 'breeze') drawBreezeRibbons(ctx, size, seed, t)
  if (rich && mood === 'sunbreak') drawSunRays(ctx, size, seed, t)
  drawCloudCluster(ctx, size, spec, seed, mood, t)
  if (mood === 'thinking') drawThinkingVortex(ctx, size, seed, t)
  if (rich && mood === 'rain') drawRain(ctx, size, seed, t)
  drawVeil(ctx, size, mood)
  drawMatteShading(ctx, size, rich)
  drawPaintTexture(ctx, size, seed, rich)
  ctx.restore()
}
