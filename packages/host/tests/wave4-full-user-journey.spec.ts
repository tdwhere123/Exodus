import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { mainBindingForBot } from '../src/bindings.ts'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import {
  CHARTER_RULE,
  createCeladonGitRepo,
  createJourneyLoopback,
  haystackHasFake,
  launchLiveBrowser,
  LOOPBACK_KEY,
  LOOPBACK_MODEL,
  LOOPBACK_PROVIDER,
  saveWave4Shot,
  writeCredentialFile,
  type JourneyLoopback,
} from './wave4-journey-harness.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

function systemPromptOf(body: Record<string, unknown>): string {
  const messages = Array.isArray(body.messages) ? body.messages as Array<Record<string, unknown>> : []
  return messages.filter(message => message.role === 'system').map(message => String(message.content ?? '')).join('\n')
}

async function waitIdle(chain: ExodusHostChain, botId: string): Promise<void> {
  const binding = mainBindingForBot(chain.host.store, botId)
  if (!binding) throw new Error(`missing main binding for ${botId}`)
  await chain.chain.ctx.agents.get(binding.dshSessionId as never)!.whenIdle()
}

async function sendComposer(page: Page, label: string, text: string): Promise<void> {
  const box = page.getByLabel(label)
  await box.click()
  await box.fill(text)
  await box.press('Enter')
}

async function invokeModels<T>(chain: ExodusHostChain, method: string, request: unknown): Promise<T> {
  const owner = chain.chain.ctx.connection.createPeer({ principal: { kind: 'owner' } })
  try {
    return await chain.chain.ctx.typertGateway.invoke({
      peer: owner, namespace: 'exodus-models', method, args: { request },
    }) as T
  } finally {
    await owner.dispose()
  }
}

