import {
  DEFAULT_USER_AVATAR_PRESET,
  DEFAULT_USER_PROFILE,
  type UpdateUserProfileInput,
  type UserProfile,
} from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { useEffect, useEffectEvent, useState } from "react";

import { useAtomCommand } from "~/rpc/atomHooks";
import { serverEnvironment } from "~/environments/server";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import type { UserProfilePatch } from "../settingsTypes";

type ProfileRpcResult =
  | { readonly _tag: "Success"; readonly value: UserProfile }
  | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> };
type ProfileReadResult = ProfileRpcResult;
type ProfileUpdateResult = ProfileRpcResult;

export type ProfileSaveOutcome =
  | { readonly ok: true; readonly profile: UserProfile }
  | { readonly ok: false; readonly error: string };

export interface EnvironmentProfileSnapshot {
  readonly environmentId: EnvironmentId;
  readonly loaded: boolean;
  readonly loadError: string | undefined;
  readonly profile: UserProfile;
  readonly status: AutosaveState;
  readonly error: string | undefined;
}

function applyPatchToProfile(base: UserProfile, patch: UserProfilePatch): UserProfile {
  return {
    displayName: patch.displayName !== undefined ? patch.displayName : base.displayName,
    handle: patch.handle !== undefined ? patch.handle : base.handle,
    bio: patch.bio !== undefined ? patch.bio : base.bio,
    avatar:
      patch.avatarUrl === undefined
        ? base.avatar
        : patch.avatarUrl === null
          ? DEFAULT_USER_AVATAR_PRESET
          : patch.avatarUrl,
    preferences: {
      language:
        patch.preferences?.language !== undefined
          ? patch.preferences.language
          : base.preferences.language,
      replyStyle: patch.preferences?.replyStyle ?? base.preferences.replyStyle,
      workingHours:
        patch.preferences?.workingHours !== undefined
          ? patch.preferences.workingHours
          : base.preferences.workingHours,
    },
    updatedAt: base.updatedAt,
  };
}

function mergePatches(current: UserProfilePatch | null, next: UserProfilePatch): UserProfilePatch {
  if (!current) return next;
  return {
    ...current,
    ...next,
    ...(current.preferences || next.preferences
      ? { preferences: { ...current.preferences, ...next.preferences } }
      : {}),
  };
}

export function patchToUpdateInput(patch: UserProfilePatch): UpdateUserProfileInput {
  return {
    ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
    ...(patch.handle !== undefined ? { handle: patch.handle } : {}),
    ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
    ...(patch.avatarUrl !== undefined ? { avatar: patch.avatarUrl } : {}),
    ...(patch.preferences
      ? {
          preferences: {
            ...(patch.preferences.language !== undefined
              ? { language: patch.preferences.language }
              : {}),
            ...(patch.preferences.replyStyle !== undefined
              ? { replyStyle: patch.preferences.replyStyle }
              : {}),
            ...(patch.preferences.workingHours !== undefined
              ? { workingHours: patch.preferences.workingHours }
              : {}),
          },
        }
      : {}),
  };
}

export async function saveUserProfile(input: {
  readonly environmentId: EnvironmentId;
  readonly patch: UserProfilePatch;
  readonly updateProfile: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: UpdateUserProfileInput;
  }) => Promise<ProfileUpdateResult>;
}): Promise<ProfileSaveOutcome> {
  const result = await input.updateProfile({
    environmentId: input.environmentId,
    input: patchToUpdateInput(input.patch),
  });
  if (result._tag === "Success") {
    return { ok: true, profile: result.value };
  }
  const squashed = Cause.squash(result.cause);
  return {
    ok: false,
    error:
      squashed instanceof Error && squashed.message.trim().length > 0
        ? squashed.message
        : m(msg("Could not save profile changes.")),
  };
}

