import { Persona } from "@exodus/client-runtime/bot";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import type { PersonaCurrentQueryResponse, PersonaDocumentView } from "@exodus/contracts/bot";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { newExodusRequestId } from "~/environments/exodus";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import type { UserProfilePatch } from "../settingsTypes";
import { serializeAboutMePersonaDocument } from "./settingsProjection";
import {
  buildLocalAboutMeDoc,
  type SettingsDispatchCommand,
} from "./controllers/useSettingsActions";

export type ProfileSaveOutcome =
  | {
      readonly kind: "saved";
      readonly doc: PersonaDocumentView;
      readonly refreshWarning?: string;
    }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly refreshedDoc?: PersonaDocumentView;
    };

export interface ProfileSaveInput {
  readonly environmentId: EnvironmentId;
  readonly currentDoc: PersonaDocumentView | null;
  readonly serialized: string;
}

export type SaveProfileFn = (input: ProfileSaveInput) => Promise<ProfileSaveOutcome>;

export interface ProfileSerializationDefaults {
  readonly displayName: string;
  readonly handle: string;
  readonly language: string;
}

export interface EnvironmentAutosaveSnapshot {
  readonly environmentId: EnvironmentId;
  readonly acknowledgedDoc: PersonaDocumentView | null;
  readonly effectiveDraftContent: string | null;
  readonly status: AutosaveState;
  readonly error: string | undefined;
}

export type ProfileAutosaveUiListener = (snapshot: EnvironmentAutosaveSnapshot) => void;

export interface ProfileAutosaveRegistry {
  readonly attach: (
    environmentId: EnvironmentId,
    listener: ProfileAutosaveUiListener,
  ) => () => void;
  readonly getSnapshot: (environmentId: EnvironmentId) => EnvironmentAutosaveSnapshot;
  readonly applyLoadedDocument: (environmentId: EnvironmentId, doc: PersonaDocumentView) => boolean;
  readonly enqueuePatch: (input: {
    readonly environmentId: EnvironmentId;
    readonly patch: UserProfilePatch;
    readonly defaults: ProfileSerializationDefaults;
    readonly saveProfile: SaveProfileFn;
  }) => void;
}

function formatProfileWriteErrorTag(tag: string): string {
  switch (tag) {
    case "version_conflict":
      return m(msg("Profile changed elsewhere. Reopen Settings to reload the latest version."));
    case "permission_denied":
      return m(msg("This session lacks permission to edit your profile."));
    case "PersonaDocumentTooLargeError":
      return m(msg("Profile bio is too large to save."));
    case "PersonaIntegrityError":
      return m(msg("Profile failed integrity verification."));
    default:
      return m(msg("Could not save profile changes."));
  }
}

function hasStrictlyNewerRevision(
  currentDoc: PersonaDocumentView | null,
  refreshedDoc: PersonaDocumentView,
): boolean {
  if (refreshedDoc.revision === null) return false;
  return currentDoc?.revision == null || refreshedDoc.revision > currentDoc.revision;
}

async function resolveProfileConflictOutcome(input: {
  readonly environmentId: EnvironmentId;
  readonly currentDoc: PersonaDocumentView | null;
  readonly readPersonaCurrent: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly selector: { readonly kind: "about_me" } };
  }) => Promise<AtomCommandResult<PersonaCurrentQueryResponse, unknown>>;
}): Promise<Extract<ProfileSaveOutcome, { readonly kind: "error" }>> {
  try {
    const refreshed = await input.readPersonaCurrent({
      environmentId: input.environmentId,
      input: { selector: { kind: "about_me" } },
    });
    if (
      refreshed._tag === "Success" &&
      "selector" in refreshed.value &&
      hasStrictlyNewerRevision(input.currentDoc, refreshed.value)
    ) {
      return {
        kind: "error",
        message: m(
          msg("Profile changed elsewhere. Edit again to save against the latest version."),
        ),
        refreshedDoc: refreshed.value,
      };
    }
  } catch {
    // Fall back to explicit reload guidance when the latest document cannot be read.
  }
  return {
    kind: "error",
    message: m(msg("Profile changed elsewhere. Reopen Settings to reload the latest version.")),
  };
}