describe('wave4 full live user journey', () => {
  it('walks the zero-fake #mode=live browser path through onboarding, tools, fork, room, and stop', async () => {
    const base = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-wave4-journey-'))
    const home = join(base, 'home')
    const repo = join(home, 'celadon')
    const credFile = join(home, 'loopback-key.json')
    mkdirSync(home, { recursive: true })
    writeCredentialFile(credFile)
    createCeladonGitRepo(repo)
    const loopback: JourneyLoopback = await createJourneyLoopback()
    const chain = await bootExodusHost(home, {
      accountConfig: {
        platformOrigin: loopback.origin,
        harnessOrigin: loopback.origin,
        inferenceOrigin: loopback.origin,
        allowLoopbackHttp: true,
        rewriteBrowserOrigin: true,
      },
    })
    cleanups.push(async () => {
      await chain.dispose()
      await loopback.close()
      rmSync(base, { recursive: true, force: true })
    })

    expect(haystackHasFake(JSON.stringify(chain.host.catalog()))).toBe(false)
    expect(haystackHasFake(JSON.stringify(chain.host.providerDirectory()))).toBe(false)
    const connections = await invokeModels<unknown[]>(chain, 'listConnections', {})
    expect(haystackHasFake(JSON.stringify(connections))).toBe(false)

    const live = await launchLiveBrowser(chain.chain)
    cleanups.push(() => live.close())
    const { page, errors } = live

    await page.locator('[data-onboarding], .ex-onboarding, #ex-first-bot-name').first().waitFor()
    await page.locator('[data-deepseek-account-card="true"]').waitFor()
    expect(await page.locator('[data-action="deepseek-sign-in"]').isEnabled()).toBe(true)
    expect(haystackHasFake(await page.locator('body').innerText())).toBe(false)
    await saveWave4Shot(page, 'wave4-01-zero-fake-onboarding.png')

    await page.locator('#ex-first-bot-name').fill('Moss')
    await page.locator('[data-action="save-unready-bot"]').click()
    await page.locator('[data-onboarding="created"]').waitFor()
    await page.locator('[data-action="connect-model"]').click()
    await page.getByRole('tab', { name: '模型连接' }).waitFor()
    await page.locator('[data-deepseek-account-card="true"]').waitFor()
    expect(await page.locator('[data-action="deepseek-sign-in"]').isEnabled()).toBe(true)
    await page.locator('[data-action="add-custom-gateway"]').click()
    const form = page.locator('[data-custom-gateway-form="true"]')
    await form.getByLabel('服务商 ID').fill(LOOPBACK_PROVIDER)
    await form.getByLabel('显示名称').fill('Loopback Reasoner')
    await form.getByLabel('Base URL').fill(loopback.baseURL)
    await form.getByLabel(/初始模型 ID/).fill(LOOPBACK_MODEL)
    await form.getByRole('button', { name: '保存并接入网关' }).click()
    const card = page.locator(`[data-provider-card="${LOOPBACK_PROVIDER}"]`)
    await card.waitFor()
    if ((await card.getAttribute('open')) === null) await card.locator('summary').click()
    await card.locator('[data-action="import-credential-file"]').click()
    await card.getByLabel(/本机凭据文件路径/).fill(credFile)
    await card.locator('[data-action="submit-credential-import"]').click()
    await expect.poll(async () => (await card.textContent()) ?? '').toMatch(/已从本机凭据文件|已配置|掩码|sk-\*\*/)
    expect(await card.textContent()).not.toContain(LOOPBACK_KEY)
    const moss = chain.host.listBots().find(bot => bot.name === 'Moss')
    if (!moss) throw new Error('Moss was not created')
    const quick = page.locator(`[data-quick-bind-bot="${moss.botId}"]`)
    await quick.waitFor()
    await quick.getByLabel(`为 ${moss.name} 选择模型`).selectOption(JSON.stringify([LOOPBACK_PROVIDER, LOOPBACK_MODEL]))
    await quick.getByRole('button', { name: '绑定模型' }).click()
    await quick.waitFor({ state: 'hidden' })
    await saveWave4Shot(page, 'wave4-06-profile-oauth-and-connections.png')
    const back = page.getByRole('button', { name: '返回会话' })
    if (await back.count()) await back.click()
    else await page.locator('[data-primary-pin="true"] button, [data-rail-item^="bot:"]').first().click()
    await expect.poll(() => chain.host.listBots().find(bot => bot.botId === moss.botId)?.readinessState).toBe('ready')
    await page.locator('[data-primary-pin="true"]').waitFor()
    expect(await page.locator('[data-action="rail-create-room"]').count()).toBeGreaterThan(0)
    expect(await page.getByText('群聊协作', { exact: true }).count()).toBeGreaterThan(0)
    const createBox = await page.locator('.ex-crt').boundingBox()
    expect(createBox?.width).toBeGreaterThanOrEqual(28)
    expect(createBox?.width).toBeLessThanOrEqual(32)

    const composer = page.locator('.ex-composer')
    await composer.waitFor()
    const glass = await composer.evaluate(el => {
      const style = (globalThis as unknown as {
        getComputedStyle(element: unknown): { backdropFilter: string, webkitBackdropFilter?: string }
      }).getComputedStyle(el)
      return `${style.backdropFilter}|${style.webkitBackdropFilter ?? ''}`
    })
    expect(glass.replace(/none/g, '').length).toBeGreaterThan(4)
    await expect.poll(async () => page.locator('.ex-composer__exec-group[data-paired="true"]').count()).toBeGreaterThan(0)
    await page.locator('[data-composer-pick="effort"] .ex-pick__trigger').click()
    await page.locator('[data-composer-pick="effort"] [role="menuitemradio"]', { hasText: '高' }).click()
    await expect.poll(() => chain.host.listBots().find(bot => bot.botId === moss.botId)?.defaultEffort).toBe('high')

    const chatsBefore = loopback.recorded.length
    await sendComposer(page, '消息输入框', '你是谁？')
    await waitIdle(chain, moss.botId)
    const identityReq = loopback.recorded[chatsBefore]
    if (!identityReq) throw new Error('missing identity LLM request')
    const identitySys = systemPromptOf(identityReq.body)
    expect(identitySys).toContain('You are Moss, a persistent personal AI companion in Exodus')
    expect(identitySys).not.toContain('You are an AI agent powered by DeepSeek Harness')
    expect(identityReq.body.thinking).toEqual({ type: 'enabled' })
    expect(await page.locator('body').innerText()).not.toContain('<system-reminder>')
    expect(await page.locator('body').innerText()).not.toContain('已接纳')
    expect(await page.locator('.ex-msg-user', { hasText: '你是谁？' }).count()).toBe(1)
    expect(await page.locator('.ex-msg-bot__body').count()).toBeGreaterThan(0)

    await page.locator('[data-action="open-bot-memory"]').click()
    await page.locator('[data-memory-popover="true"]').waitFor()
    await page.locator('[data-memory-tab="charter"]').click()
    const charterBox = page.locator('[data-memory-popover="true"] textarea')
    await charterBox.fill(CHARTER_RULE)
    await page.locator('[data-action="save-charter"]').click()
    const charterPath = join(home, 'charters', 'bots', moss.botId, 'AGENTS.md')
    await expect.poll(() => existsSync(charterPath)).toBe(true)
    expect(readFileSync(charterPath, 'utf8')).toContain(CHARTER_RULE)
    await saveWave4Shot(page, 'wave4-03-charter-agents-md-popover.png')
    await page.keyboard.press('Escape')

    const charterBefore = loopback.recorded.length
    await sendComposer(page, '消息输入框', '再介绍一次你自己')
    await waitIdle(chain, moss.botId)
    const charterReq = loopback.recorded[charterBefore]
    if (!charterReq) throw new Error('missing charter LLM request')
    expect(systemPromptOf(charterReq.body)).toContain(CHARTER_RULE)

    await page.locator('[data-dir-picker-trigger="true"]').first().click()
    const picker = page.locator('[data-directory-picker="true"]')
    await picker.waitFor()
    await picker.locator('[data-directory-entry]').first().waitFor()
    await picker.locator(`[data-directory-entry="${repo}"]`).click()
    await expect.poll(() => picker.getByLabel('工作目录路径').inputValue()).toBe(repo)
    await saveWave4Shot(page, 'wave4-04-directory-picker-popover.png')
    await picker.locator('[data-action="confirm-directory-path"]').click()
    await expect.poll(async () => (await page.locator('[data-composer-cwd]').textContent()) ?? '').toContain('celadon')
    await expect.poll(async () => (await page.locator('[data-composer-cwd]').textContent()) ?? '').toContain('feat/celadon-glass')
    await saveWave4Shot(page, 'wave4-02-rail-and-frosted-composer.png')

    const toolBefore = loopback.recorded.length
    await sendComposer(page, '消息输入框', '请阅读 README.md，然后写入 notes.txt')
    await page.locator('[data-inline-approvals="true"]').waitFor({ timeout: 45_000 })
    expect(await page.locator('[data-action="inline-approve"]').innerText()).toContain('允许执行')
    expect(await page.locator('[data-action="inline-deny"]').innerText()).toContain('拒绝')
    await saveWave4Shot(page, 'wave4-05-inline-tool-approval.png')
    await page.getByRole('button', { name: '允许执行' }).click()
    await expect.poll(() => existsSync(join(repo, 'notes.txt')), { timeout: 20_000 }).toBe(true)
    expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toContain('sandbox-ok')
    await waitIdle(chain, moss.botId)
    expect(loopback.recorded.length).toBeGreaterThan(toolBefore + 1)
    if (await page.locator('[data-session-card]').count() === 0) {
      await page.locator('[data-action="toggle-session-card"]').click()
    }
    await page.locator('[data-session-card]').waitFor()
    await saveWave4Shot(page, 'wave4-07-session-branch-card.png')

    await page.locator('.ex-msg-turn').last().hover()
    await page.locator('[data-action="fork-turn"]').last().click()
    await page.locator('[data-center-view="fork"]').waitFor({ timeout: 20_000 })
    await saveWave4Shot(page, 'wave4-08-fork-view.png')
    await page.locator('[data-action="merge-work-result"]').waitFor({ timeout: 45_000 })
    await page.locator('[data-action="merge-work-result"]').click()
    await expect.poll(async () => (await page.locator('[data-action="merge-work-result"]').innerText()) ?? '').toMatch(/已合并|合并/)

    await page.locator('[data-action="return-to-origin"]').click()
    await page.getByRole('button', { name: '新建 Bot 或 Room' }).click()
    await page.getByRole('menuitem', { name: /新建 Bot/ }).click()
    await page.locator('#ex-quick-name').fill('Fern')
    await page.getByRole('button', { name: '确认创建' }).click()
    await expect.poll(() => chain.host.listBots().some(bot => bot.name === 'Fern')).toBe(true)
    const fern = chain.host.listBots().find(bot => bot.name === 'Fern')!

    await page.locator('[data-action="rail-create-room"]').click()
    await page.locator('#ex-quick-name').fill('设计讨论室')
    const fernCheck = page.locator('.ex-member-check', { hasText: 'Fern' }).locator('input[type="checkbox"]')
    if (await fernCheck.count()) {
      if (await fernCheck.isChecked()) await fernCheck.uncheck()
    }
    await page.getByRole('button', { name: '确认创建' }).click()
    await expect.poll(() => chain.host.listRooms().some(room => room.name === '设计讨论室')).toBe(true)
    await page.getByText('设计讨论室').first().click()
    await page.locator('[data-action="open-members-popover"]').click()
    await page.locator(`[data-action="invite-room-member"][data-bot-id="${fern.botId}"]`).click()
    await page.locator('[data-action="composer-mention"]').click()
    await page.getByRole('menuitem', { name: '@Fern' }).click()
    await saveWave4Shot(page, 'wave4-11-composer-mention-and-file-chips.png')
    await sendComposer(page, 'Room 消息输入框', '请从设计视角补充一句。')
    await saveWave4Shot(page, 'wave4-09-room-mention-and-transcript.png')

    await page.getByRole('button', { name: '个人中心', exact: true }).click()
    await page.getByRole('tab', { name: '总览' }).click()
    await page.locator('[data-action="edit-user-profile"]').click()
    await page.getByLabel('使用者昵称').fill('Rae')
    await page.locator('[data-action="save-user-profile"]').click()
    await expect.poll(async () => (await page.locator('.ex-rail__profile-label').textContent()) ?? '').toContain('Rae')
    await page.getByRole('button', { name: '设置' }).click()
    await page.locator('[data-emergency-stop]').click()
    await page.locator('[data-emergency-stop-active="true"]').waitFor()
    await saveWave4Shot(page, 'wave4-10-emergency-stop-overlay.png')
    await page.locator('[data-emergency-stop]').click()
    await page.locator('[data-emergency-stop="false"]').waitFor()
    expect(errors.filter(entry => !entry.includes('net::ERR'))).toEqual([])
  }, 180_000)
})

