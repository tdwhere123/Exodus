import { expect, it } from 'vitest'
import { nativeFixture } from './native-fixture.ts'
import { gateFakeReply } from './native-workspace-browser.ts'

const fixture = nativeFixture()

it('reads Coordinator eligibility, pending delivery, active work and enabled Routines from the current Host state', async () => {
  const { host, bot, binding, chain, ctx } = await fixture()
  const successor = await host.createBot({ name: 'Successor' })
  const outside = await host.createBot({ name: 'Outside Room' })
  const retired = await host.createBot({ name: 'Retired' })
  await host.archive(retired.botId)
  const { room } = host.createRoom({
    requestId: 'impact-room', name: 'Impact room', coordinatorBotId: bot.botId, initialBotIds: [successor.botId],
  })
  const memberRoom = host.createRoom({
    requestId: 'member-room', name: 'Member room', coordinatorBotId: successor.botId, initialBotIds: [bot.botId],
  }).room
  const work = host.createWorkItem({
    requestId: 'impact-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Active work', goal: 'Continue', acceptanceCriteria: 'Report',
  })
  host.createRoutine({
    requestId: 'impact-routine', ownerBotId: bot.botId, originBindingId: binding.bindingId, title: 'Enabled routine',
    sourceKind: 'schedule', triggerSpec: {}, policyScope: {}, cooldownMs: 100,
  })
  const gate = gateFakeReply()
  chain.adapter.responder = async function* (options) {
    await gate.wait(options.signal)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    await host.sendRoomMessage({ requestId: 'impact-delivery', roomId: room.roomId, text: 'Pending Room request' })
    await gate.entered
    expect(host.lifecycleImpact(bot.botId)).toMatchObject({
      version: bot.version, isPrimary: true, primaryCandidates: expect.arrayContaining([
        { botId: successor.botId, name: 'Successor' }, { botId: outside.botId, name: 'Outside Room' },
      ]),
      coordinatorRooms: [{ roomId: room.roomId, name: room.name, version: room.version,
        eligibleSuccessors: [{ botId: successor.botId, name: successor.name }] }],
      memberRooms: expect.arrayContaining([{ roomId: memberRoom.roomId, name: memberRoom.name }]),
      activeWorkItems: [{ workItemId: work.workItemId, title: work.title, status: 'open' }],
      pendingDeliveryCount: 1, enabledRoutineCount: 1,
    })
    expect(host.lifecycleImpact(bot.botId).primaryCandidates.map(candidate => candidate.botId)).not.toContain(retired.botId)
    const changed = host.handoffCoordinator({ roomId: room.roomId, nextCoordinatorBotId: successor.botId, expectedVersion: room.version })
    expect(changed.coordinatorBotId).toBe(successor.botId)
    expect(host.lifecycleImpact(bot.botId).coordinatorRooms).toEqual([])
  } finally {
    gate.release()
    await Promise.all(ctx.agents.list().map(agent => agent.whenIdle()))
  }
})
