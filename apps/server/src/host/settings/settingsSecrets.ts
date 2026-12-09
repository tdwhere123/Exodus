import {
  CloudSpeechCredentials,
  CloudTtsCredentials,
  TextGeneratorConfig,
  isSecretReference,
  secretSettingsFields,
  type ServerSettings,
  type SettingsSecretValue,
} from "@exodus/contracts/host";
import type { SecretReference } from "@exodus/contracts/access";
import { EasDeviceHostConfig, SimlockDeviceHostConfig } from "@exodus/contracts/workspace";
import type { ProviderInstanceConfig } from "@exodus/contracts/protocol/identity";
import {
  getDefaultSettingsDriverMetadata,
  type SettingsDriverMetadata,
} from "./settingsDriverMetadata.ts";

export const SECRET_REDACTED = "\u2022\u2022\u2022\u2022\u2022\u2022";

export interface SourceControlHostSecretSlot {
  readonly kind: string;
  readonly field: string;
  readonly serverHost: string | null;
}

/** The secret store entry for one slot; names stay stable across releases. */
export function sourceControlHostSecretName(slot: SourceControlHostSecretSlot): string {
  const encodeValue = (value: string) => Buffer.from(value, "utf8").toString("base64url");
  return slot.serverHost === null
    ? `source-control-${encodeValue(slot.kind)}-${encodeValue(slot.field)}`
    : `source-control-${encodeValue(slot.kind)}-${encodeValue(slot.field)}-${encodeValue(slot.serverHost.trim().toLowerCase())}`;
}

export function readSecretFieldValues(
  value: unknown,
): ReadonlyArray<readonly [serverHost: string | null, value: string]> {
  if (typeof value === "string") return [[null, value]];
  if (isSecretReference(value)) return [];
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([serverHost, entry]) =>
    typeof entry === "string" ? [[serverHost.trim().toLowerCase(), entry] as const] : [],
  );
}

function writeSecretFieldValues(
  original: unknown,
  values: ReadonlyArray<readonly [serverHost: string | null, value: string]>,
): unknown {
  if (typeof original === "string") return values[0]?.[1] ?? "";
  if (isSecretReference(original)) return original;
  const sources =
    original !== null && typeof original === "object" && !Array.isArray(original)
      ? Object.entries(original).flatMap(([serverHost, entry]) =>
          isSecretReference(entry) ? [[serverHost.trim().toLowerCase(), entry] as const] : [],
        )
      : [];
  return Object.fromEntries([
    ...sources,
    ...values.map(([serverHost, value]) => [serverHost ?? "", value] as const),
  ]);
}

const textGeneratorSecretFields = secretSettingsFields(TextGeneratorConfig);
const voiceSecretFields = secretSettingsFields(CloudSpeechCredentials);
const ttsSecretFields = secretSettingsFields(CloudTtsCredentials);
const easDeviceHostSecretFields = secretSettingsFields(EasDeviceHostConfig);
const simlockDeviceHostSecretFields = secretSettingsFields(SimlockDeviceHostConfig);
const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");

export interface SettingsSecret {
  readonly secretName: string;
  readonly kind: "field" | "environment";
  readonly value: string;
  readonly redacted: boolean;
  readonly sensitive: boolean;
  readonly providerInstanceId?: string;
  readonly environmentVariable?: string;
}

type SecretValue = Pick<SettingsSecret, "value" | "redacted">;
type SecretSlotName = (field: string, serverHost: string | null) => string;
type SecretFieldsMapper = (
  fields: Readonly<Record<string, unknown>>,
  secretFields: ReadonlyArray<string>,
  name: SecretSlotName,
) => Record<string, unknown>;
type ProviderEnvironment = NonNullable<ProviderInstanceConfig["environment"]>;

