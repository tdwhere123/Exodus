import { expect, it } from 'vitest'
import { FAKE_PROVIDER } from '@exodus/native-chain'
import { nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it('joins registered and dormant DSH routes and projects capabilities without credential values', async () => {
  const { host, ctx } = await fixture()
  const registration = ctx.llm.registerConfigurableProviders([
    {
      provider: FAKE_PROVIDER, displayName: 'Configured display', settingsNs: 'test',
      settingsPath: ['private-settings-address'], nativeAuth: { env: ['TEST_PROVIDER_KEY'], oauth: true },
    },
    {
      provider: 'dormant', displayName: 'Dormant gateway', settingsNs: 'test',
      settingsPath: [], declared: true, defaultBaseURL: 'https://example.test/v1', error: 'invalid model mapping',
    },
  ])
  try {
    expect(host.providerDirectory()).toEqual([
      {
        providerId: FAKE_PROVIDER, displayName: 'Configured display', registered: true, declared: false,
        defaultBaseURL: null, nativeAuth: { envNames: ['TEST_PROVIDER_KEY'], oauth: true }, configError: null,
      },
      {
        providerId: 'dormant', displayName: 'Dormant gateway', registered: false, declared: true,
        defaultBaseURL: 'https://example.test/v1', nativeAuth: null, configError: 'invalid model mapping',
      },
    ])
  } finally { registration() }
})