interface EnvEntry {
  loaded: boolean;
  loadInFlight: boolean;
  acknowledged: UserProfile;
  pendingPatch: UserProfilePatch | null;
  inFlightPatch: UserProfilePatch | null;
  revision: number;
  loadError: string | undefined;
  save: ((patch: UserProfilePatch) => Promise<ProfileSaveOutcome>) | undefined;
  status: AutosaveState;
  error: string | undefined;
  listeners: Set<(snap: EnvironmentProfileSnapshot) => void>;
}

export interface ProfileAutosaveRegistry {
  getSnapshot(environmentId: EnvironmentId): EnvironmentProfileSnapshot;
  attach(
    environmentId: EnvironmentId,
    listener: (snap: EnvironmentProfileSnapshot) => void,
    readProfile: (args: {
      readonly environmentId: EnvironmentId;
      readonly input: {};
    }) => Promise<ProfileReadResult>,
  ): () => void;
  enqueuePatch(input: {
    readonly environmentId: EnvironmentId;
    readonly patch: UserProfilePatch;
    readonly save: (patch: UserProfilePatch) => Promise<ProfileSaveOutcome>;
  }): void;
  retryLoad(
    environmentId: EnvironmentId,
    readProfile: (args: {
      readonly environmentId: EnvironmentId;
      readonly input: {};
    }) => Promise<ProfileReadResult>,
  ): void;
  setAcknowledged(environmentId: EnvironmentId, profile: UserProfile): void;
}

export function createProfileAutosaveRegistry(): ProfileAutosaveRegistry {
  const entries = new Map<EnvironmentId, EnvEntry>();

  const getEntry = (environmentId: EnvironmentId): EnvEntry => {
    let entry = entries.get(environmentId);
    if (!entry) {
      entry = {
        loaded: false,
        loadInFlight: false,
        acknowledged: DEFAULT_USER_PROFILE,
        pendingPatch: null,
        inFlightPatch: null,
        revision: 0,
        loadError: undefined,
        save: undefined,
        status: "idle",
        error: undefined,
        listeners: new Set(),
      };
      entries.set(environmentId, entry);
    }
    return entry;
  };

  const toSnapshot = (
    environmentId: EnvironmentId,
    entry: EnvEntry,
  ): EnvironmentProfileSnapshot => ({
    environmentId,
    loaded: entry.loaded,
    loadError: entry.loadError,
    profile: applyPatchToProfile(
      entry.inFlightPatch
        ? applyPatchToProfile(entry.acknowledged, entry.inFlightPatch)
        : entry.acknowledged,
      entry.pendingPatch ?? {},
    ),
    status: entry.status,
    error: entry.error,
  });

  const notify = (environmentId: EnvironmentId, entry: EnvEntry) => {
    const snap = toSnapshot(environmentId, entry);
    for (const listener of entry.listeners) listener(snap);
  };

  const errorMessage = (error: unknown, fallback: string) =>
    error instanceof Error && error.message.trim() ? error.message : fallback;

  const flush = (environmentId: EnvironmentId, entry: EnvEntry) => {
    if (!entry.loaded || entry.inFlightPatch || !entry.pendingPatch || !entry.save) return;
    const patchToWrite = entry.pendingPatch;
    const save = entry.save;
    entry.pendingPatch = null;
    entry.inFlightPatch = patchToWrite;
    entry.status = "saving";
    entry.error = undefined;
    notify(environmentId, entry);

    // Failed writes stay editable and retry only after explicit retry or another edit.
    void (async () => save(patchToWrite))()
      .catch((error: unknown) => ({
        ok: false as const,
        error: errorMessage(error, m(msg("Could not save profile changes."))),
      }))
      .then((outcome) => {
        entry.inFlightPatch = null;
        if (outcome.ok) {
          entry.loaded = true;
          entry.acknowledged = outcome.profile;
          entry.revision++;
          entry.error = undefined;
          entry.status = entry.pendingPatch ? "saving" : "saved";
        } else {
          entry.pendingPatch = mergePatches(patchToWrite, entry.pendingPatch ?? {});
          entry.status = "error";
          entry.error = outcome.error;
        }
        notify(environmentId, entry);
        if (outcome.ok) flush(environmentId, entry);
      });
  };

  const load = (
    environmentId: EnvironmentId,
    entry: EnvEntry,
    readProfile: Parameters<ProfileAutosaveRegistry["attach"]>[2],
  ) => {
    if (entry.loaded || entry.loadInFlight) return;
    const revision = entry.revision;
    entry.loadInFlight = true;
    entry.loadError = undefined;
    notify(environmentId, entry);
    void Promise.resolve()
      .then(() => readProfile({ environmentId, input: {} }))
      .then((res) => {
        entry.loadInFlight = false;
        // A late initial read must never replace a successfully acknowledged write.
        if (entry.revision !== revision) return;
        if (res._tag === "Success") {
          entry.loaded = true;
          entry.acknowledged = res.value;
          entry.loadError = undefined;
          notify(environmentId, entry);
          flush(environmentId, entry);
        } else {
          entry.loadError = errorMessage(
            Cause.squash(res.cause),
            m(msg("Could not reach the host environment.")),
          );
          notify(environmentId, entry);
        }
      })
      .catch((error: unknown) => {
        entry.loadInFlight = false;
        if (entry.revision !== revision) return;
        entry.loadError = errorMessage(error, m(msg("Could not reach the host environment.")));
        notify(environmentId, entry);
      });
  };

  return {
    getSnapshot(environmentId) {
      return toSnapshot(environmentId, getEntry(environmentId));
    },
    setAcknowledged(environmentId, profile) {
      const entry = getEntry(environmentId);
      entry.loaded = true;
      entry.acknowledged = profile;
      entry.revision++;
      entry.loadError = undefined;
      entry.status = entry.inFlightPatch || entry.pendingPatch ? "saving" : "saved";
      entry.error = undefined;
      notify(environmentId, entry);
      flush(environmentId, entry);
    },
    attach(environmentId, listener, readProfile) {
      const entry = getEntry(environmentId);
      entry.listeners.add(listener);
      listener(toSnapshot(environmentId, entry));
      load(environmentId, entry, readProfile);
      return () => {
        entry.listeners.delete(listener);
      };
    },
    retryLoad(environmentId, readProfile) {
      load(environmentId, getEntry(environmentId), readProfile);
    },
    enqueuePatch({ environmentId, patch, save }) {
      const entry = getEntry(environmentId);
      entry.pendingPatch = mergePatches(entry.pendingPatch, patch);
      entry.save = save;
      notify(environmentId, entry);
      flush(environmentId, entry);
    },
  };
}

