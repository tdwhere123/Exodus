import type { OrbWeatherMood } from './orb-appearance.ts'
import { parseHexRgb, type IdentityHueSpec } from './orb-palette.ts'
import type { OrbSeed } from './orb-seed.ts'
import { ORB_FRAGMENT_SHADER, ORB_VERTEX_SHADER } from './orb-shader-glsl.ts'
import { prepareOrbCanvas } from './weather-canvas.ts'

/**
 * Browsers cap live WebGL contexts at roughly 8-16 per page while the Gallery renders 70+ orbs,
 * so every orb shares this one offscreen context and receives its frame via a 2D `drawImage` blit.
 */
const MAX_RENDER_PX = 160
const RICH_DETAIL_MIN_SIZE = 28

type GlContext = WebGLRenderingContext | WebGL2RenderingContext

type UniformName =
  | 'u_res' | 'u_time' | 'u_seed' | 'u_skyTop' | 'u_skyMid' | 'u_skyWarm'
  | 'u_skyHorizon' | 'u_mist' | 'u_fog' | 'u_fx' | 'u_tone' | 'u_motion' | 'u_think'

type ShaderRenderer = {
  readonly canvas: HTMLCanvasElement
  readonly gl: GlContext
  readonly uniforms: Readonly<Record<UniformName, WebGLUniformLocation | null>>
}

type Vec3 = readonly [number, number, number]
type Vec4 = readonly [number, number, number, number]

type ShaderMoodParams = {
  readonly flow: number
  readonly fx: Vec4
  readonly tone: Vec4
  readonly fog: Vec3
  readonly think: number
}

const LINEN_FOG: Vec3 = [0.953, 0.937, 0.908]

// fx = [breeze wind ribbons, sunbreak rays, rain threads, overcast];
// tone = [desaturate, parchment veil, warm crests, cloud lift];
// think = inward pearl-mist vortex + warm-celadon inner luminescence pulse.
const MOOD_PARAMS: Readonly<Record<OrbWeatherMood, ShaderMoodParams>> = {
  clear: { flow: 0.24, fx: [0, 0, 0, 0], tone: [0, 0, 0.85, 0], fog: LINEN_FOG, think: 0 },
  thinking: { flow: 0.30, fx: [0, 0, 0, 0], tone: [0, 0, 1.45, 0.04], fog: LINEN_FOG, think: 1 },
  breeze: { flow: 0.50, fx: [1, 0, 0, 0], tone: [0, 0, 1.42, 0.03], fog: LINEN_FOG, think: 0 },
  sunbreak: { flow: 0.16, fx: [0, 1, 0, 0], tone: [0, 0, 1.8, -0.04], fog: LINEN_FOG, think: 0 },
  rain: { flow: 0.2, fx: [0, 0, 1, 1], tone: [0.14, 0, 0, 0.08], fog: LINEN_FOG, think: 0 },
  mist: { flow: 0, fx: [0, 0, 0, 0], tone: [0.44, 0.36, 0.25, 0.06], fog: [0.938, 0.924, 0.902], think: 0 },
  still: { flow: 0, fx: [0, 0, 0, 0], tone: [0.54, 0.40, 0.1, 0.02], fog: [0.922, 0.908, 0.906], think: 0 },
  tombstone: { flow: 0, fx: [0, 0, 0, 0], tone: [1, 0.55, 0, 0], fog: [0.86, 0.855, 0.85], think: 0 },
}

let renderer: ShaderRenderer | null = null
let disabledReason: string | null = null
const colorCache = new WeakMap<IdentityHueSpec, readonly Vec3[]>()

function specColors(spec: IdentityHueSpec): readonly Vec3[] {
  let cached = colorCache.get(spec)
  if (!cached) {
    cached = [spec.skyTop, spec.skyMid, spec.skyWarm, spec.skyHorizon, spec.mistTint].map(hex => {
      const [r, g, b] = parseHexRgb(hex)
      return [r / 255, g / 255, b / 255] as const
    })
    colorCache.set(spec, cached)
  }
  return cached
}

