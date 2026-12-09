import { secretSettingsFields } from "@exodus/contracts/host";
import { piClient } from "@exodus/provider-pi/client";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  registerDefaultSettingsDriverMetadata,
  SettingsDriverMetadataRef,
  type SettingsDriverMetadata,
} from "../../host/settings/settingsDriverMetadata.ts";
import { secretProviderDefinitions } from "./secretProviderDefinitions.ts";
import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";

const providerClients = [piClient] as const;

function buildProviderSecretFields(): ReadonlyMap<string, ReadonlyArray<string>> {
  const fields = new Map<string, ReadonlyArray<string>>();
  for (const client of providerClients) {
    if (fields.has(client.driverKind)) {
      throw new Error(`Provider client '${client.driverKind}' is registered more than once.`);
    }
    fields.set(client.driverKind, secretSettingsFields(client.settingsSchema));
  }
  return fields;
}

function buildSourceControlHostSecretFields(): ReadonlyMap<string, ReadonlyArray<string>> {
  const fields = new Map<string, ReadonlyArray<string>>();
  for (const definition of sourceControlDefinitions.definitions) {
    if (fields.has(definition.kind)) {
      throw new Error(
        `Source control definition '${definition.kind}' is registered more than once.`,
      );
    }
    const secretFields = definition.settings ? secretSettingsFields(definition.settings) : [];
    if (secretFields.length > 0) {
      fields.set(definition.kind, secretFields);
    }
  }
  return fields;
}

function buildSecretProviderConfigGuards(): ReadonlyMap<string, (value: unknown) => boolean> {
  const guards = new Map<string, (value: unknown) => boolean>();
  for (const definition of secretProviderDefinitions.definitions) {
    if (guards.has(definition.kind)) {
      throw new Error(`Secret provider '${definition.kind}' is registered more than once.`);
    }
    guards.set(definition.kind, Schema.is(definition.configSchema));
  }
  return guards;
}

const settingsDriverMetadata: SettingsDriverMetadata = {
  providerSecretFields: buildProviderSecretFields(),
  sourceControlHostSecretFields: buildSourceControlHostSecretFields(),
  secretProviderConfigGuards: buildSecretProviderConfigGuards(),
};

registerDefaultSettingsDriverMetadata(settingsDriverMetadata);

export const layerSettingsDriverMetadata = Layer.succeed(
  SettingsDriverMetadataRef,
  settingsDriverMetadata,
);