export async function saveAboutMeProfile(input: {
  readonly environmentId: EnvironmentId;
  readonly currentDoc: PersonaDocumentView | null;
  readonly serialized: string;
  readonly dispatchCommand: SettingsDispatchCommand;
  readonly readPersonaCurrent: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly selector: { readonly kind: "about_me" } };
  }) => Promise<AtomCommandResult<PersonaCurrentQueryResponse, unknown>>;
}): Promise<ProfileSaveOutcome> {
  const envelope = Persona.makeEditAboutMeEnvelope({
    requestId: newExodusRequestId(),
    expectedRevision: input.currentDoc?.revision ?? null,
    content: input.serialized,
  });

  let result: AtomCommandResult<
    Awaited<ReturnType<SettingsDispatchCommand>> extends AtomCommandResult<infer A, unknown>
      ? A
      : never,
    unknown
  >;
  try {
    result = await input.dispatchCommand(input.environmentId, envelope);
  } catch (error) {
    return {
      kind: "error",
      message: error instanceof Error ? error.message : m(msg("Could not save profile changes.")),
    };
  }

  if (result._tag === "Failure") {
    const squashed = Cause.squash(result.cause);
    return {
      kind: "error",
      message:
        squashed instanceof Error ? squashed.message : m(msg("Could not save profile changes.")),
    };
  }

  const receipt = result.value;
  if (receipt.outcome.kind !== "success") {
    if (receipt.outcome.error._tag === "version_conflict") {
      return resolveProfileConflictOutcome(input);
    }
    return {
      kind: "error",
      message: formatProfileWriteErrorTag(receipt.outcome.error._tag),
    };
  }

  if (
    receipt.command === "persona.about_me.edit" &&
    Persona.isPersonaWriteConflict(receipt.outcome.value)
  ) {
    return resolveProfileConflictOutcome(input);
  }

  const committedRevision =
    receipt.command === "persona.about_me.edit" && receipt.outcome.value.kind === "committed"
      ? receipt.outcome.value.revision
      : (input.currentDoc?.revision ?? null);
  const fallbackCommittedDoc: PersonaDocumentView = {
    ...buildLocalAboutMeDoc(input.currentDoc, input.serialized),
    revision: committedRevision,
  };

  try {
    const refreshed = await input.readPersonaCurrent({
      environmentId: input.environmentId,
      input: { selector: { kind: "about_me" } },
    });
    if (refreshed._tag === "Success" && "selector" in refreshed.value) {
      // Never regress a newly committed revision if the post-write read returns stale state.
      if (
        committedRevision === null ||
        (refreshed.value.revision !== null && refreshed.value.revision >= committedRevision)
      ) {
        return { kind: "saved", doc: refreshed.value };
      }
      return {
        kind: "saved",
        doc: fallbackCommittedDoc,
        refreshWarning: m(msg("Saved, but could not refresh the latest profile from host.")),
      };
    }
  } catch {
    // Write committed on host; report saved with refresh warning below.
  }

  return {
    kind: "saved",
    doc: fallbackCommittedDoc,
    refreshWarning: m(msg("Saved, but could not refresh the latest profile from host.")),
  };
}

export function shouldAcceptLoadedAboutMeDoc(
  currentDoc: PersonaDocumentView | null,
  loadedDoc: PersonaDocumentView,
): boolean {
  if (currentDoc === null) return true;
  return (loadedDoc.revision ?? 0) > (currentDoc.revision ?? 0);
}

interface EnvironmentAutosaveSlot {
  acknowledgedDoc: PersonaDocumentView | null;
  inFlight: boolean;
  inFlightPatch: UserProfilePatch | null;
  inFlightDefaults: ProfileSerializationDefaults | null;
  pendingPatch: UserProfilePatch | null;
  pendingDefaults: ProfileSerializationDefaults | null;
  latestSaveProfile: SaveProfileFn | null;
  status: AutosaveState;
  error: string | undefined;
  readonly listeners: Set<ProfileAutosaveUiListener>;
}