function compileShader(gl: GlContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function createRenderer(): ShaderRenderer | null {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = MAX_RENDER_PX
  canvas.height = MAX_RENDER_PX
  const options: WebGLContextAttributes = {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
    powerPreference: 'low-power',
  }
  let gl: GlContext | null = null
  try {
    gl = (canvas.getContext('webgl2', options) as WebGL2RenderingContext | null)
      ?? (canvas.getContext('webgl', options) as WebGLRenderingContext | null)
  } catch {
    gl = null
  }
  if (!gl) return null

  const vertex = compileShader(gl, gl.VERTEX_SHADER, ORB_VERTEX_SHADER)
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, ORB_FRAGMENT_SHADER)
  const program = gl.createProgram()
  if (!vertex || !fragment || !program) return null
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
  gl.useProgram(program)

  // One oversized triangle covers the viewport without a diagonal seam.
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const position = gl.getAttribLocation(program, 'a_pos')
  gl.enableVertexAttribArray(position)
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
  gl.disable(gl.BLEND)

  const names: UniformName[] = [
    'u_res', 'u_time', 'u_seed', 'u_skyTop', 'u_skyMid', 'u_skyWarm',
    'u_skyHorizon', 'u_mist', 'u_fog', 'u_fx', 'u_tone', 'u_motion', 'u_think',
  ]
  const uniforms = Object.fromEntries(
    names.map(name => [name, gl.getUniformLocation(program, name)]),
  ) as Record<UniformName, WebGLUniformLocation | null>

  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault()
    disableOrbShader('context_lost')
  })
  return { canvas, gl, uniforms }
}

function ensureRenderer(): ShaderRenderer | null {
  if (disabledReason !== null) return null
  if (!renderer) {
    renderer = createRenderer()
    if (!renderer) disabledReason = 'unavailable'
  }
  return renderer
}

/**
 * Permanently route every orb to the Canvas 2D fallback (context loss, or software GL too slow
 * for the shared loop). Already-blitted pixels stay on each orb's own 2D canvas.
 */
export function disableOrbShader(reason: string): void {
  disabledReason = reason
  renderer = null
}

export function isOrbShaderActive(): boolean {
  return ensureRenderer() !== null
}

/** Render one orb frame through the shared shader and blit it; returns false when the caller must fall back. */
export function renderShaderOrbFrame(
  canvas: HTMLCanvasElement,
  size: number,
  spec: IdentityHueSpec,
  seed: OrbSeed,
  mood: OrbWeatherMood,
  elapsedMs: number,
): boolean {
  const shared = ensureRenderer()
  if (!shared) return false
  const prepared = prepareOrbCanvas(canvas, size)
  if (!prepared) return false
  const { gl, uniforms: u } = shared
  if (gl.isContextLost()) {
    disableOrbShader('context_lost')
    return false
  }

  const renderPx = Math.min(MAX_RENDER_PX, prepared.backingPx)
  const rich = size >= RICH_DETAIL_MIN_SIZE
  const params = MOOD_PARAMS[mood]
  const fx: Vec4 = rich
    ? params.fx
    : [params.fx[0] * 0.45, params.fx[1] * 0.5, params.fx[2] * 0.55, params.fx[3] * 0.85]
  const [skyTop, skyMid, skyWarm, skyHorizon, mist] = specColors(spec)

  gl.viewport(0, 0, renderPx, renderPx)
  gl.uniform2f(u.u_res, renderPx, renderPx)
  // Wrap hourly so highp noise lookups never lose precision on long-lived sessions.
  gl.uniform1f(u.u_time, (elapsedMs / 1000) % 3600)
  gl.uniform4f(u.u_seed, seed.phaseA, seed.phaseB, seed.noiseOffsetX, seed.noiseOffsetY)
  const set3 = (loc: WebGLUniformLocation | null, v: Vec3) => gl.uniform3f(loc, v[0], v[1], v[2])
  const set4 = (loc: WebGLUniformLocation | null, v: Vec4) => gl.uniform4f(loc, v[0], v[1], v[2], v[3])
  set3(u.u_skyTop, skyTop!)
  set3(u.u_skyMid, skyMid!)
  set3(u.u_skyWarm, skyWarm!)
  set3(u.u_skyHorizon, skyHorizon!)
  set3(u.u_mist, mist!)
  set3(u.u_fog, params.fog)
  set4(u.u_fx, fx)
  set4(u.u_tone, params.tone)
  gl.uniform2f(u.u_motion, params.flow, rich ? 1 : 0)
  gl.uniform1f(u.u_think, rich ? params.think : params.think * 0.58)
  gl.drawArrays(gl.TRIANGLES, 0, 3)

  const { ctx, backingPx } = prepared
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, backingPx, backingPx)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  // GL viewport origin is bottom-left, so the rendered square occupies the canvas's bottom rows.
  ctx.drawImage(shared.canvas, 0, MAX_RENDER_PX - renderPx, renderPx, renderPx, 0, 0, backingPx, backingPx)
  return true
}
