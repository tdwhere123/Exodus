import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { useEffect, useSyncExternalStore } from "react";

import { usePreparedConnection } from "~/environments/access";

import {
  IDLE_SPEECH_CATALOG,
  speechCatalogController,
  type SpeechCatalogController,
  type SpeechCatalogSnapshot,
} from "./speechCatalog";

function subscribeIdle() {
  return () => {};
}

export function useSpeechCatalog(environmentId: EnvironmentId | null): {
  readonly snapshot: SpeechCatalogSnapshot;
  readonly controller: SpeechCatalogController | null;
} {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const controller = environmentId === null ? null : speechCatalogController(environmentId);
  const snapshot = useSyncExternalStore(
    controller ? controller.subscribe : subscribeIdle,
    controller ? controller.getSnapshot : idleSnapshot,
    controller ? controller.getSnapshot : idleSnapshot,
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds the latest connection and loads the speech catalog once
  useEffect(() => {
    if (!controller) return;
    controller.bind(prepared);
    if (prepared) controller.ensureLoaded();
  }, [controller, prepared]);

  const downloading = snapshot.download !== null;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- polls model download progress until the environment finishes
  useEffect(() => {
    if (!controller || !downloading) return;
    const timer = window.setInterval(() => {
      void controller.refreshModels();
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [controller, downloading]);

  return { snapshot, controller };
}

function idleSnapshot(): SpeechCatalogSnapshot {
  return IDLE_SPEECH_CATALOG;
}