function createEmptyEnvironmentSlot(): EnvironmentAutosaveSlot {
  return {
    acknowledgedDoc: null,
    inFlight: false,
    inFlightPatch: null,
    inFlightDefaults: null,
    pendingPatch: null,
    pendingDefaults: null,
    latestSaveProfile: null,
    status: "idle",
    error: undefined,
    listeners: new Set(),
  };
}

function mergeUserProfilePatches(
  base: UserProfilePatch | null,
  incoming: UserProfilePatch,
): UserProfilePatch {
  if (!base) {
    return {
      ...incoming,
      ...(incoming.preferences !== undefined ? { preferences: { ...incoming.preferences } } : {}),
    };
  }
  const mergedPreferences =
    base.preferences !== undefined || incoming.preferences !== undefined
      ? { ...base.preferences, ...incoming.preferences }
      : undefined;
  return {
    ...base,
    ...incoming,
    ...(mergedPreferences !== undefined ? { preferences: mergedPreferences } : {}),
  };
}

function mergeOptionalPatches(
  first: UserProfilePatch | null,
  second: UserProfilePatch | null,
): UserProfilePatch | null {
  if (first === null) return second;
  if (second === null) return first;
  return mergeUserProfilePatches(first, second);
}

function computeEffectiveDraftContent(slot: EnvironmentAutosaveSlot): string | null {
  const combinedPatch = mergeOptionalPatches(slot.inFlightPatch, slot.pendingPatch);
  if (!combinedPatch) {
    return null;
  }
  const defaults = slot.pendingDefaults ?? slot.inFlightDefaults ?? undefined;
  return serializeAboutMePersonaDocument(slot.acknowledgedDoc, combinedPatch, defaults);
}

function buildSlotSnapshot(
  environmentId: EnvironmentId,
  slot: EnvironmentAutosaveSlot,
): EnvironmentAutosaveSnapshot {
  return {
    environmentId,
    acknowledgedDoc: slot.acknowledgedDoc,
    effectiveDraftContent: computeEffectiveDraftContent(slot),
    status: slot.status,
    error: slot.error,
  };
}

function notifySlotListeners(environmentId: EnvironmentId, slot: EnvironmentAutosaveSlot) {
  if (slot.listeners.size === 0) return;
  const snapshot = buildSlotSnapshot(environmentId, slot);
  for (const listener of slot.listeners) {
    listener(snapshot);
  }
}

function shouldAcceptCommittedDoc(
  currentDoc: PersonaDocumentView | null,
  committedDoc: PersonaDocumentView,
): boolean {
  if (shouldAcceptLoadedAboutMeDoc(currentDoc, committedDoc)) return true;
  return currentDoc !== null && currentDoc.revision === null && committedDoc.revision === null;
}

/**
 * Persistent environment-scoped autosave registry that keeps at most one RPC
 * in flight per environment, survives overlay unmount and environment switches,
 * and serializes queued field patches onto the newly acknowledged document.
 */