export function mapSettingsSecrets(
  settings: ServerSettings,
  map: (secret: SettingsSecret) => SecretValue,
  metadata: SettingsDriverMetadata = getDefaultSettingsDriverMetadata(),
): ServerSettings {
  const mapFields: SecretFieldsMapper = (fields, secretFields, name) => {
    const next = { ...fields };
    for (const field of secretFields) {
      if (!(field in next) || isSecretReference(next[field])) continue;
      next[field] = writeSecretFieldValues(
        next[field],
        readSecretFieldValues(next[field]).map(([serverHost, value]) => {
          const result = map({
            secretName: name(field, serverHost),
            kind: "field",
            value,
            redacted: value === SECRET_REDACTED,
            sensitive: true,
          });
          return [serverHost, result.redacted ? SECRET_REDACTED : result.value] as const;
        }),
      );
    }
    return next;
  };

  return mapSecretFieldGroups(
    settings,
    mapFields,
    (instanceId, environment) =>
      environment.map((variable) => {
        const { valueRedacted: _omit, ...rest } = variable;
        // A secret reference is not itself secret; storage sees the value cleared.
        const reference = typeof variable.value === "string" ? undefined : variable.value;
        const result = map({
          secretName: `provider-env-${encode(instanceId)}-${encode(variable.name)}`,
          kind: "environment",
          value: typeof variable.value === "string" ? variable.value : "",
          redacted: reference === undefined && variable.valueRedacted === true,
          sensitive: variable.sensitive,
          providerInstanceId: instanceId,
          environmentVariable: variable.name,
        });
        if (reference !== undefined) return { ...rest, value: reference };
        return {
          ...rest,
          value: result.value,
          ...(result.redacted ? { valueRedacted: true } : {}),
        };
      }),
    metadata,
  );
}

/**
 * Maps each value a secret field holds, literal or reference, with the secret name of its slot.
 * Provider environment variables are left as they are.
 */
export function mapSettingsSecretValues(
  settings: ServerSettings,
  map: (value: SettingsSecretValue, secretName: string) => SettingsSecretValue,
  metadata: SettingsDriverMetadata = getDefaultSettingsDriverMetadata(),
): ServerSettings {
  const mapValue = (value: unknown, secretName: string) =>
    typeof value === "string" || isSecretReference(value) ? map(value, secretName) : value;
  return mapSecretFieldGroups(
    settings,
    (fields, secretFields, name) => {
      const next = { ...fields };
      for (const field of secretFields) {
        if (!(field in next)) continue;
        const value = next[field];
        next[field] =
          value !== null &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          !isSecretReference(value)
            ? Object.fromEntries(
                Object.entries(value).map(([serverHost, entry]) => [
                  serverHost,
                  mapValue(entry, name(field, serverHost.trim().toLowerCase())),
                ]),
              )
            : mapValue(value, name(field, null));
      }
      return next;
    },
    undefined,
    metadata,
  );
}

/** A client shown a reference as a saved secret sends that marker back; it keeps the reference. */
export function withEchoedSecretReferences(
  current: ServerSettings,
  next: ServerSettings,
  metadata: SettingsDriverMetadata = getDefaultSettingsDriverMetadata(),
): ServerSettings {
  const references = new Map<string, SecretReference>();
  mapSettingsSecretValues(
    current,
    (value, secretName) => {
      if (isSecretReference(value)) references.set(secretName, value);
      return value;
    },
    metadata,
  );
  if (references.size === 0) return next;
  return mapSettingsSecretValues(
    next,
    (value, secretName) =>
      value === SECRET_REDACTED ? (references.get(secretName) ?? value) : value,
    metadata,
  );
}

