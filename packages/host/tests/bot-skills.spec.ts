import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { mainBindingForBot } from '../src/bindings.ts'
import { nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

function skill(root: string, name: string): string {
  const dir = join(root, '.dsh', 'skills', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Test project skill\n---\nFollow the testing steps.\n`)
  return dir
}

it('validates and persists the policy against the Main workspace and reports a removed skill', async () => {
  const { host, home, restart } = await fixture()
  const cwd = join(home, 'bot-project')
  const dir = skill(cwd, 'project-test')
  const bot = await host.createBot({ name: 'Project Bot', cwd })
  await expect(host.botSkills(bot.botId)).resolves.toMatchObject({ available: [expect.objectContaining({ name: 'project-test', source: 'project-dsh' })] })
  const patch = { botId: bot.botId, expectedVersion: bot.version }
  await expect(host.updateBotProfile({ ...patch, skillFilterPolicy: '{"mode":"allow","skills":["unknown"]}' }))
    .rejects.toMatchObject({ code: 'invalid', message: 'unknown skill: unknown' })
  await expect(host.updateBotProfile({ ...patch, skillFilterPolicy: '{' })).rejects.toMatchObject({ code: 'invalid' })
  expect(host.listBots().find(entry => entry.botId === bot.botId)?.version).toBe(bot.version)
  const policy = { mode: 'allow', skills: ['project-test'] }
  const saved = await host.updateBotProfile({ ...patch, skillFilterPolicy: JSON.stringify(policy) })
  expect(saved.skillFilterPolicy).toBe(JSON.stringify(policy))
  rmSync(dir, { recursive: true })
  const restarted = await restart()
  await expect(restarted.host.botSkills(bot.botId)).resolves.toMatchObject({ policy, missing: ['project-test'] })
})

it('keeps a public Worker on native cwd Skill discovery without consulting the Bot filter', async () => {
  const { host, home, ctx, chain } = await fixture()
  const cwd = join(home, 'worker-project')
  skill(cwd, 'worker-project-test')
  const bot = await host.createBot({ name: 'Worker caller', cwd, defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  await host.updateBotProfile({
    botId: bot.botId, expectedVersion: bot.version, skillFilterPolicy: '{"mode":"allow","skills":[]}',
  })
  const lookup = vi.spyOn(host.native, 'listSkills')
  const work = host.createWorkItem({
    requestId: 'worker-skill-work', ownerBotId: bot.botId, originBindingId: mainBindingForBot(host.store, bot.botId)!.bindingId,
    title: 'Worker skills', goal: 'Discover project skills', acceptanceCriteria: 'Use native project discovery',
  })
  const worker = await host.dispatchWorker({
    requestId: 'worker-skill-dispatch', workItemId: work.workItemId, callerBotId: bot.botId, taskBrief: 'Discover skills', cwd,
  })
  const agent = ctx.agents.get(worker.binding.dshSessionId as never)!
  await agent.whenIdle()
  expect(worker.binding).toMatchObject({ kind: 'ephemeral_worker', botId: null, cwd })
  expect(lookup).not.toHaveBeenCalled()
  expect((await ctx.skills.list({ cwd })).map(skill => skill.name)).toContain('worker-project-test')
  expect(JSON.stringify(chain.adapter.requests.at(-1))).toContain('worker-project-test')
})
