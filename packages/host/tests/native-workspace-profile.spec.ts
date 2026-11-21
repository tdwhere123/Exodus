import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER, FAKE_REPLY } from '@exodus/native-chain'
import { deferred, nativeFixture } from './native-fixture.ts'
import { withBrowser } from './native-workspace-browser.ts'

const fixture = nativeFixture()

it('reviews archive handover, restores without reclaiming roles, and reconciles deletion with a shared tombstone', async () => {
  const { host, ctx, chain, bot } = await fixture()
  const successor = await host.createBot({ name: 'Successor', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  const { room } = host.createRoom({
    requestId: 'profile-room', name: 'Shared Profile Room', coordinatorBotId: bot.botId, initialBotIds: [successor.botId],
  })
  const sent = await host.sendRoomMessage({ requestId: 'preserved-room-message', roomId: room.roomId, text: 'Shared request to preserve' })
  if (sent.kind !== 'accepted') throw new Error('Expected accepted Room request')
  await ctx.agents.get(sent.deliveries[0]!.dshSessionId as never)!.whenIdle()
  const firstCleanup = deferred()
  const attachments = host.native.deletePrivateAttachments.bind(host.native)
  vi.spyOn(host.native, 'deletePrivateAttachments').mockImplementationOnce(async () => {
    await firstCleanup.promise
    return { kind: 'unknown' }
  }).mockImplementation(attachments)

  try {
    await withBrowser(chain, async page => {
      const settings = page.getByRole('button', { name: '设置', exact: true })
      const row = page.locator(`[data-lifecycle-bot="${bot.botId}"]`)
      const dialog = page.getByRole('dialog')
      const next = dialog.getByRole('button', { name: '下一步' })
      await settings.click()
      await page.getByText('Workspace Write + ask', { exact: true }).waitFor()
      await row.getByRole('button', { name: '归档', exact: true }).click()
      await dialog.getByText('需要决定继任者').waitFor()
      await next.click()
      expect(await next.isDisabled()).toBe(true)
      await dialog.getByLabel('选择主 Bot 继任者').selectOption({ label: 'Successor' })
      await next.click()
      expect(await next.isDisabled()).toBe(true)
      await dialog.getByLabel('Shared Profile Room 的 Coordinator').selectOption({ label: 'Successor' })
      await next.click()
      expect(await next.isDisabled()).toBe(true)
      await dialog.getByRole('checkbox').check()
      await next.click()
      await dialog.getByRole('button', { name: '确认归档' }).click()
      await dialog.waitFor({ state: 'hidden' })
      await row.getByText(/恢复不会自动夺回主 Bot/).waitFor()
      expect(host.settings().primaryBotId).toBe(successor.botId)
      expect(host.getRoom(room.roomId).room.coordinatorBotId).toBe(successor.botId)

      await row.getByRole('button', { name: '恢复', exact: true }).click()
      await row.getByRole('button', { name: '归档', exact: true }).waitFor()
      expect(host.settings().primaryBotId).toBe(successor.botId)
      expect(host.getRoom(room.roomId).room.coordinatorBotId).toBe(successor.botId)
      expect(host.getRoom(room.roomId).members.find(member => member.botId === bot.botId)?.status).toBe('removed')

      await row.getByRole('button', { name: '永久删除', exact: true }).click()
      await dialog.getByText(/用户导入的来源及原文件/).waitFor()
      await next.click()
      const confirm = dialog.getByRole('button', { name: '确认永久删除' })
      await dialog.getByRole('textbox').fill('Wrong name')
      expect(await confirm.isDisabled()).toBe(true)
      await dialog.getByRole('textbox').fill(bot.name)
      await confirm.click()
      await dialog.locator('[data-cleanup-kind="dsh_private_attachment"][data-cleanup-state="pending"]').waitFor()
      await dialog.locator('[data-cleanup-kind="alaya_private_memory"][data-cleanup-state="completed"]').getByText("已处理").waitFor()
      firstCleanup.resolve()

      await dialog.waitFor({ state: 'hidden' })
      await row.getByText('已删除 · 部分失败').waitFor()
      await row.locator('[data-cleanup-kind="dsh_private_attachment"][data-cleanup-state="unknown_pending_reconcile"]').waitFor()
      const receipt = host.lifecycleOp(bot.botId, 'permanent_delete')
      await row.getByRole('button', { name: '重试清理' }).click()
      for (const kind of ['dsh_private_session', 'dsh_private_attachment', 'exodus_private_snapshot', 'running_work', 'room_shared_tombstone']) {
        await row.locator(`[data-cleanup-kind="${kind}"][data-cleanup-state="completed"]`).waitFor()
      }
      await row.getByText('已删除 · 清理完成').waitFor()
      expect(host.lifecycleOp(bot.botId, 'permanent_delete')?.opId).toBe(receipt?.opId)
      expect(host.lifecycleOp(bot.botId, 'permanent_delete')?.items).toContainEqual(expect.objectContaining({ kind: 'alaya_grants', state: 'completed' }))

      await page.locator(`[data-rail-item="room:${room.roomId}"]`).click()
      const shared = page.locator('[data-turn-id^="room:"]').filter({ hasText: FAKE_REPLY })
      await shared.getByText('已删除', { exact: true }).waitFor()
      expect(await shared.getByText(bot.name, { exact: true }).count()).toBe(0)
    })
  } finally { firstCleanup.resolve() }
}, 60_000)

it('saves and validates real Skills, returns to the same conversation, and reports source-counted usage', async () => {
  const { host, ctx, home, chain } = await fixture()
  const cwd = join(home, 'profile-project')
  const skillPaths = ['keep-skill', 'removed-skill'].map(name => {
    const path = join(cwd, '.dsh', 'skills', name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'SKILL.md'), `---\nname: ${name}\ndescription: Test profile Skill\n---\nUse the test fixture.\n`)
    return path
  })
  const bot = await host.createBot({ name: 'Profile Bot', cwd, defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  await host.setPrimaryBot(bot.botId, host.settings().version)
  await host.send({ requestId: 'profile-main', botId: bot.botId, text: 'Count this Main request once' })
  const main = host.events({ kind: 'resync' })
  if (main.kind !== 'resync') throw new Error('Expected a snapshot')
  const binding = main.snapshot.bindings.find(binding => binding.botId === bot.botId && binding.kind === 'bot_main')!
  const agent = ctx.agents.get(binding.dshSessionId as never)!
  await agent.whenIdle()
  const cut = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
  const work = host.createWorkItem({
    requestId: 'profile-fork-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Usage provenance', goal: 'Test child accounting', acceptanceCriteria: 'One new request',
  })
  const fork = await host.forkSession({
    requestId: 'profile-fork', workItemId: work.workItemId, sourceBindingId: binding.bindingId,
    cutSeq: Number(cut.seq), taskBrief: 'Count only the new Fork request',
  })
  await ctx.agents.get(fork.binding.dshSessionId as never)!.whenIdle()
  expect(chain.adapter.requests).toHaveLength(2)
  expect((await host.usageLedger({ sinceMs: null, untilMs: Date.now(), tzOffsetMinutes: 0, includeActivity: false, filters: {} })).totals)
    .toMatchObject({ requestCount: 2, input: { sum: 2, reportedRequests: 2 }, total: { sum: 0, reportedRequests: 0 } })

  await withBrowser(chain, async page => {
    const rail = page.locator(`[data-rail-item="bot:${bot.botId}"]`)
    const composer = page.locator('[data-composer-floating] textarea')
    await rail.click()
    await composer.fill('Return with this draft')
    await page.getByRole('button', { name: '个人中心', exact: true }).click()
    await page.locator('[data-action="edit-profile-' + bot.botId + '"]').click()
    const skills = page.getByRole('group', { name: 'Bot Skills' })
    await skills.getByLabel('筛选方式').selectOption('allow')
    await skills.getByRole('checkbox', { name: /removed-skill/ }).check()
    rmSync(skillPaths[1]!, { recursive: true })
    await skills.getByRole('button', { name: '保存 Skill 筛选' }).click()
    expect(await skills.getByRole('alert').textContent()).toContain('unknown skill: removed-skill')
    expect(host.listBots().find(entry => entry.botId === bot.botId)?.skillFilterPolicy).toBeNull()
    await skills.getByRole('checkbox', { name: /removed-skill/ }).uncheck()
    await skills.getByRole('checkbox', { name: /keep-skill/ }).check()
    await skills.getByRole('button', { name: '保存 Skill 筛选' }).click()
    await skills.getByText('已保存；已在当前 Bot 的 Main / Room / Fork 运行时生效', { exact: false }).waitFor()
    expect(host.listBots().find(entry => entry.botId === bot.botId)?.skillFilterPolicy).toBe('{"mode":"allow","skills":["keep-skill"]}')

    await page.getByRole('tab', { name: '用量分析' }).click()
    const table = page.getByRole('table')
    const mainRow = table.getByRole('row').filter({ hasText: 'Main' })
    const forkRow = table.getByRole('row').filter({ hasText: 'Fork' })
    expect(await mainRow.getByRole('cell').nth(1).textContent()).toBe('1')
    expect(await forkRow.getByRole('cell').nth(1).textContent()).toBe('1')
    expect(await forkRow.locator('[title="未上报"]').last().textContent()).toBe('—')
    await forkRow.getByText('统计不完整').waitFor()
    await page.getByLabel('按 WorkItem 筛选').selectOption(work.workItemId)
    await expect.poll(() => table.getByRole('row').filter({ hasText: 'Main' }).count()).toBe(0)
    await table.getByText('Usage provenance', { exact: false }).first().waitFor()

    await page.getByRole('tab', { name: '模型连接' }).click()
    await page.getByText('模型可用 · 最近成功', { exact: true }).waitFor()
    await page.getByRole('button', { name: '返回会话' }).click()
    await page.locator(`[data-rail-item="bot:${bot.botId}"][aria-current="page"]`).waitFor()
    expect(await composer.inputValue()).toBe('Return with this draft')
    expect(chain.adapter.requests).toHaveLength(2)
  })
}, 60_000)
