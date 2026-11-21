import { describe, expect, it } from 'vitest'
import { botId, hostPort, type BotRecord, type SessionBinding } from '@exodus/protocol'
import { createMockModelConnectionsSurface } from '../src/client/preview/mock-model-connections-surface.ts'
import {
  bindCreatedBotCwd,
  buildInferredModelSpec,
  formatDisplayCwd,
  formatEffortLabel,
  normalizeComposerEffort,
  resolveEffectiveEffortChoices,
} from '../src/client/shell/model-label.ts'

describe('Stage 3 controls: charters, directory binding, effort capsule, OAuth & credential import', () => {
  it('supports all reasoning effort tiers and infers efforts for reasoning-capable models', () => {
    for (const [effort, label] of [
      ['default', '默认'],
      ['off', '关闭'],
      ['low', '低'],
      ['medium', '中'],
      ['high', '高'],
      ['xhigh', '极高'],
      ['max', '最大'],
    ] as const) {
      expect(normalizeComposerEffort(effort)).toBe(effort)
      expect(formatEffortLabel(effort)).toBe(label)
    }

    expect(resolveEffectiveEffortChoices('deepseek/deepseek-reasoner', [])).toEqual(['medium', 'high'])
    expect(resolveEffectiveEffortChoices('deepseek/deepseek-chat', [])).toEqual(['off', 'low', 'high'])
    expect(resolveEffectiveEffortChoices('openai/gpt-5.2', [])).toEqual(['off', 'low', 'medium', 'high', 'xhigh'])
    expect(buildInferredModelSpec('deepseek-reasoner', 'openai_compatible')).toMatchObject({
      id: 'deepseek-reasoner',
      efforts: ['medium', 'high'],
      defaultEffort: 'high',
    })
  })

  it('authorizes and persists picked directory via setBindingCwd before updateBotProfile', async () => {
    const calls: string[] = []
    const created: BotRecord = {
      botId: botId('bot-new'),
      name: 'CwdBot',
      avatarSpec: { kind: 'hue', hueIndex: 2 },
      defaultProviderId: 'deepseek',
      defaultModelId: 'deepseek-chat',
      defaultEffort: 'low',
      skillFilterPolicy: null,
      readinessState: 'ready',
      lifecycleState: 'active',
      version: 0,
      createdAt: 1,
      updatedAt: 1,
    }
    const mainBinding: SessionBinding = {
      bindingId: 'bind-bot-new',
      kind: 'bot_main',
      botId: created.botId,
      callerBotId: null,
      roomId: null,
      workItemId: null,
      dshSessionId: 'dsh-bot-new',
      parentBindingId: null,
      cutPointRef: null,
      cwd: null,
      workspaceTarget: null,
      status: 'active',
      leaseVersion: 1,
      version: 0,
    }
    const port = hostPort('mock_unwired', async (method, request) => {
      calls.push(method)
      if (method === 'events') {
        return {
          kind: 'resync',
          snapshot: {
            instanceId: 'test', nextSeq: 1, bots: [created],
            settings: { primaryBotId: created.botId, permissionPresetRef: 'workspace-write-ask', globalEmergencyStop: false, version: 0 },
            bindings: [mainBinding], alerts: {}, deliveries: [], messages: [],
          },
        }
      }
      if (method === 'setBindingCwd') {
        const req = request as { bindingId: string; cwd: string | null }
        return { ...mainBinding, cwd: req.cwd, version: 1 }
      }
      if (method === 'updateBotProfile') {
        const req = request as { defaultCwd?: string | null }
        return { ...created, defaultCwd: req.defaultCwd ?? null, version: 1 }
      }
      throw new Error(`unexpected ${method}`)
    })

    const bound = await bindCreatedBotCwd(port, created, '/workspace/exodus')
    expect(calls).toEqual(['events', 'setBindingCwd', 'updateBotProfile'])
    expect(bound.defaultCwd).toBe('/workspace/exodus')
    expect(formatDisplayCwd(null)).toBe('纯对话 · 选择项目目录')
    expect(formatDisplayCwd('/workspace/notes')).toBe('/workspace/notes')
  })

  it('handles DeepSeek OAuth and credential file import in mock model connections surface', async () => {
    const models = createMockModelConnectionsSurface()
    const before = await models.getAccountState!({})
    expect(before.status).toBe('ok')
    if (before.status === 'ok') expect(before.value.signedIn).toBe(false)

    const started = await models.startAccountSignIn!({ callbackOrigin: 'http://127.0.0.1:4173' })
    expect(started.status).toBe('ok')
    if (started.status === 'ok') {
      expect(started.value.signingIn).toBe(true)
      expect(started.value.signInUrl).toContain('http://127.0.0.1:4173')
      const cancelled = await models.cancelAccountSignIn!({ attemptId: started.value.attemptId! })
      expect(cancelled.status).toBe('ok')
      if (cancelled.status === 'ok') expect(cancelled.value.signingIn).toBe(false)
    }

    const imported = await models.importCredentialFile!({
      providerId: 'openai',
      filePath: '/home/user/.openai/key.json',
    })
    expect(imported.status).toBe('ok')
    if (imported.status === 'ok') {
      expect(imported.value.credential.configured).toBe(true)
      expect(imported.value.registered).toBe(true)
    }
  })
})
