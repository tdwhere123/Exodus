import { CloudSpeechModelId, type CloudSpeechProvider } from "@exodus/contracts/content";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "exodus.voice.route.v1";
const isCloudModelId = Schema.is(CloudSpeechModelId);

/** Where this device sends finished recordings. Cloud keys stay on the environment. */
export type SpeechEngine =
  | { readonly kind: "environment" }
  | { readonly kind: "apple" }
  | { readonly kind: "cloud"; readonly provider: Exclude<CloudSpeechProvider, "openrouter"> }
  | { readonly kind: "cloud"; readonly provider: "openrouter"; readonly model: string };

export interface SpeechRoute {
  readonly engine: SpeechEngine;
  readonly cleanupEnabled: boolean;
}

export const DEFAULT_SPEECH_ROUTE: SpeechRoute = {
  engine: { kind: "environment" },
  cleanupEnabled: false,
};

const StoredSpeechRoute = Schema.Struct({
  engine: Schema.Literals(["environment", "apple", "openai", "xai", "openrouter"]),
  openRouterModel: Schema.optionalKey(Schema.String),
  cleanupEnabled: Schema.Boolean,
});
const decodeStoredSpeechRoute = Schema.decodeUnknownSync(StoredSpeechRoute);

let snapshot: SpeechRoute = DEFAULT_SPEECH_ROUTE;
let hydrated = false;
const listeners = new Set<() => void>();

function decodeSpeechRoute(input: unknown): SpeechRoute {
  try {
    const stored = decodeStoredSpeechRoute(input);
    if (stored.engine === "openrouter") {
      if (!stored.openRouterModel || !isCloudModelId(stored.openRouterModel)) {
        return { ...DEFAULT_SPEECH_ROUTE, cleanupEnabled: stored.cleanupEnabled };
      }
      return {
        engine: { kind: "cloud", provider: "openrouter", model: stored.openRouterModel },
        cleanupEnabled: stored.cleanupEnabled,
      };
    }
    if (stored.engine === "openai" || stored.engine === "xai") {
      return {
        engine: { kind: "cloud", provider: stored.engine },
        cleanupEnabled: stored.cleanupEnabled,
      };
    }
    return {
      engine: { kind: stored.engine },
      cleanupEnabled: stored.cleanupEnabled,
    };
  } catch {
    return DEFAULT_SPEECH_ROUTE;
  }
}

function encodeSpeechRoute(route: SpeechRoute): unknown {
  if (route.engine.kind === "cloud") {
    return route.engine.provider === "openrouter"
      ? {
          engine: "openrouter",
          openRouterModel: route.engine.model,
          cleanupEnabled: route.cleanupEnabled,
        }
      : { engine: route.engine.provider, cleanupEnabled: route.cleanupEnabled };
  }
  return { engine: route.engine.kind, cleanupEnabled: route.cleanupEnabled };
}

function hydrateSpeechRoute() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    snapshot = raw ? decodeSpeechRoute(JSON.parse(raw)) : DEFAULT_SPEECH_ROUTE;
  } catch {
    snapshot = DEFAULT_SPEECH_ROUTE;
  }
}

function publishSpeechRoute(next: SpeechRoute) {
  snapshot = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(encodeSpeechRoute(next)));
  } catch {
    // The choice still applies until the page closes when storage is blocked.
  }
  for (const listener of listeners) listener();
}

export function speechEngineKey(engine: SpeechEngine): string {
  if (engine.kind !== "cloud") return engine.kind;
  return engine.provider === "openrouter"
    ? `cloud:openrouter:${engine.model}`
    : `cloud:${engine.provider}`;
}

export function getSpeechRoute(): SpeechRoute {
  hydrateSpeechRoute();
  return snapshot;
}

export function subscribeSpeechRoute(listener: () => void): () => void {
  hydrateSpeechRoute();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSpeechRoute(): SpeechRoute {
  return useSyncExternalStore(subscribeSpeechRoute, getSpeechRoute, () => DEFAULT_SPEECH_ROUTE);
}

export function setSpeechEngine(engine: SpeechEngine) {
  if (
    engine.kind === "cloud" &&
    engine.provider === "openrouter" &&
    !isCloudModelId(engine.model)
  ) {
    return;
  }
  const current = getSpeechRoute();
  if (speechEngineKey(current.engine) === speechEngineKey(engine)) return;
  publishSpeechRoute({ ...current, engine });
}

export function setSpeechCleanupEnabled(cleanupEnabled: boolean) {
  const current = getSpeechRoute();
  if (current.cleanupEnabled === cleanupEnabled) return;
  publishSpeechRoute({ ...current, cleanupEnabled });
}

export function resetSpeechRouteForTests() {
  snapshot = DEFAULT_SPEECH_ROUTE;
  hydrated = false;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Already empty in environments without storage.
  }
  for (const listener of listeners) listener();
}