export function createProfileAutosaveRegistry(): ProfileAutosaveRegistry {
  const envSlots = new Map<EnvironmentId, EnvironmentAutosaveSlot>();

  const getOrCreateSlot = (environmentId: EnvironmentId): EnvironmentAutosaveSlot => {
    let slot = envSlots.get(environmentId);
    if (!slot) {
      slot = createEmptyEnvironmentSlot();
      envSlots.set(environmentId, slot);
    }
    return slot;
  };

  const handleSettlement = (
    environmentId: EnvironmentId,
    slot: EnvironmentAutosaveSlot,
    outcome: ProfileSaveOutcome,
  ) => {
    if (outcome.kind === "error") {
      if (
        outcome.refreshedDoc &&
        shouldAcceptLoadedAboutMeDoc(slot.acknowledgedDoc, outcome.refreshedDoc)
      ) {
        slot.acknowledgedDoc = outcome.refreshedDoc;
      }
      slot.inFlight = false;
      slot.pendingPatch = mergeOptionalPatches(slot.inFlightPatch, slot.pendingPatch);
      slot.pendingDefaults = slot.pendingDefaults ?? slot.inFlightDefaults;
      slot.inFlightPatch = null;
      slot.inFlightDefaults = null;
      slot.status = "error";
      slot.error = outcome.message;
      notifySlotListeners(environmentId, slot);
      return;
    }

    if (shouldAcceptCommittedDoc(slot.acknowledgedDoc, outcome.doc)) {
      slot.acknowledgedDoc = outcome.doc;
    }

    slot.inFlight = false;
    slot.inFlightPatch = null;
    slot.inFlightDefaults = null;

    if (slot.pendingPatch !== null && dispatchPendingWrite(environmentId, slot)) {
      return;
    }

    slot.pendingDefaults = null;
    slot.status = "saved";
    slot.error = outcome.refreshWarning;
    notifySlotListeners(environmentId, slot);
  };

  const dispatchPendingWrite = (
    environmentId: EnvironmentId,
    slot: EnvironmentAutosaveSlot,
  ): boolean => {
    const patchToSend = slot.pendingPatch;
    const saveProfile = slot.latestSaveProfile;
    if (!patchToSend || !saveProfile) {
      return false;
    }

    const defaults = slot.pendingDefaults ?? slot.inFlightDefaults ?? undefined;
    slot.inFlight = true;
    slot.inFlightPatch = patchToSend;
    slot.inFlightDefaults = defaults ?? null;
    slot.pendingPatch = null;
    slot.status = "saving";
    slot.error = undefined;

    const expectedDoc = slot.acknowledgedDoc;
    const serialized = serializeAboutMePersonaDocument(expectedDoc, patchToSend, defaults);
    notifySlotListeners(environmentId, slot);

    let savePromise: Promise<ProfileSaveOutcome>;
    try {
      savePromise = saveProfile({
        environmentId,
        currentDoc: expectedDoc,
        serialized,
      });
    } catch (error) {
      handleSettlement(environmentId, slot, {
        kind: "error",
        message: error instanceof Error ? error.message : m(msg("Could not save profile changes.")),
      });
      return true;
    }

    void savePromise.then(
      (outcome) => handleSettlement(environmentId, slot, outcome),
      (error) =>
        handleSettlement(environmentId, slot, {
          kind: "error",
          message:
            error instanceof Error ? error.message : m(msg("Could not save profile changes.")),
        }),
    );
    return true;
  };

  return {
    attach: (environmentId, listener) => {
      const slot = getOrCreateSlot(environmentId);
      slot.listeners.add(listener);
      listener(buildSlotSnapshot(environmentId, slot));
      let detached = false;
      return () => {
        if (detached) return;
        detached = true;
        slot.listeners.delete(listener);
      };
    },

    getSnapshot: (environmentId) => {
      const slot = envSlots.get(environmentId);
      if (!slot) {
        return {
          environmentId,
          acknowledgedDoc: null,
          effectiveDraftContent: null,
          status: "idle",
          error: undefined,
        };
      }
      return buildSlotSnapshot(environmentId, slot);
    },

    applyLoadedDocument: (environmentId, doc) => {
      const slot = getOrCreateSlot(environmentId);
      if (!shouldAcceptLoadedAboutMeDoc(slot.acknowledgedDoc, doc)) {
        return false;
      }
      slot.acknowledgedDoc = doc;
      notifySlotListeners(environmentId, slot);
      return true;
    },

    enqueuePatch: ({ environmentId, patch, defaults, saveProfile }) => {
      const slot = getOrCreateSlot(environmentId);
      slot.pendingPatch = mergeUserProfilePatches(slot.pendingPatch, patch);
      slot.pendingDefaults = defaults;
      slot.latestSaveProfile = saveProfile;
      slot.status = "saving";
      slot.error = undefined;

      if (slot.inFlight) {
        notifySlotListeners(environmentId, slot);
        return;
      }

      dispatchPendingWrite(environmentId, slot);
    },
  };
}

export const defaultProfileAutosaveRegistry: ProfileAutosaveRegistry =
  createProfileAutosaveRegistry();
