import { expect, it } from 'vitest'
import { parseHostRequest, parseHostResult, type HostCommandMethod } from '../src/host-command.ts'

it('does not admit Object prototype names as declared RPC fields or methods', () => {
  for (const field of ['constructor', '__proto__', 'toString']) {
    expect(() => parseHostRequest('listBots', JSON.parse(`{"${field}":{}}`))).toThrow(/undeclared/)
    expect(() => parseHostRequest(field as HostCommandMethod, {})).toThrow(/unknown Host command/)
  }
})

it('rejects authority injection, ambiguous targets, missing CAS and false native completion at the shared RPC boundary', () => {
  expect(() => parseHostRequest('send', { requestId: 'r', botId: 'b', text: 'x', principal: { kind: 'owner' } })).toThrow(/undeclared/)
  expect(() => parseHostRequest('send', { requestId: 'r', botId: 'b', text: 'x', mode: 'steer' })).toThrow(/targetTurn/)
  expect(() => parseHostRequest('send', { requestId: 'r', botId: 'b', text: 'x', targetTurn: 1 })).toThrow(/ordinary send/)
  expect(() => parseHostRequest('archive', { botId: 'b', successorPrimaryBotId: null })).toThrow()
  expect(() => parseHostRequest('permanentlyDelete', { botId: 'b', successorPrimaryBotId: null, expectedVersion: 0, confirmed: false })).toThrow(/confirmation/)
  expect(() => parseHostResult('queue', { bindingId: 'b', sessionId: 's', agentStatus: 'idle', remaining: undefined })).toThrow(/array/)
  expect(() => parseHostResult('stop', { remaining: 0, result: 'stopped', stoppedTurn: 1 })).toThrow(/not stopped proof/)
  expect(() => parseHostResult('events', { kind: 'seq', events: [], nextSeq: 0 })).toThrow()
  expect(() => parseHostResult('catalog', [{ providerId: 'p', modelId: 'm', efforts: [], defaultEffort: 'high' }])).toThrow(/not supported/)
  expect(() => parseHostResult('archive', { opId: 'o', botId: 'b', version: 0, kind: 'archive', items: [{ kind: 'dsh_private_session', state: 'ready', detail: null }] })).toThrow(/cleanup item state/)
})
