import { useState, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import type { RichUiItemView, RichUiScalar, RichUiStateDelta, RichUiView } from '@exodus/protocol'
import { RichUiActionStatus, RichUiCardFrame } from './rich-ui-card-frame.tsx'
import { useRichUiAction } from './use-rich-ui-action.ts'

type Option = { readonly label: string, readonly value: string }
type FormFieldSpec =
  | { readonly key: string, readonly label: string, readonly kind: 'text' | 'number' | 'toggle' }
  | { readonly key: string, readonly label: string, readonly kind: 'select', readonly options: readonly Option[] }
type TabPanelSpec = { readonly label: string, readonly itemKeys: readonly string[] }

function readOptions(params: Record<string, unknown>): readonly Option[] {
  if (!Array.isArray(params.options)) return []
  return params.options.filter(
    (entry): entry is Option =>
      entry !== null && typeof entry === 'object'
      && typeof (entry as Option).label === 'string'
      && typeof (entry as Option).value === 'string',
  )
}

export function RichUiChoiceView({
  view,
  item,
  actionSchemaSupported,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly actionSchemaSupported: boolean
}) {
  const options = readOptions(item.params)
  const [selected, setSelected] = useState<string | null>(null)
  const action = useRichUiAction({
    viewId: view.viewId,
    itemId: item.itemId,
    sourceVersion: item.dataset?.sourceVersion ?? null,
    actionSchemaVersion: view.actionSchemaVersion,
  })
  const disabled = !item.interactive || !actionSchemaSupported
  const chosenLabel = options.find(opt => opt.value === selected)?.label ?? '未选择'

  return (
    <RichUiCardFrame
      view={view}
      item={item}
      quoteSummary={() => `${item.title ?? '单选'}｜当前选项：${chosenLabel}`}
    >
      <div className="ex-rui-input-block">
        <div className="ex-rui-choice-list" role="radiogroup" aria-label={item.title ?? '单选'}>
          {options.map(opt => {
            const active = selected === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={disabled}
                className={active ? 'ex-rui-choice-btn ex-rui-choice-btn--active' : 'ex-rui-choice-btn'}
                onClick={() => setSelected(opt.value)}
              >
                <span className="ex-rui-choice-label">{opt.label}</span>
                <span className="ex-rui-choice-indicator" aria-hidden="true">
                  {active && <Check size={14} strokeWidth={1.5} />}
                </span>
              </button>
            )
          })}
        </div>
        <footer className="ex-rui-footer">
          <span className="ex-rui-hint">
            {disabled ? '动作协议不兼容，仅支持只读浏览' : '切换选项仅更新本地视图，点击提交后发送'}
          </span>
          <div className="ex-rui-footer__actions">
            <RichUiActionStatus phase={action.phase} onReconcile={action.reconcile} onReset={action.reset} />
            <button
              type="button"
              className="ex-rui-btn-primary"
              aria-busy={action.busy}
              disabled={disabled || selected === null || action.busy}
              onClick={() => selected !== null && action.submit('submit', { value: selected })}
            >
              提交
            </button>
          </div>
        </footer>
      </div>
    </RichUiCardFrame>
  )
}

export function RichUiChecklistView({
  view,
  item,
  actionSchemaSupported,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly actionSchemaSupported: boolean
}) {
  const options = readOptions(item.params)
  const [checked, setChecked] = useState<readonly string[]>([])
  const action = useRichUiAction({
    viewId: view.viewId,
    itemId: item.itemId,
    sourceVersion: item.dataset?.sourceVersion ?? null,
    actionSchemaVersion: view.actionSchemaVersion,
  })
  const disabled = !item.interactive || !actionSchemaSupported

  const toggle = (val: string) => {
    setChecked(prev => (prev.includes(val) ? prev.filter(v => v !== val) : [...prev, val]))
  }

  return (
    <RichUiCardFrame
      view={view}
      item={item}
      quoteSummary={() => `${item.title ?? '清单'}｜已勾选 ${checked.length}/${options.length} 项`}
    >
      <div className="ex-rui-input-block">
        <div className="ex-rui-checklist">
          {options.map(opt => {
            const isChecked = checked.includes(opt.value)
            return (
              <label key={opt.value} className="ex-rui-check-row" data-checked={isChecked ? 'true' : 'false'}>
                <input
                  type="checkbox"
                  checked={isChecked}
                  disabled={disabled}
                  onChange={() => toggle(opt.value)}
                />
                <span>{opt.label}</span>
              </label>
            )
          })}
        </div>
        <footer className="ex-rui-footer">
          <span className="ex-rui-hint ex-tabular">已勾选 {checked.length} / {options.length}</span>
          <div className="ex-rui-footer__actions">
            <RichUiActionStatus phase={action.phase} onReconcile={action.reconcile} onReset={action.reset} />
            <button
              type="button"
              className="ex-rui-btn-primary"
              aria-busy={action.busy}
              disabled={disabled || action.busy}
              onClick={() => action.submit('submit', { values: checked })}
            >
              提交
            </button>
          </div>
        </footer>
      </div>
    </RichUiCardFrame>
  )
}

