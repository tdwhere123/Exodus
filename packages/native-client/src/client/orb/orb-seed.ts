export type CloudPuffSeed = {
  readonly xRatio: number
  readonly radiusRatio: number
  readonly heightOffset: number
  readonly opacity: number
}

export type RainThreadSeed = {
  readonly xRatio: number
  readonly yStartRatio: number
  readonly lengthRatio: number
  readonly phaseOffset: number
}

export type OrbSeed = {
  readonly idlePeriodMs: number
  readonly phaseA: number
  readonly phaseB: number
  readonly phaseC: number
  readonly cumulusCenter: number
  /** Per-Bot offset into shader noise space so no two orbs share the same cloud formation. */
  readonly noiseOffsetX: number
  readonly noiseOffsetY: number
  readonly puffs: readonly CloudPuffSeed[]
  readonly rainThreads: readonly RainThreadSeed[]
}

function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function nextUnit(state: { value: number }): number {
  state.value = (Math.imul(state.value, 1664525) + 1013904223) >>> 0
  return state.value / 0xffffffff
}

/** Deterministic per-botId visual fingerprint for billowing cloud phases, puffs, and rain threads. */
export function deriveOrbSeed(botId: string): OrbSeed {
  const rng = { value: hashString(botId || 'exodus-default-bot') }
  const idlePeriodMs = Math.round(8400 + nextUnit(rng) * 3600)
  const phaseA = nextUnit(rng) * Math.PI * 2
  const phaseB = nextUnit(rng) * Math.PI * 2
  const phaseC = nextUnit(rng) * Math.PI * 2
  const cumulusCenter = 0.28 + nextUnit(rng) * 0.44
  const noiseOffsetX = nextUnit(rng) * 61.7
  const noiseOffsetY = nextUnit(rng) * 47.3

  const puffs: CloudPuffSeed[] = []
  for (let i = 0; i < 7; i += 1) {
    const baseX = i / 7 + (nextUnit(rng) - 0.5) * 0.08
    puffs.push({
      xRatio: baseX,
      radiusRatio: 0.2 + nextUnit(rng) * 0.12,
      heightOffset: (nextUnit(rng) - 0.5) * 0.1,
      opacity: 0.6 + nextUnit(rng) * 0.3,
    })
  }

  const rainThreads: RainThreadSeed[] = []
  for (let i = 0; i < 9; i += 1) {
    rainThreads.push({
      xRatio: 0.12 + i * 0.1 + (nextUnit(rng) - 0.5) * 0.05,
      yStartRatio: nextUnit(rng),
      lengthRatio: 0.14 + nextUnit(rng) * 0.08,
      phaseOffset: nextUnit(rng),
    })
  }

  return {
    idlePeriodMs,
    phaseA,
    phaseB,
    phaseC,
    cumulusCenter,
    noiseOffsetX,
    noiseOffsetY,
    puffs,
    rainThreads,
  }
}
