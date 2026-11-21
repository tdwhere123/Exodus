import type { BotLifecycleState, ModelReadiness } from '@exodus/protocol'

export type OrbActivityState = 'idle' | 'thinking' | 'running' | 'failed'
export type OrbAttentionState = 'none' | 'waiting_user'

export type OrbStatusInput = {
  readonly lifecycle: BotLifecycleState
  readonly readiness: ModelReadiness
  readonly activity?: OrbActivityState
  readonly attention?: OrbAttentionState
}

export type OrbVisualState =
  | 'deleted_tombstone'
  | 'archived'
  | 'model_unavailable'
  | 'failed'
  | 'waiting_user'
  | 'thinking'
  | 'running'
  | 'idle'

export type OrbWeatherMood =
  | 'clear'
  | 'thinking'
  | 'breeze'
  | 'sunbreak'
  | 'rain'
  | 'mist'
  | 'still'
  | 'tombstone'

export type OrbMotionTempo = 'paused' | 'slow' | 'active'
export type OrbPipKind = 'none' | 'amber' | 'red'

export type OrbAppearance = {
  readonly visualState: OrbVisualState
  readonly weatherMood: OrbWeatherMood
  readonly motionTempo: OrbMotionTempo
  readonly desaturated: boolean
  readonly stripHue: boolean
  readonly pip: OrbPipKind
  readonly stateLabel: string
}

/** Pure domain-separated projection from Bot lifecycle, readiness, activity, and attention. */
export function projectOrbAppearance(input: OrbStatusInput): OrbAppearance {
  if (input.lifecycle === 'deleted_tombstone') {
    return {
      visualState: 'deleted_tombstone',
      weatherMood: 'tombstone',
      motionTempo: 'paused',
      desaturated: true,
      stripHue: true,
      pip: 'none',
      stateLabel: '已删除',
    }
  }
  if (input.lifecycle === 'archived' || input.lifecycle === 'archiving_pending') {
    return {
      visualState: 'archived',
      weatherMood: 'still',
      motionTempo: 'paused',
      desaturated: true,
      stripHue: false,
      pip: 'none',
      stateLabel: input.lifecycle === 'archiving_pending' ? '归档中' : '已归档',
    }
  }
  if (input.readiness !== 'ready') {
    return {
      visualState: 'model_unavailable',
      weatherMood: 'mist',
      motionTempo: 'paused',
      desaturated: true,
      stripHue: false,
      pip: 'none',
      stateLabel: '模型暂不可调用',
    }
  }
  if (input.activity === 'failed') {
    return {
      visualState: 'failed',
      weatherMood: 'rain',
      motionTempo: 'slow',
      desaturated: false,
      stripHue: false,
      pip: 'red',
      stateLabel: '执行失败',
    }
  }
  if (input.attention === 'waiting_user') {
    return {
      visualState: 'waiting_user',
      weatherMood: 'sunbreak',
      motionTempo: 'slow',
      desaturated: false,
      stripHue: false,
      pip: 'amber',
      stateLabel: '等待你处理',
    }
  }
  if (input.activity === 'thinking') {
    return {
      visualState: 'thinking',
      weatherMood: 'thinking',
      motionTempo: 'active',
      desaturated: false,
      stripHue: false,
      pip: 'none',
      stateLabel: '思考中',
    }
  }
  if (input.activity === 'running') {
    return {
      visualState: 'running',
      weatherMood: 'breeze',
      motionTempo: 'active',
      desaturated: false,
      stripHue: false,
      pip: 'none',
      stateLabel: '回复中',
    }
  }
  return {
    visualState: 'idle',
    weatherMood: 'clear',
    motionTempo: 'slow',
    desaturated: false,
    stripHue: false,
    pip: 'none',
    stateLabel: '空闲',
  }
}
