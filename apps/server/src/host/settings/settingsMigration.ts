import {
  DEFAULT_SERVER_SETTINGS,
  resolveProviderInstanceEnabled,
  ServerSettings,
  ServerSettingsError,
} from "@exodus/contracts/host";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { fromJsonStringPretty, fromLenientJson } from "@exodus/shared/schemaJson";
import {
  deriveLegacyProjectOverrides,
  fallbackTextGenerationModelSelection,
  isModelSelectionProviderEnabled,
} from "@exodus/shared/serverSettings";
import { foldProviderInstanceEnabledFlags } from "./providerInstanceFlags.ts";

const encodeServerSettings = Schema.encodeEffect(ServerSettings);

export const encodeServerSettingsJson = Schema.encodeUnknownEffect(
  fromJsonStringPretty(ServerSettings),
);

const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);

export const textEncoder = new TextEncoder();

export const textDecoder = new TextDecoder();

export const normalizeServerSettings = (
  settings: ServerSettings,
): Effect.Effect<ServerSettings, ServerSettingsError> =>
  encodeServerSettings(settings).pipe(
    Effect.flatMap(decodeServerSettings),
    Effect.map(foldProviderInstanceEnabledFlags),
    Effect.map((next) => ({ ...next, ...deriveLegacyProjectOverrides(next) })),
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath: "<memory>",
          operation: "normalize",
          cause,
        }),
    ),
  );

const decodeSettingsFileJsonExit = Schema.decodeUnknownExit(fromLenientJson(Schema.Unknown));

const decodeServerSettingsExit = Schema.decodeUnknownExit(ServerSettings);

/**
 * A settings file as the server reads it: its settings, or the defaults when the file is
 * rejected, with the cause. Pure, so the CLI reads files as the server does.
 */
export function decodeSettingsFile(raw: string) {
  const parsed = decodeSettingsFileJsonExit(raw);
  const decoded = Exit.isFailure(parsed) ? parsed : decodeServerSettingsExit(parsed.value);
  const failure = Exit.isFailure(decoded) ? decoded.cause : undefined;
  const settings: ServerSettings = Exit.isSuccess(decoded)
    ? decoded.value
    : // The file may hold an opt-out we can no longer read; never resume threads on a guess.
      {
        ...DEFAULT_SERVER_SETTINGS,
        continueThreadsAfterServerUpdate: false,
        usageHistoryRetentionDays: "unlimited",
      };
  return { settings, failure };
}

export function resolveTextGenerationProvider(settings: ServerSettings): ServerSettings {
  const selection = settings.textGenerationModelSelection;
  return isModelSelectionProviderEnabled(settings, selection)
    ? settings
    : fallbackTextGenerationProvider(settings);
}

function fallbackTextGenerationProvider(settings: ServerSettings): ServerSettings {
  const fallback = fallbackTextGenerationModelSelection(
    settings.providerInstances,
    (instanceId, driver) =>
      resolveProviderInstanceEnabled(
        settings.providerInstances[instanceId] ?? { driver, config: {} },
      ),
    { defaultModelSelection: settings.defaultModelSelection },
  );
  return fallback === null ? settings : { ...settings, textGenerationModelSelection: fallback };
}

const ATOMIC_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  "backgroundActivity",
  "automaticGitFetchInterval",
  "providerHealthRefreshInterval",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "textGenerationModelSelection",
  "fallbackModelSelection",
  "pullRequestMergeMethod",
  "usagePeriodBudgets", // Nested nulls are required to distinguish cleared limits.
  "resourceAdmission", // The decoder requires every field when capacity overrides are present.
  ...Object.entries(DEFAULT_SERVER_SETTINGS).flatMap(([key, value]) =>
    value === null ? [key] : [],
  ),
]);

export function stripDefaultServerSettings(
  current: unknown,
  defaults: unknown,
): unknown | undefined {
  if (Array.isArray(current) || Array.isArray(defaults)) {
    return Equal.equals(current, defaults) ? undefined : current;
  }

  if (
    current !== null &&
    defaults !== null &&
    typeof current === "object" &&
    typeof defaults === "object"
  ) {
    const currentRecord = current as Record<string, unknown>;
    const defaultsRecord = defaults as Record<string, unknown>;
    const next: Record<string, unknown> = {};

    for (const key of Object.keys(currentRecord)) {
      if (ATOMIC_SETTINGS_KEYS.has(key)) {
        if (!Equal.equals(currentRecord[key], defaultsRecord[key])) {
          next[key] = currentRecord[key];
        }
      } else {
        const stripped = stripDefaultServerSettings(currentRecord[key], defaultsRecord[key]);
        if (stripped !== undefined) {
          next[key] = stripped;
        }
      }
    }

    return Object.keys(next).length > 0 ? next : undefined;
  }

  return Object.is(current, defaults) ? undefined : current;
}
