import { runAtomCommand } from "@exodus/client-runtime/transport/rpc";
import { AuthPreviewOperateScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ClientSettings } from "@exodus/contracts/host/settings";
import * as Equal from "effect/Equal";
import { Atom } from "effect/reactivity";

import {
  getClientSettings,
  getClientSettingsHydratedSnapshot,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "./clientSettings";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "../environments";
import { previewEnvironment } from "../workspace/collaboration";
import { environmentSession, sessionHasScope } from "../access";

interface ProfileReport {
  readonly profiles: ClientSettings["browserProfiles"];
  readonly defaultProfileId: ClientSettings["browserDefaultProfileId"];
  readonly recordingFrameRate: ClientSettings["browserRecordingFrameRate"];
}

/** Server-browser environments this client may operate, keyed by established RPC session. */
const reportTargetsAtom = Atom.make((get) => {
  const targets = new Map<EnvironmentId, number>();
  for (const [environmentId, config] of get(environmentPresentations.serverConfigsAtom)) {
    if (!config.environment.capabilities.serverBrowser) continue;
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (!sessionHasScope(session, AuthPreviewOperateScope)) continue;
    const generation = get(environmentCatalog.sessionGenerationAtom(environmentId));
    if (generation > 0) targets.set(environmentId, generation);
  }
  return targets;
}).pipe(Atom.withLabel("browser-profile-report-targets"));

/**
 * Keeps every operable server browser on this client's profiles. An environment is reported
 * again on a new connection, when it becomes operable, or when the profile settings change.
 */
export function startBrowserProfileReporting(): () => void {
  const reported = new Map<EnvironmentId, { generation: number; input: ProfileReport }>();
  const report = () => {
    if (!getClientSettingsHydratedSnapshot()) return;
    const settings = getClientSettings();
    const input: ProfileReport = {
      profiles: settings.browserProfiles,
      defaultProfileId: settings.browserDefaultProfileId,
      recordingFrameRate: settings.browserRecordingFrameRate,
    };
    const targets = appAtomRegistry.get(reportTargetsAtom);
    for (const environmentId of reported.keys()) {
      if (!targets.has(environmentId)) reported.delete(environmentId);
    }
    for (const [environmentId, generation] of targets) {
      const last = reported.get(environmentId);
      if (last?.generation === generation && Equal.equals(last.input, input)) continue;
      const attempt = { generation, input };
      reported.set(environmentId, attempt);
      void runAtomCommand(
        appAtomRegistry,
        previewEnvironment.reportProfiles,
        { environmentId, input },
        { reportFailure: false },
      ).then((result) => {
        // Retry on the next normal notification, never in a loop or for a superseded send.
        if (result._tag === "Failure" && reported.get(environmentId) === attempt) {
          reported.delete(environmentId);
        }
      });
    }
  };
  const unsubscribes = [
    appAtomRegistry.subscribe(reportTargetsAtom, report),
    subscribeClientSettings(report),
    subscribeClientSettingsHydration(report),
  ];
  report();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
    reported.clear();
  };
}