export function RichUiRangeView({
  view,
  item,
  actionSchemaSupported,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly actionSchemaSupported: boolean
}) {
  const min = typeof item.params.min === 'number' ? item.params.min : 0
  const max = typeof item.params.max === 'number' ? item.params.max : 100
  const step = typeof item.params.step === 'number' && item.params.step > 0 ? item.params.step : 1
  const [value, setValue] = useState<number>(() => Math.round(((min + max) / 2) / step) * step)
  const action = useRichUiAction({
    viewId: view.viewId,
    itemId: item.itemId,
    sourceVersion: item.dataset?.sourceVersion ?? null,
    actionSchemaVersion: view.actionSchemaVersion,
  })
  const disabled = !item.interactive || !actionSchemaSupported

  return (
    <RichUiCardFrame
      view={view}
      item={item}
      quoteSummary={() => `${item.title ?? '数值滑块'}｜当前值：${value}（范围 ${min}–${max}）`}
    >
      <div className="ex-rui-input-block">
        <div className="ex-rui-range-row">
          <span className="ex-rui-range-bound ex-tabular">{min}</span>
          <input
            type="range"
            className="ex-rui-range-slider"
            min={min}
            max={max}
            step={step}
            value={value}
            disabled={disabled}
            aria-label={item.title ?? '数值滑块'}
            onChange={ev => setValue(Number(ev.target.value))}
          />
          <span className="ex-rui-range-bound ex-tabular">{max}</span>
          <output className="ex-rui-range-readout ex-tabular">{value}</output>
        </div>
        <footer className="ex-rui-footer">
          <span className="ex-rui-hint">拖动仅更新本地数值，点击提交后送达原作者</span>
          <div className="ex-rui-footer__actions">
            <RichUiActionStatus phase={action.phase} onReconcile={action.reconcile} onReset={action.reset} />
            <button
              type="button"
              className="ex-rui-btn-primary"
              aria-busy={action.busy}
              disabled={disabled || action.busy}
              onClick={() => action.submit('submit', { value })}
            >
              提交
            </button>
          </div>
        </footer>
      </div>
    </RichUiCardFrame>
  )
}

