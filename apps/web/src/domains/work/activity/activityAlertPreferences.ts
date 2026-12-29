import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import {
  ACTIVITY_ALERT_PREFERENCES_STORAGE_KEY,
  BUILTIN_ACTIVITY_ALERT_SOURCES,
  DEFAULT_ACTIVITY_ALERT_INTENSITY,
  DEFAULT_ACTIVITY_ALERT_PREFERENCES,
  type ActivityAlertSourceOption,
  type ActivityAlertStorageLike,
  type ActivitySourceAlertIntensity,
  type ActivitySourceAlertPreferences,
} from "./activityTypes";

function isAlertIntensity(value: unknown): value is ActivitySourceAlertIntensity {
  return value === "silent" || value === "highlight" || value === "system_notification";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveActivityAlertStorage(): ActivityAlertStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function parseActivityAlertPreferences(raw: string | null): ActivitySourceAlertPreferences {
  if (raw === null || raw.trim().length === 0) return DEFAULT_ACTIVITY_ALERT_PREFERENCES;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed) || parsed.version !== 1 || !isPlainRecord(parsed.sources)) {
      return DEFAULT_ACTIVITY_ALERT_PREFERENCES;
    }
    const sources: Record<string, ActivitySourceAlertIntensity> = {};
    for (const [key, value] of Object.entries(parsed.sources)) {
      const normalizedKey = key.trim();
      if (normalizedKey.length > 0 && isAlertIntensity(value)) {
        sources[normalizedKey] = value;
      }
    }
    return { version: 1, sources };
  } catch {
    return DEFAULT_ACTIVITY_ALERT_PREFERENCES;
  }
}

export function loadActivityAlertPreferences(
  storage: ActivityAlertStorageLike | null = resolveActivityAlertStorage(),
): ActivitySourceAlertPreferences {
  if (!storage) return DEFAULT_ACTIVITY_ALERT_PREFERENCES;
  try {
    return parseActivityAlertPreferences(storage.getItem(ACTIVITY_ALERT_PREFERENCES_STORAGE_KEY));
  } catch {
    return DEFAULT_ACTIVITY_ALERT_PREFERENCES;
  }
}

export function saveActivityAlertPreferences(
  preferences: ActivitySourceAlertPreferences,
  storage: ActivityAlertStorageLike | null = resolveActivityAlertStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(ACTIVITY_ALERT_PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
    return true;
  } catch {
    return false;
  }
}

export function resolveActivityAlertIntensity(
  preferences: ActivitySourceAlertPreferences | undefined,
  sourceId: string,
): ActivitySourceAlertIntensity {
  if (!preferences) return DEFAULT_ACTIVITY_ALERT_INTENSITY;
  const candidate = preferences.sources[sourceId];
  return isAlertIntensity(candidate) ? candidate : DEFAULT_ACTIVITY_ALERT_INTENSITY;
}

export function isSystemNotificationEnabled(intensity: ActivitySourceAlertIntensity): boolean {
  return intensity === "system_notification";
}

export function setActivitySourceAlertIntensity(
  preferences: ActivitySourceAlertPreferences,
  sourceId: string,
  intensity: ActivitySourceAlertIntensity,
): ActivitySourceAlertPreferences {
  const normalized = sourceId.trim();
  if (normalized.length === 0) return preferences;
  const nextSources = { ...preferences.sources };
  if (intensity === DEFAULT_ACTIVITY_ALERT_INTENSITY) {
    delete nextSources[normalized];
  } else {
    nextSources[normalized] = intensity;
  }
  return { version: 1, sources: nextSources };
}

export function createActivityAlertPreferencesStore(options?: {
  readonly storage?: ActivityAlertStorageLike | null | undefined;
}) {
  const storage = options?.storage === undefined ? resolveActivityAlertStorage() : options.storage;
  let current = loadActivityAlertPreferences(storage);
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: (): ActivitySourceAlertPreferences => current,
    setIntensity: (sourceId: string, intensity: ActivitySourceAlertIntensity) => {
      const next = setActivitySourceAlertIntensity(current, sourceId, intensity);
      if (next === current) return;
      current = next;
      saveActivityAlertPreferences(current, storage);
      notify();
    },
    resetAll: () => {
      current = DEFAULT_ACTIVITY_ALERT_PREFERENCES;
      saveActivityAlertPreferences(current, storage);
      notify();
    },
    reload: () => {
      current = loadActivityAlertPreferences(storage);
      notify();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const defaultActivityAlertPreferencesStore = createActivityAlertPreferencesStore();

export function normalizeActivityAlertSourceId(sourceKind: string | null | undefined): string {
  if (!sourceKind) return "environment";
  if (
    sourceKind === "host_perception" ||
    sourceKind === "builtin.host-perception" ||
    sourceKind === "host_status"
  )
    return "host_status";
  if (sourceKind === "schedule" || sourceKind === "builtin.schedule") return "schedule";
  if (
    sourceKind === "pull_request" ||
    sourceKind === "builtin.pull-request" ||
    sourceKind.endsWith(".pull_request")
  )
    return "pull_request";
  if (sourceKind === "issue" || sourceKind.endsWith(".issue")) return "issue";
  if (sourceKind === "webhook" || sourceKind.endsWith(".webhook")) return "webhook";
  if (sourceKind === "workflow" || sourceKind.endsWith(".workflow")) return "workflow";
  return sourceKind;
}

export function formatActivitySourceKindLabel(
  sourceKind: string | null | undefined,
  resolve: MessageResolver = m,
): string {
  const normalized = normalizeActivityAlertSourceId(sourceKind);
  switch (normalized) {
    case "background_work":
      return resolve(msg("Background work"));
    case "automations":
      return resolve(msg("Automations"));
    case "pull_request":
      return resolve(msg("Pull requests"));
    case "webhook":
      return resolve(msg("Webhooks"));
    case "schedule":
      return resolve(msg("Schedules"));
    case "host_status":
      return resolve(msg("Host status"));
    case "issue":
      return resolve(msg("Issues"));
    case "workflow":
      return resolve(msg("Workflows"));
    case "builtin.workspace-files":
      return resolve(msg("Workspace files"));
    case "external.news":
      return resolve(msg("News"));
    case "external.mail":
      return resolve(msg("Email"));
    case "external.calendar":
      return resolve(msg("Calendar"));
    case "environment":
      return resolve(msg("Environment"));
    default:
      return sourceKind ?? resolve(msg("Environment"));
  }
}

export function listActivityAlertSources(
  observationState: ObservationProjectionState | undefined,
  preferences: ActivitySourceAlertPreferences | undefined,
  resolve: MessageResolver = m,
): ReadonlyArray<ActivityAlertSourceOption> {
  const seen = new Set<string>(BUILTIN_ACTIVITY_ALERT_SOURCES);
  if (observationState) {
    for (const sub of Object.values(observationState.subscriptions)) {
      seen.add(normalizeActivityAlertSourceId(sub.sourceKind));
    }
  }
  if (preferences) {
    for (const key of Object.keys(preferences.sources)) {
      seen.add(key);
    }
  }
  return [...seen].map((sourceId) => ({
    sourceId,
    label: formatActivitySourceKindLabel(sourceId, resolve),
    intensity: resolveActivityAlertIntensity(preferences, sourceId),
  }));
}