function mapSecretFieldGroups(
  settings: ServerSettings,
  mapFields: SecretFieldsMapper,
  mapEnvironment: (instanceId: string, environment: ProviderEnvironment) => ProviderEnvironment = (
    _instanceId,
    environment,
  ) => environment,
  metadata: SettingsDriverMetadata = getDefaultSettingsDriverMetadata(),
): ServerSettings {
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => {
      const config = instance.config;
      return [
        instanceId,
        {
          ...instance,
          ...(config !== null && typeof config === "object" && !Array.isArray(config)
            ? {
                config: mapFields(
                  config as Record<string, unknown>,
                  metadata.providerSecretFields.get(instance.driver) ?? [],
                  (field, serverHost) =>
                    `provider-config-${encode(instanceId)}-${encode(instance.driver)}-${encode(field)}` +
                    (serverHost === null ? "" : `-${encode(serverHost)}`),
                ),
              }
            : {}),
          ...(instance.environment
            ? { environment: mapEnvironment(instanceId, instance.environment) }
            : {}),
        },
      ];
    }),
  );

  const sourceControlHosts = Object.fromEntries(
    Object.entries(settings.sourceControlHosts).map(([kind, fields]) => [
      kind,
      mapFields(
        fields,
        metadata.sourceControlHostSecretFields.get(kind) ?? [],
        (field, serverHost) => sourceControlHostSecretName({ kind, field, serverHost }),
      ),
    ]),
  ) as ServerSettings["sourceControlHosts"];

  const textGenerators = Object.fromEntries(
    Object.entries(settings.textGenerators).map(([id, generator]) => [
      id,
      mapFields(
        generator,
        textGeneratorSecretFields,
        (field, serverHost) =>
          `text-generator-${encode(id)}-${encode(field)}` +
          (serverHost === null ? "" : `-${encode(serverHost)}`),
      ),
    ]),
  ) as ServerSettings["textGenerators"];

  const easDeviceHosts = settings.easDeviceHosts.map(
    (host) =>
      mapFields(
        host,
        easDeviceHostSecretFields,
        (field, serverHost) =>
          `device-host-${encode(host.id)}-${encode(field)}` +
          (serverHost === null ? "" : `-${encode(serverHost)}`),
      ) as EasDeviceHostConfig,
  );

  // Its own prefix: an Expo and a Simlock host may share an id.
  const simlockDeviceHosts = settings.simlockDeviceHosts.map(
    (host) =>
      mapFields(
        host,
        simlockDeviceHostSecretFields,
        (field, serverHost) =>
          `simlock-device-host-${encode(host.id)}-${encode(field)}` +
          (serverHost === null ? "" : `-${encode(serverHost)}`),
      ) as SimlockDeviceHostConfig,
  );

  return {
    ...settings,
    cloudSpeechCredentials: mapFields(
      settings.cloudSpeechCredentials,
      voiceSecretFields,
      (provider) => `voice-cloud-${provider}`,
    ) as ServerSettings["cloudSpeechCredentials"],
    cloudTtsCredentials: mapFields(
      settings.cloudTtsCredentials,
      ttsSecretFields,
      (provider) => `voice-tts-${provider}`,
    ) as ServerSettings["cloudTtsCredentials"],
    providerInstances,
    sourceControlHosts,
    textGenerators,
    easDeviceHosts,
    simlockDeviceHosts,
  };
}

/**
 * `next` with every secret reference to a secret provider that `current` has and `next` dropped
 * unset: a credential field becomes empty, and a provider variable holding one is removed.
 */
export function withoutRemovedSecretProviderReferences(
  current: ServerSettings,
  next: ServerSettings,
  metadata: SettingsDriverMetadata = getDefaultSettingsDriverMetadata(),
): ServerSettings {
  const removed = new Set(
    Object.keys(current.secretProviders).filter((id) => !Object.hasOwn(next.secretProviders, id)),
  );
  if (removed.size === 0) return next;
  const isRemoved = (value: unknown) => isSecretReference(value) && removed.has(value.provider);
  const fields = mapSettingsSecretValues(
    next,
    (value) => (isRemoved(value) ? "" : value),
    metadata,
  );
  return {
    ...fields,
    providerInstances: Object.fromEntries(
      Object.entries(fields.providerInstances).map(([instanceId, instance]) => [
        instanceId,
        instance.environment?.some((variable) => isRemoved(variable.value))
          ? {
              ...instance,
              environment: instance.environment.filter((variable) => !isRemoved(variable.value)),
            }
          : instance,
      ]),
    ),
  };
}

const gatewayOrigin = (url: string) => (URL.canParse(url) ? new URL(url).origin : url);

/**
 * `next` with a Simlock host's kept token cleared when its gateway moved to another origin: a
 * saved token goes only to the gateway it was saved for. A newly entered token stays.
 */
export function withoutRedirectedSimlockTokens(
  current: ServerSettings,
  next: ServerSettings,
): ServerSettings {
  const saved = new Map(current.simlockDeviceHosts.map((host) => [host.id, host]));
  const kept = (token: SettingsSecretValue, savedToken: SettingsSecretValue) =>
    token === SECRET_REDACTED ||
    (isSecretReference(token) &&
      isSecretReference(savedToken) &&
      token.provider === savedToken.provider &&
      token.reference === savedToken.reference);
  return {
    ...next,
    simlockDeviceHosts: next.simlockDeviceHosts.map((host) => {
      const previous = saved.get(host.id);
      return previous &&
        gatewayOrigin(previous.gatewayUrl) !== gatewayOrigin(host.gatewayUrl) &&
        kept(host.agentToken, previous.agentToken)
        ? { ...host, agentToken: "" }
        : host;
    }),
  };
}