export const defaultProfileAutosaveRegistry: ProfileAutosaveRegistry =
  createProfileAutosaveRegistry();

export function useUserProfile(environmentId: EnvironmentId | null): {
  readonly loaded: boolean;
  readonly error: string | undefined;
  readonly retry: () => void;
  readonly profile: UserProfile;
} {
  const readProfile = useAtomCommand(serverEnvironment.getUserProfile, { reportFailure: false });
  const [snap, setSnap] = useState<EnvironmentProfileSnapshot | null>(() =>
    environmentId ? defaultProfileAutosaveRegistry.getSnapshot(environmentId) : null,
  );
  const attach = useEffectEvent((id: EnvironmentId) =>
    defaultProfileAutosaveRegistry.attach(id, setSnap, readProfile),
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Observe active host user profile.
  useEffect(() => (environmentId ? attach(environmentId) : undefined), [environmentId]);

  if (!environmentId || snap?.environmentId !== environmentId) {
    return { loaded: false, error: undefined, retry: () => {}, profile: DEFAULT_USER_PROFILE };
  }
  return {
    loaded: snap.loaded,
    error: snap.loadError,
    retry: () => defaultProfileAutosaveRegistry.retryLoad(environmentId, readProfile),
    profile: snap.profile,
  };
}

export function useWorkspaceAvatarUrl(environmentId: EnvironmentId | null): string | undefined {
  const { profile } = useUserProfile(environmentId);
  return environmentId ? profile.avatar || DEFAULT_USER_AVATAR_PRESET : undefined;
}

export function useUserProfileController(opts: { readonly resolvedEnvId: EnvironmentId | null }) {
  const { resolvedEnvId } = opts;
  const readProfile = useAtomCommand(serverEnvironment.getUserProfile, { reportFailure: false });
  const updateProfile = useAtomCommand(serverEnvironment.updateUserProfile, {
    reportFailure: false,
  });
  const [trackedEnvId, setTrackedEnvId] = useState(resolvedEnvId);
  const [localProfile, setLocalProfile] = useState<UserProfile>(DEFAULT_USER_PROFILE);
  const [snap, setSnap] = useState<EnvironmentProfileSnapshot | null>(() =>
    resolvedEnvId ? defaultProfileAutosaveRegistry.getSnapshot(resolvedEnvId) : null,
  );
  // The header status is shared: profile saves arrive through the registry snapshot,
  // every other settings write reports through statusCallbacks.
  const [localStatus, setLocalStatus] = useState<{
    readonly status: AutosaveState;
    readonly error: string | undefined;
  }>(() => {
    const initial = resolvedEnvId
      ? defaultProfileAutosaveRegistry.getSnapshot(resolvedEnvId)
      : null;
    return { status: initial?.status ?? "idle", error: initial?.error };
  });

  if (trackedEnvId !== resolvedEnvId) {
    const next = resolvedEnvId ? defaultProfileAutosaveRegistry.getSnapshot(resolvedEnvId) : null;
    setTrackedEnvId(resolvedEnvId);
    setSnap(next);
    setLocalStatus({ status: next?.status ?? "idle", error: next?.error });
  }

  const onEnvMount = useEffectEvent((envId: EnvironmentId | null) => {
    if (!envId) return () => {};
    let hydrated = false;
    let lastStatus: AutosaveState | null = null;
    return defaultProfileAutosaveRegistry.attach(
      envId,
      (next) => {
        setSnap(next);
        // A snapshot that merely re-announces idle must not erase a status
        // reported by another settings write.
        const keep = !hydrated || next.status !== "idle" || lastStatus !== "idle";
        if (keep) setLocalStatus({ status: next.status, error: next.error });
        hydrated = true;
        lastStatus = next.status;
      },
      readProfile,
    );
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Subscribe to independent host user profile store.
  useEffect(() => onEnvMount(resolvedEnvId), [resolvedEnvId]);

  const userProfile =
    resolvedEnvId && snap?.environmentId === resolvedEnvId ? snap.profile : localProfile;
  const autosaveStatus: AutosaveState = localStatus.status;
  const autosaveError: string | undefined = localStatus.error;

  const statusCallbacks = {
    markSaved: () => setLocalStatus({ status: "saved", error: undefined }),
    markError: (error: string) => setLocalStatus({ status: "error", error }),
    setSaving: () => setLocalStatus({ status: "saving", error: undefined }),
  };

  return {
    userProfile,
    profileLoaded: !resolvedEnvId || (snap?.environmentId === resolvedEnvId && snap.loaded),
    profileLoadError: snap?.environmentId === resolvedEnvId ? snap.loadError : undefined,
    profileSaveError:
      snap?.environmentId === resolvedEnvId && snap.status === "error" ? snap.error : undefined,
    retryProfileLoad: () => {
      if (resolvedEnvId) defaultProfileAutosaveRegistry.retryLoad(resolvedEnvId, readProfile);
    },
    autosaveStatus,
    autosaveError,
    statusCallbacks,
    handleUpdateProfile: (patch: UserProfilePatch) => {
      if (!resolvedEnvId) {
        setLocalProfile((current) => applyPatchToProfile(current, patch));
        setLocalStatus({ status: "saved", error: undefined });
        return;
      }
      defaultProfileAutosaveRegistry.enqueuePatch({
        environmentId: resolvedEnvId,
        patch,
        save: (queuedPatch) =>
          saveUserProfile({
            environmentId: resolvedEnvId,
            patch: queuedPatch,
            updateProfile,
          }),
      });
    },
  };
}
