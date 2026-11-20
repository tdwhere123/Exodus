import { useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { Cloud, CloudFog, CloudRain, Move, RotateCcw, Sun, Sunrise, Upload, Wind } from 'lucide-react'
import type { AvatarCrop, AvatarSpec, BotLifecycleState, ModelReadiness } from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import type { OrbActivityState, OrbAttentionState, OrbWeatherMood } from '../orb/orb-appearance.ts'
import { CURATED_ORB_HUES, PRESET_ORB_SPECS, deriveHueSpec, resolveAvatarSpec } from '../orb/orb-palette.ts'

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/

type MoodPreviewOption = {
  readonly key: OrbWeatherMood
  readonly label: string
  readonly note: string
  readonly lifecycle: BotLifecycleState
  readonly readiness: ModelReadiness
  readonly activity: OrbActivityState
  readonly attention: OrbAttentionState
}

const MOOD_PREVIEW_OPTIONS: readonly MoodPreviewOption[] = [
  { key: 'clear', label: '晴云', note: '空闲 · 晴云舒卷', lifecycle: 'active', readiness: 'ready', activity: 'idle', attention: 'none' },
  { key: 'breeze', label: '流光', note: '回复中 · 清风流光', lifecycle: 'active', readiness: 'ready', activity: 'running', attention: 'none' },
  { key: 'sunbreak', label: '晨曦', note: '等待处理 · 晨曦破云', lifecycle: 'active', readiness: 'ready', activity: 'idle', attention: 'waiting_user' },
  { key: 'rain', label: '细雨', note: '失败 · 静云细雨', lifecycle: 'active', readiness: 'ready', activity: 'failed', attention: 'none' },
  { key: 'mist', label: '静雾', note: '不可用 · 静雾云止', lifecycle: 'active', readiness: 'model_unavailable', activity: 'idle', attention: 'none' },
  { key: 'still', label: '静岚', note: '已归档 · 静岚封存', lifecycle: 'archived', readiness: 'ready', activity: 'idle', attention: 'none' },
]

function renderMoodIcon(mood: OrbWeatherMood) {
  if (mood === 'clear') return <Sun size={16} strokeWidth={1.5} aria-hidden="true" />
  if (mood === 'breeze') return <Wind size={16} strokeWidth={1.5} aria-hidden="true" />
  if (mood === 'sunbreak') return <Sunrise size={16} strokeWidth={1.5} aria-hidden="true" />
  if (mood === 'rain') return <CloudRain size={16} strokeWidth={1.5} aria-hidden="true" />
  if (mood === 'still') return <Cloud size={16} strokeWidth={1.5} aria-hidden="true" />
  return <CloudFog size={16} strokeWidth={1.5} aria-hidden="true" />
}

function getHexFromAvatar(avatar: AvatarSpec): string {
  const resolved = resolveAvatarSpec(avatar)
  if (resolved.kind === 'orb') return resolved.spec.primary
  return CURATED_ORB_HUES[0]?.primary ?? '#5E64F2'
}

function clampCropOffset(value: number): number {
  return Math.max(-30, Math.min(30, Math.round(value)))
}

export function toHostAvatarSpec(spec: AvatarSpec, dataSource: 'live' | 'mock_unwired'): AvatarSpec {
  if (dataSource === 'mock_unwired') return spec
  if (spec.kind === 'photo') return { kind: 'image', resourceRef: spec.resourceRef }
  if (spec.kind === 'orb') {
    const idx = CURATED_ORB_HUES.findIndex(h => h.key === spec.hue)
    return { kind: 'hue', hueIndex: idx >= 0 ? idx : 0 }
  }
  return spec
}

export function AvatarPicker({
  value,
  botName,
  previewBotId = 'avatar-preview',
  showMoodPreview = false,
  onChange,
}: {
  readonly value: AvatarSpec
  readonly botName: string
  readonly previewBotId?: string
  readonly showMoodPreview?: boolean
  readonly onChange: (next: AvatarSpec) => void
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dragOriginRef = useRef<{ x: number, y: number, cropX: number, cropY: number } | null>(null)
  const colorInputId = useId()
  const [customHex, setCustomHex] = useState<string>(() => getHexFromAvatar(value))
  const [previewMood, setPreviewMood] = useState<OrbWeatherMood>('clear')
  const [draggingCrop, setDraggingCrop] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)

  const currentCrop: AvatarCrop = value.kind === 'photo' && value.crop
    ? value.crop
    : { x: 0, y: 0, scale: 1 }

  const activeMood = showMoodPreview
    ? (MOOD_PREVIEW_OPTIONS.find(opt => opt.key === previewMood) ?? MOOD_PREVIEW_OPTIONS[0]!)
    : MOOD_PREVIEW_OPTIONS[0]!
  const resolved = resolveAvatarSpec(value)
  const activeHueSpec = resolved.kind === 'orb' ? resolved.spec : deriveHueSpec(customHex)
  const isCustomHexActive = value.kind === 'orb' && HEX_COLOR.test(value.hue)
  const isPhotoMode = value.kind === 'photo' || value.kind === 'image'

  useEffect(() => {
    const nextResolved = resolveAvatarSpec(value)
    if (nextResolved.kind === 'orb') {
      setCustomHex(nextResolved.spec.primary)
    }
  }, [value])

  const handleFileChange = (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setUploadError('请选择图片格式文件')
      return
    }
    setUploadError(null)
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.length > 0) {
        onChange({
          kind: 'photo',
          resourceRef: reader.result,
          crop: { x: 0, y: 0, scale: 1 },
        })
      }
    }
    reader.onerror = () => {
      setUploadError('读取图片失败，请重试')
    }
    reader.readAsDataURL(file)
  }

  const updateCrop = (patch: Partial<AvatarCrop>) => {
    if (value.kind !== 'photo') return
    onChange({
      kind: 'photo',
      resourceRef: value.resourceRef,
      crop: { ...currentCrop, ...patch },
    })
  }

  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (value.kind !== 'photo') return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragOriginRef.current = {
      x: event.clientX,
      y: event.clientY,
      cropX: currentCrop.x,
      cropY: currentCrop.y,
    }
    setDraggingCrop(true)
  }

  const handleStagePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current
    if (!origin || value.kind !== 'photo') return
    const dx = ((event.clientX - origin.x) / 64) * 55
    const dy = ((event.clientY - origin.y) / 64) * 55
    updateCrop({
      x: clampCropOffset(origin.cropX + dx),
      y: clampCropOffset(origin.cropY + dy),
    })
  }

  const handleStagePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragOriginRef.current) {
      dragOriginRef.current = null
      setDraggingCrop(false)
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    }
  }

  const activeCaption = isPhotoMode
    ? '照片头像 · 圆形裁切'
    : isCustomHexActive
      ? `自定义色相 · ${activeHueSpec.primary}`
      : `光球色相 · ${activeHueSpec.label}`

  return (
    <div className="ex-avatar-picker" data-avatar-picker="true">
      <div className="ex-avatar-picker__stage">
        <div
          className="ex-avatar-picker__medallion"
          data-photo-draggable={value.kind === 'photo' ? 'true' : 'false'}
          data-dragging={draggingCrop ? 'true' : 'false'}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerUp}
          title={value.kind === 'photo' ? '拖动以调整照片位置' : undefined}
        >
          <BotOrb
            botId={previewBotId}
            name={botName || '新 Bot'}
            avatarSpec={value}
            lifecycle={activeMood.lifecycle}
            readiness={activeMood.readiness}
            activity={activeMood.activity}
            attention={activeMood.attention}
            size={64}
          />
          {value.kind === 'photo' && (
            <span className="ex-avatar-picker__pan-hint" aria-hidden="true">
              <Move size={16} strokeWidth={1.5} />
            </span>
          )}
        </div>

        <div className="ex-avatar-picker__actions">
          <div className="ex-avatar-picker__header">
            <span className="ex-ui-label">身份外观</span>
            <span className="ex-meta-text">{activeCaption}</span>
          </div>
          <p className="ex-meta-text ex-avatar-picker__desc">
            选择预置晴云光球色相、输入自定义颜色，或上传照片圆形裁切。
          </p>
          <div className="ex-avatar-picker__btn-row">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              data-avatar-upload-input="true"
              onChange={e => handleFileChange(e.target.files?.[0])}
            />
            <button
              type="button"
              className="ex-btn ex-btn--secondary"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>{isPhotoMode ? '替换照片' : '上传照片'}</span>
            </button>
            {isPhotoMode && (
              <button
                type="button"
                className="ex-btn ex-btn--ghost"
                onClick={() => onChange({ kind: 'hue', hueIndex: 0 })}
              >
                <RotateCcw size={16} strokeWidth={1.5} aria-hidden="true" />
                <span>改用光球</span>
              </button>
            )}
          </div>
          {uploadError && (
            <p className="ex-meta-text ex-error-text" role="alert">
              {uploadError}
            </p>
          )}
        </div>
      </div>

      {showMoodPreview && (
        <div className="ex-avatar-picker__mood-bar">
          <div
            className="ex-mood-strip"
            role="radiogroup"
            aria-label="气象状态预览"
            data-mood-preview-strip="true"
          >
            {MOOD_PREVIEW_OPTIONS.map(option => {
              const selected = option.key === activeMood.key
              return (
                <button
                  key={option.key}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className="ex-mood-pill"
                  data-mood-option={option.key}
                  onClick={() => setPreviewMood(option.key)}
                >
                  {renderMoodIcon(option.key)}
                  <span>{option.label}</span>
                </button>
              )
            })}
          </div>
          <span className="ex-avatar-picker__mood-note">{activeMood.note}</span>
        </div>
      )}

      <div className="ex-avatar-picker__swatches" role="radiogroup" aria-label="身份色相">
        {PRESET_ORB_SPECS.map((spec, index) => {
          const selected =
            (value.kind === 'hue' && value.hueIndex === index)
            || (value.kind === 'orb' && value.hue === spec.key)
          return (
            <button
              key={spec.key}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={spec.label}
              title={spec.label}
              data-hue-swatch={index}
              className="ex-swatch ex-swatch--orb"
              data-selected={selected ? 'true' : 'false'}
              style={{
                '--ex-swatch-primary': spec.skyTop,
                '--ex-swatch-light': spec.skyHorizon,
              } as CSSProperties}
              onClick={() => {
                setCustomHex(spec.primary)
                onChange({ kind: 'hue', hueIndex: index })
              }}
            >
              <BotOrb
                botId={`swatch-${spec.key}`}
                name={spec.label}
                avatarSpec={{ kind: 'hue', hueIndex: index }}
                size={32}
                staticPreview
                decorative
              />
            </button>
          )
        })}
      </div>

      <div className="ex-avatar-picker__custom">
        <label htmlFor={colorInputId} className="ex-meta-text">
          自定义色值
        </label>
        <input
          id={colorInputId}
          type="color"
          className="ex-color-well"
          value={HEX_COLOR.test(customHex) ? customHex : activeHueSpec.primary}
          data-custom-color-input="true"
          onChange={e => {
            const nextHex = e.target.value.toUpperCase()
            setCustomHex(nextHex)
            onChange({ kind: 'orb', hue: nextHex })
          }}
        />
        <input
          type="text"
          className="ex-input ex-mono ex-hex-input"
          value={customHex}
          maxLength={7}
          aria-label="自定义十六进制颜色"
          onChange={e => {
            const next = e.target.value.toUpperCase()
            setCustomHex(next)
            if (HEX_COLOR.test(next)) {
              onChange({ kind: 'orb', hue: next })
            }
          }}
        />
        <span
          className="ex-avatar-picker__ink-sample"
          style={{
            backgroundColor: activeHueSpec.soft,
            color: activeHueSpec.ink,
          }}
        >
          {botName.trim() || '名字预览'}
        </span>
      </div>

      {value.kind === 'photo' && (
        <div className="ex-avatar-picker__crop" data-photo-crop="true">
          <div className="ex-avatar-picker__crop-head">
            <span className="ex-meta-text">拖动头像或微调滑块完成圆形裁切</span>
            <button
              type="button"
              className="ex-btn ex-btn--ghost ex-avatar-picker__reset-btn"
              onClick={() => updateCrop({ x: 0, y: 0, scale: 1 })}
            >
              居中重置
            </button>
          </div>
          <div className="ex-avatar-picker__crop-grid">
            <label className="ex-crop-slider">
              <span className="ex-crop-slider__label ex-meta-text">
                <span>缩放</span>
                <span className="ex-mono">{currentCrop.scale.toFixed(2)}×</span>
              </span>
              <input
                type="range"
                className="ex-range"
                min="1"
                max="2.4"
                step="0.05"
                value={currentCrop.scale}
                onChange={e => updateCrop({ scale: Number(e.target.value) })}
              />
            </label>
            <label className="ex-crop-slider">
              <span className="ex-crop-slider__label ex-meta-text">
                <span>水平</span>
                <span className="ex-mono">{currentCrop.x}%</span>
              </span>
              <input
                type="range"
                className="ex-range"
                min="-30"
                max="30"
                step="1"
                value={currentCrop.x}
                onChange={e => updateCrop({ x: Number(e.target.value) })}
              />
            </label>
            <label className="ex-crop-slider">
              <span className="ex-crop-slider__label ex-meta-text">
                <span>垂直</span>
                <span className="ex-mono">{currentCrop.y}%</span>
              </span>
              <input
                type="range"
                className="ex-range"
                min="-30"
                max="30"
                step="1"
                value={currentCrop.y}
                onChange={e => updateCrop({ y: Number(e.target.value) })}
              />
            </label>
          </div>
          <p className="ex-meta-text ex-avatar-picker__privacy">
            头像照片仅用于界面显示，不会授权工具读取原图文件。
          </p>
        </div>
      )}
    </div>
  )
}
