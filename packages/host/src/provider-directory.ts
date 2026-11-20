import type { ProviderDirectoryEntry } from '@exodus/protocol'
import type { NativeRuntime } from './native-runtime.ts'

export function readProviderDirectory(native: NativeRuntime): readonly ProviderDirectoryEntry[] {
  const providers = new Map<string, ProviderDirectoryEntry>()
  for (const route of native.listProviders()) {
    providers.set(route.id, {
      providerId: route.id, displayName: route.name, registered: true,
      declared: false, defaultBaseURL: null, nativeAuth: null, configError: null,
    })
  }
  for (const route of native.listConfigurableProviders()) {
    providers.set(route.provider, {
      providerId: route.provider, displayName: route.displayName, registered: providers.get(route.provider)?.registered ?? false,
      declared: route.declared === true, defaultBaseURL: route.defaultBaseURL || null, configError: route.error || null,
      nativeAuth: route.nativeAuth === undefined ? null : {
        oauth: route.nativeAuth.oauth, envNames: [...route.nativeAuth.env],
      },
    })
  }
  return [...providers.values()]
}
