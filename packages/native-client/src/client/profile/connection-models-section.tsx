import { Plus, Sparkles, X } from 'lucide-react'
import {
  inferModelReasoningProfile,
  type ModelProviderConnectionView,
  type ModelProviderProtocol,
  type ModelRouteModelSpec,
} from '@exodus/protocol'
import { buildInferredModelSpec, formatEffortLabel } from '../shell/model-label.ts'

export { buildInferredModelSpec }

export function ConnectionModelsSection({
  connection,
  protocol,
  newModelId,
  busyAction,
  onNewModelIdChange,
  onAddModel,
  onRemoveModel,
  onToggleReasoning,
}: {
  readonly connection: ModelProviderConnectionView
  readonly protocol: ModelProviderProtocol
  readonly newModelId: string
  readonly busyAction: string | null
  readonly onNewModelIdChange: (value: string) => void
  readonly onAddModel: (modelId: string) => Promise<void>
  readonly onRemoveModel: (modelId: string) => Promise<void>
  readonly onToggleReasoning: (model: ModelRouteModelSpec) => Promise<void>
}) {
  return (
    <div className="ex-conn-block">
      <div className="ex-conn-block__head">
        <span className="ex-conn-block__label">已配置模型</span>
      </div>
      {connection.models.length === 0 && (
        <p className="ex-meta-text ex-conn-note">暂无模型，可点击「测试连接 / 拉取模型」或手动添加。</p>
      )}
      {connection.models.map(entry => {
        const inferred = inferModelReasoningProfile(entry.id, protocol)
        const effectiveEfforts = entry.efforts.length > 0 ? entry.efforts : inferred.efforts
        const reasoningEnabled = entry.efforts.length > 0
        return (
          <div key={entry.id} className="ex-conn-model-row" data-model-row={entry.id}>
            <div className="ex-conn-model-name">
              <span className="ex-ui-label">{entry.name}</span>
              <span className="ex-mono ex-conn-model-id">{entry.id}</span>
            </div>
            <div className="ex-conn-model-actions">
              <div className="ex-conn-efforts" aria-label="支持的推理档位">
                {effectiveEfforts.length === 0 ? (
                  <span className="ex-conn-effort-chip">默认</span>
                ) : (
                  effectiveEfforts.map(effort => (
                    <span
                      key={effort}
                      className="ex-conn-effort-chip"
                      data-default={(entry.defaultEffort ?? inferred.defaultEffort) === effort}
                    >
                      {formatEffortLabel(effort) ?? effort}
                      {(entry.defaultEffort ?? inferred.defaultEffort) === effort ? ' · 默认' : ''}
                    </span>
                  ))
                )}
              </div>
              {connection.managedByExodus && (
                <button
                  type="button"
                  className="ex-conn-reasoning-toggle"
                  data-action="toggle-model-reasoning"
                  data-model-id={entry.id}
                  data-active={reasoningEnabled ? 'true' : 'false'}
                  title={reasoningEnabled ? '关闭该模型的思考强度档位' : '为该模型启用思考强度支持'}
                  disabled={busyAction !== null}
                  onClick={() => { void onToggleReasoning(entry) }}
                >
                  <Sparkles size={11.5} strokeWidth={1.5} aria-hidden="true" />
                  <span>{reasoningEnabled ? '推理模型' : '开启思考强度'}</span>
                </button>
              )}
              {connection.managedByExodus && (
                <button
                  type="button"
                  className="ex-conn-model-rm"
                  aria-label={`移除模型 ${entry.id}`}
                  disabled={busyAction !== null}
                  onClick={() => { void onRemoveModel(entry.id) }}
                >
                  <X size={13} strokeWidth={1.5} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )
      })}

      {connection.managedByExodus && (
        <div className="ex-conn-inline-row ex-conn-add-model-row">
          <input
            type="text"
            className="ex-input ex-conn-input ex-mono"
            aria-label={`为 ${connection.displayName} 添加模型 ID`}
            placeholder="输入模型 ID（例如 deepseek-chat 或 deepseek-reasoner）"
            value={newModelId}
            disabled={busyAction !== null}
            onChange={e => onNewModelIdChange(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void onAddModel(newModelId)
              }
            }}
          />
          <button
            type="button"
            className="ex-btn ex-btn--secondary ex-conn-compact-btn"
            data-action="add-model-id"
            disabled={busyAction !== null || !newModelId.trim()}
            onClick={() => { void onAddModel(newModelId) }}
          >
            <Plus size={13} strokeWidth={1.5} aria-hidden="true" />
            <span>添加模型 ID</span>
          </button>
        </div>
      )}
    </div>
  )
}
