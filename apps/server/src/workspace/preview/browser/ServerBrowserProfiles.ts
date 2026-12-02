// @effect-diagnostics nodeBuiltinImport:off - Profile catalog paths use Node path for stateDir joins.
import {
  BrowserProfile,
  BrowserProfileId,
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  findBrowserProfile,
  isBuiltInBrowserProfileId,
  resolveBrowserProfiles,
  PreviewClearProfileError,
  type PreviewReportProfilesInput,
} from "@exodus/contracts/workspace";
import { writeFileStringAtomically } from "@exodus/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as NodePath from "node:path";

import * as ServerBrowserPage from "./ServerBrowserPage.ts";
import type { ProfileReporter } from "./host/ServerBrowserTab.ts";
import type { ServerBrowserRuntime } from "./host/ServerBrowserRuntime.ts";

const SavedProfilesJson = Schema.fromJsonString(
  Schema.Struct({ profiles: Schema.Array(BrowserProfile), defaultProfileId: BrowserProfileId }),
);
const decodeSavedProfiles = Schema.decodeUnknownEffect(SavedProfilesJson);
const encodeSavedProfiles = Schema.encodeSync(SavedProfilesJson);

export const installProfiles: (
  rt: ServerBrowserRuntime,
) => Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> = Effect.fn("installProfiles")(
  function* (rt: ServerBrowserRuntime) {
    const config = rt.config;
    const contexts = rt.contexts;

    const resolveReportedProfiles = (input: PreviewReportProfilesInput) => {
      const profiles = resolveBrowserProfiles(input.profiles);
      return {
        profiles,
        defaultProfileId:
          findBrowserProfile(profiles, input.defaultProfileId)?.id ?? DEFAULT_BROWSER_PROFILE_ID,
      };
    };

    // Clients report profiles only when they connect, so the catalog at the last report is
    // kept on disk for agents and scheduled tasks that open a profile after a restart.
    const savedProfilesPath = NodePath.join(
      config.stateDir,
      "server-browser",
      "reported-profiles.json",
    );
    const fileServices = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const saveProfilesLock = yield* Semaphore.make(1);
    let savedProfiles = yield* (yield* FileSystem.FileSystem)
      .readFileString(savedProfilesPath)
      .pipe(
        Effect.tapError((cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.void
            : Effect.logWarning("failed to read saved browser profiles", {
                path: savedProfilesPath,
                cause,
              }),
        ),
        Effect.orElseSucceed(() => ""),
      );
    const reportsByClient = new Map<number, PreviewReportProfilesInput>();
    let nextClient = 0;
    let reportedProfiles: {
      readonly profiles: ReadonlyArray<BrowserProfile>;
      readonly defaultProfileId: string;
    } | null = yield* decodeSavedProfiles(savedProfiles).pipe(
      Effect.map(resolveReportedProfiles),
      Effect.tapError((cause) =>
        savedProfiles === ""
          ? Effect.void
          : Effect.logWarning("ignoring invalid saved browser profiles", {
              path: savedProfilesPath,
              cause,
            }),
      ),
      Effect.orElseSucceed(() => null),
    );
    // Only reports change what is saved, so the order clients disconnect in at shutdown,
    // even while a save waits for the lock, cannot shrink the saved catalog.
    let catalogToSave = reportedProfiles;
    // Agent recordings encode here, so they need the client's Browser recording frame rate. The
    // last report outlives the client, which lets agents record while no client is connected.

    // Each client reports only the profiles in its own settings, so the catalog is
    // their union while they stay connected. The last catalog stays usable after
    // every client disconnects, as a single report did before.
    const rebuildReportedProfiles = () => {
      const byId = new Map<string, BrowserProfile>();
      let latest: PreviewReportProfilesInput | undefined;
      for (const report of reportsByClient.values()) {
        for (const profile of report.profiles) byId.set(profile.id, profile);
        latest = report;
      }
      if (latest === undefined) return;
      reportedProfiles = resolveReportedProfiles({
        profiles: [...byId.values()],
        defaultProfileId: latest.defaultProfileId,
      });
    };

    const saveReportedProfiles = Effect.fn("ServerBrowser.saveReportedProfiles")(function* () {
      if (catalogToSave === null) return;
      const contents = encodeSavedProfiles({
        profiles: catalogToSave.profiles.filter(
          (profile) => !isBuiltInBrowserProfileId(profile.id),
        ),
        defaultProfileId: catalogToSave.defaultProfileId,
      });
      if (contents === savedProfiles) return;
      yield* writeFileStringAtomically({ filePath: savedProfilesPath, contents }).pipe(
        Effect.provideContext(fileServices),
        Effect.tap(() =>
          Effect.sync(() => {
            savedProfiles = contents;
          }),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("failed to save reported browser profiles", { cause }),
        ),
      );
    }, saveProfilesLock.withPermits(1));

    const profileReporter: ServerBrowserRuntime["profileReporter"] = Effect.acquireRelease(
      Effect.sync(() => nextClient++),
      (client) =>
        Effect.sync(() => {
          reportsByClient.delete(client);
          rebuildReportedProfiles();
        }),
    ).pipe(
      Effect.map(
        (client): ProfileReporter =>
          (input) =>
            Effect.sync(() => {
              if (input.recordingFrameRate !== undefined)
                rt.recordingFrameRate = input.recordingFrameRate;
              reportsByClient.delete(client);
              reportsByClient.set(client, input);
              rebuildReportedProfiles();
              catalogToSave = reportedProfiles;
            }).pipe(
              Effect.andThen(saveReportedProfiles),
              // A disconnect, even while an earlier save holds the lock, must not drop this
              // report's save or leave the saved-content cache stale.
              Effect.uninterruptible,
            ),
      ),
    );

    const profileStatus = () => {
      const profiles = reportedProfiles?.profiles ?? BUILT_IN_BROWSER_PROFILES;
      return {
        profiles: profiles.map((profile) => ({
          id: profile.id,
          name: profile.name,
          ...(profile.kind === "incognito" ? { incognito: true } : {}),
        })),
        ...(reportedProfiles ? { defaultProfileId: reportedProfiles.defaultProfileId } : {}),
      };
    };

    const resolveOpenProfile = (requested: string | undefined): string | undefined => {
      if (requested === undefined) return reportedProfiles?.defaultProfileId;
      const profiles = reportedProfiles?.profiles ?? BUILT_IN_BROWSER_PROFILES;
      const wanted = requested.toLowerCase();
      const match =
        findBrowserProfile(profiles, requested) ??
        profiles.find((profile) => profile.name.toLowerCase() === wanted);
      if (match) return match.id;
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationUnknownProfileError",
        message: `No browser profile is named "${requested}". Use one of: ${profiles
          .map((profile) => `${profile.name} (id ${profile.id})`)
          .join(", ")}.`,
      });
    };

    const clearProfile = (profileId: string) =>
      Effect.tryPromise({
        try: () => contexts.clearProfile(profileId),
        catch: (cause) => new PreviewClearProfileError({ profileId, cause }),
      });

    rt.profileReporter = profileReporter;
    rt.profileStatus = profileStatus;
    rt.resolveOpenProfile = resolveOpenProfile;
    rt.clearProfile = clearProfile;
  },
);