export function RichUiFormView({
  view,
  item,
  actionSchemaSupported,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly actionSchemaSupported: boolean
}) {
  const fields = (Array.isArray(item.params.fields) ? item.params.fields : []) as readonly FormFieldSpec[]
  const [values, setValues] = useState<Record<string, RichUiScalar>>(() => {
    const initial: Record<string, RichUiScalar> = {}
    for (const field of fields) {
      if (field.kind === 'toggle') initial[field.key] = false
      else if (field.kind === 'number') initial[field.key] = 0
      else if (field.kind === 'select') initial[field.key] = field.options[0]?.value ?? ''
      else initial[field.key] = ''
    }
    return initial
  })
  const action = useRichUiAction({
    viewId: view.viewId,
    itemId: item.itemId,
    sourceVersion: item.dataset?.sourceVersion ?? null,
    actionSchemaVersion: view.actionSchemaVersion,
  })
  const disabled = !item.interactive || !actionSchemaSupported

  const handleSubmit = () => {
    const delta: Record<string, RichUiScalar> = {}
    for (const field of fields) {
      const raw = values[field.key]
      if (field.kind === 'number') {
        const n = typeof raw === 'number' ? raw : Number(raw)
        if (!Number.isFinite(n)) return
        delta[field.key] = n
      } else if (field.kind === 'toggle') {
        delta[field.key] = Boolean(raw)
      } else {
        delta[field.key] = typeof raw === 'string' ? raw : String(raw ?? '')
      }
    }
    action.submit('submit', delta as RichUiStateDelta)
  }

  return (
    <RichUiCardFrame
      view={view}
      item={item}
      quoteSummary={() => `${item.title ?? '表单'}｜${fields.map(f => `${f.label}=${String(values[f.key] ?? '')}`).join('，')}`}
    >
      <div className="ex-rui-input-block">
        <div className="ex-rui-form-grid">
          {fields.map(field => (
            <label key={field.key} className="ex-rui-field">
              <span className="ex-rui-field__label">{field.label}</span>
              {field.kind === 'text' && (
                <input
                  type="text"
                  className="ex-rui-input"
                  disabled={disabled}
                  value={String(values[field.key] ?? '')}
                  onChange={ev => setValues(prev => ({ ...prev, [field.key]: ev.target.value }))}
                />
              )}
              {field.kind === 'number' && (
                <input
                  type="number"
                  className="ex-rui-input ex-tabular"
                  disabled={disabled}
                  value={String(values[field.key] ?? 0)}
                  onChange={ev => setValues(prev => ({ ...prev, [field.key]: Number(ev.target.value) }))}
                />
              )}
              {field.kind === 'toggle' && (
                <span className="ex-rui-toggle-row">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={Boolean(values[field.key])}
                    onChange={ev => setValues(prev => ({ ...prev, [field.key]: ev.target.checked }))}
                  />
                  <span>{values[field.key] ? '开启' : '关闭'}</span>
                </span>
              )}
              {field.kind === 'select' && (
                <select
                  className="ex-rui-input"
                  disabled={disabled}
                  value={String(values[field.key] ?? '')}
                  onChange={ev => setValues(prev => ({ ...prev, [field.key]: ev.target.value }))}
                >
                  {field.options.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              )}
            </label>
          ))}
        </div>
        <footer className="ex-rui-footer">
          <span className="ex-rui-hint">提交仅表示原作者已接收，不等同于自动落盘保存</span>
          <div className="ex-rui-footer__actions">
            <RichUiActionStatus phase={action.phase} onReconcile={action.reconcile} onReset={action.reset} />
            <button
              type="button"
              className="ex-rui-btn-primary"
              aria-busy={action.busy}
              disabled={disabled || fields.length === 0 || action.busy}
              onClick={handleSubmit}
            >
              提交
            </button>
          </div>
        </footer>
      </div>
    </RichUiCardFrame>
  )
}

export function RichUiTabsView({
  view,
  item,
  siblingItems,
  renderSibling,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly siblingItems: ReadonlyMap<string, RichUiItemView>
  readonly renderSibling: (child: RichUiItemView) => ReactNode
}) {
  const panels = (Array.isArray(item.params.panels) ? item.params.panels : []) as readonly TabPanelSpec[]
  const [activeIdx, setActiveIdx] = useState(0)
  const current = panels[activeIdx] ?? panels[0] ?? null

  return (
    <RichUiCardFrame
      view={view}
      item={item}
      quoteSummary={() => `${item.title ?? '分组视图'}｜当前标签：${current?.label ?? '无'}`}
    >
      <div className="ex-rui-tabs">
        <div className="ex-rui-tabs__bar" role="tablist" aria-label={item.title ?? '分组'}>
          {panels.map((panel, idx) => (
            <button
              key={panel.label}
              type="button"
              role="tab"
              aria-selected={idx === activeIdx}
              className={idx === activeIdx ? 'ex-rui-tab-btn ex-rui-tab-btn--active' : 'ex-rui-tab-btn'}
              onClick={() => setActiveIdx(idx)}
            >
              {panel.label}
            </button>
          ))}
        </div>
        <div className="ex-rui-tabs__panel" role="tabpanel">
          {current && current.itemKeys.map(refKey => {
            const child = siblingItems.get(refKey)
            if (!child || child.type === 'tabs') {
              return (
                <div key={refKey} className="ex-rui-empty">
                  引用的同级组件 {refKey} 不可用
                </div>
              )
            }
            return <div key={child.itemId} className="ex-rui-tabs__child">{renderSibling(child)}</div>
          })}
        </div>
      </div>
    </RichUiCardFrame>
  )
}
