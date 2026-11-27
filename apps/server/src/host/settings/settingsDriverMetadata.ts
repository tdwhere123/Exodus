import * as Context from "effect/Context";

export interface SettingsDriverMetadata {
  readonly providerSecretFields: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly sourceControlHostSecretFields: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly secretProviderConfigGuards: ReadonlyMap<string, (value: unknown) => boolean>;
}

const emptyMetadata: SettingsDriverMetadata = {
  providerSecretFields: new Map(),
  sourceControlHostSecretFields: new Map(),
  secretProviderConfigGuards: new Map(),
};

let defaultSettingsDriverMetadata: SettingsDriverMetadata = emptyMetadata;

export function registerDefaultSettingsDriverMetadata(metadata: SettingsDriverMetadata): void {
  defaultSettingsDriverMetadata = metadata;
}

export function getDefaultSettingsDriverMetadata(): SettingsDriverMetadata {
  return defaultSettingsDriverMetadata;
}

export class SettingsDriverMetadataRef extends Context.Reference<SettingsDriverMetadata>(
  "@exodus/server/host/settings/settingsDriverMetadata/SettingsDriverMetadataRef",
  { defaultValue: () => defaultSettingsDriverMetadata },
) {}
