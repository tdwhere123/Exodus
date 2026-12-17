import { Persona } from "@exodus/client-runtime/bot";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import type { PersonaCurrentQueryResponse, PersonaDocumentView } from "@exodus/contracts/bot";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { exodusStreams, newExodusRequestId } from "~/environments/exodus";
import { m } from "~/i18n/messages";
import { useAtomCommand } from "~/rpc/atomHooks";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import type { UserProfilePatch } from "../settingsTypes";
import type { SettingsDispatchCommand } from "./controllers/useSettingsActions";
import { parseAboutMePersonaDocument, serializeAboutMePersonaDocument } from "./settingsProjection";

export type ProfileSaveOutcome =
  | { readonly kind: "saved"; readonly doc: PersonaDocumentView; readonly refreshWarning?: string }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly refreshedDoc?: PersonaDocumentView;
    };

interface ProfileSaveInput {
  readonly environmentId: EnvironmentId;
  readonly currentDoc: PersonaDocumentView | null;
  readonly serialized: string;
}
type SaveProfileFn = (input: ProfileSaveInput) => Promise<ProfileSaveOutcome>;

interface ProfileSerializationDefaults {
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
type ProfileAutosaveUiListener = (snapshot: EnvironmentAutosaveSnapshot) => void;

interface ProfileAutosaveRegistry {
  readonly attach: (
    environmentId: EnvironmentId,
    listener: ProfileAutosaveUiListener,
    readCurrent?: ReadPersonaFn,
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

const ERR_MSGS: Record<string, string> = {
  version_conflict: msg("Profile changed elsewhere. Reopen Settings to reload the latest version."),
  permission_denied: msg("This session lacks permission to edit your profile."),
  PersonaDocumentTooLargeError: msg("Profile bio is too large to save."),
  PersonaIntegrityError: msg("Profile failed integrity verification."),
};
const tagErr = (tag: string) => m(ERR_MSGS[tag] ?? msg("Could not save profile changes."));
const isNewer = (cur: PersonaDocumentView | null, next: PersonaDocumentView) =>
  next.revision !== null && (cur?.revision == null || next.revision > cur.revision);
const errMsg = (e: unknown) =>
  e instanceof Error ? e.message : m(msg("Could not save profile changes."));

type ReadPersonaFn = (
  args: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly selector: { readonly kind: "about_me" } };
  },
  options?: { signal: AbortSignal },
) => Promise<AtomCommandResult<PersonaCurrentQueryResponse, unknown>>;

async function readLatest(readCurrent: ReadPersonaFn, environmentId: EnvironmentId) {
  try {
    const res = await readCurrent({ environmentId, input: { selector: { kind: "about_me" } } });
    return res._tag === "Success" && "selector" in res.value ? res.value : null;
  } catch {
    return null;
  }
}

async function resolveConflict(input: {
  environmentId: EnvironmentId;
  currentDoc: PersonaDocumentView | null;
  readPersonaCurrent: ReadPersonaFn;
}): Promise<Extract<ProfileSaveOutcome, { readonly kind: "error" }>> {
  const latest = await readLatest(input.readPersonaCurrent, input.environmentId);
  if (latest && isNewer(input.currentDoc, latest)) {
    return {
      kind: "error",
      message: m(msg("Profile changed elsewhere. Edit again to save against the latest version.")),
      refreshedDoc: latest,
    };
  }
  return { kind: "error", message: tagErr("version_conflict") };
}

const buildLocalAboutMeDoc = (
  current: PersonaDocumentView | null | undefined,
  content: string,
): PersonaDocumentView => ({
  ...(current ?? Persona.emptyPersonaDocument({ kind: "about_me" })),
  content,
  updatedAt: new Date().toISOString(),
});

export async function saveAboutMeProfile(input: {
  readonly environmentId: EnvironmentId;
  readonly currentDoc: PersonaDocumentView | null;
  readonly serialized: string;
  readonly dispatchCommand: SettingsDispatchCommand;
  readonly readPersonaCurrent: ReadPersonaFn;
}): Promise<ProfileSaveOutcome> {
  const envelope = Persona.makeEditAboutMeEnvelope({
    requestId: newExodusRequestId(),
    expectedRevision: input.currentDoc?.revision ?? null,
    content: input.serialized,
  });
  let res: Awaited<ReturnType<SettingsDispatchCommand>>;
  try {
    res = await input.dispatchCommand(input.environmentId, envelope);
  } catch (err) {
    return { kind: "error", message: errMsg(err) };
  }
  if (res._tag === "Failure") return { kind: "error", message: errMsg(Cause.squash(res.cause)) };
  const rec = res.value;
  if (rec.outcome.kind !== "success") {
    return rec.outcome.error._tag === "version_conflict"
      ? resolveConflict(input)
      : { kind: "error", message: tagErr(rec.outcome.error._tag) };
  }
  if (rec.command === "persona.about_me.edit" && Persona.isPersonaWriteConflict(rec.outcome.value))
    return resolveConflict(input);

  const rev =
    rec.command === "persona.about_me.edit" && rec.outcome.value.kind === "committed"
      ? rec.outcome.value.revision
      : (input.currentDoc?.revision ?? null);
  const refreshed = await readLatest(input.readPersonaCurrent, input.environmentId);
  if (refreshed && (rev === null || (refreshed.revision !== null && refreshed.revision >= rev)))
    return { kind: "saved", doc: refreshed };
  return {
    kind: "saved",
    doc: { ...buildLocalAboutMeDoc(input.currentDoc, input.serialized), revision: rev },
    refreshWarning: m(msg("Saved, but could not refresh the latest profile from host.")),
  };
}

export const shouldAcceptLoadedAboutMeDoc = (
  cur: PersonaDocumentView | null,
  loaded: PersonaDocumentView,
) => cur === null || (loaded.revision ?? 0) > (cur.revision ?? 0);

type EnvSlot = {
  loading?: AbortController;
  acknowledgedDoc: PersonaDocumentView | null;
  inFlight: boolean;
  inFlightPatch: UserProfilePatch | null;
  inFlightDefaults: ProfileSerializationDefaults | null;
  pendingPatch: UserProfilePatch | null;
  pendingDefaults: ProfileSerializationDefaults | null;
  latestSaveProfile: SaveProfileFn | null;
  status: AutosaveState;
  error: string | undefined;
  listeners: Set<ProfileAutosaveUiListener>;
};

const emptySlot = (): EnvSlot => ({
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
});

function mergePatches(base: UserProfilePatch | null, inc: UserProfilePatch): UserProfilePatch {
  if (!base)
    return {
      ...inc,
      ...(inc.preferences !== undefined ? { preferences: { ...inc.preferences } } : {}),
    };
  const prefs =
    base.preferences !== undefined || inc.preferences !== undefined
      ? { ...base.preferences, ...inc.preferences }
      : undefined;
  return { ...base, ...inc, ...(prefs !== undefined ? { preferences: prefs } : {}) };
}
const mergeOpt = (a: UserProfilePatch | null, b: UserProfilePatch | null) =>
  a === null ? b : b === null ? a : mergePatches(a, b);

const buildSnap = (environmentId: EnvironmentId, s: EnvSlot): EnvironmentAutosaveSnapshot => {
  const combined = mergeOpt(s.inFlightPatch, s.pendingPatch);
  return {
    environmentId,
    acknowledgedDoc: s.acknowledgedDoc,
    effectiveDraftContent: combined
      ? serializeAboutMePersonaDocument(
          s.acknowledgedDoc,
          combined,
          s.pendingDefaults ?? s.inFlightDefaults ?? undefined,
        )
      : null,
    status: s.status,
    error: s.error,
  };
};

const notify = (id: EnvironmentId, s: EnvSlot) => {
  if (s.listeners.size === 0) return;
  const snap = buildSnap(id, s);
  for (const l of s.listeners) l(snap);
};
const idleSnap = (environmentId: EnvironmentId): EnvironmentAutosaveSnapshot => ({
  environmentId,
  acknowledgedDoc: null,
  effectiveDraftContent: null,
  status: "idle",
  error: undefined,
});

/** Persistent environment-scoped autosave registry that keeps at most one RPC in flight per environment. */
export function createProfileAutosaveRegistry(): ProfileAutosaveRegistry {
  const slots = new Map<EnvironmentId, EnvSlot>();
  const getSlot = (id: EnvironmentId) => slots.get(id) ?? slots.set(id, emptySlot()).get(id)!;
  const applyLoadedDocument: ProfileAutosaveRegistry["applyLoadedDocument"] = (envId, doc) => {
    const s = getSlot(envId);
    if (!shouldAcceptLoadedAboutMeDoc(s.acknowledgedDoc, doc)) return false;
    s.acknowledgedDoc = doc;
    notify(envId, s);
    return true;
  };

  const settle = (envId: EnvironmentId, s: EnvSlot, out: ProfileSaveOutcome) => {
    s.inFlight = false;
    if (out.kind === "error") {
      if (out.refreshedDoc && shouldAcceptLoadedAboutMeDoc(s.acknowledgedDoc, out.refreshedDoc))
        s.acknowledgedDoc = out.refreshedDoc;
      s.pendingPatch = mergeOpt(s.inFlightPatch, s.pendingPatch);
      s.pendingDefaults = s.pendingDefaults ?? s.inFlightDefaults;
      s.inFlightPatch = s.inFlightDefaults = null;
      s.status = "error";
      s.error = out.message;
      return notify(envId, s);
    }
    if (
      shouldAcceptLoadedAboutMeDoc(s.acknowledgedDoc, out.doc) ||
      (s.acknowledgedDoc !== null &&
        s.acknowledgedDoc.revision === null &&
        out.doc.revision === null)
    )
      s.acknowledgedDoc = out.doc;
    s.inFlightPatch = s.inFlightDefaults = null;
    if (s.pendingPatch !== null && dispatchWrite(envId, s)) return;
    s.pendingDefaults = null;
    s.status = "saved";
    s.error = out.refreshWarning;
    notify(envId, s);
  };

  const dispatchWrite = (envId: EnvironmentId, s: EnvSlot) => {
    const patch = s.pendingPatch;
    const save = s.latestSaveProfile;
    if (!patch || !save) return false;
    const defs = s.pendingDefaults ?? s.inFlightDefaults ?? undefined;
    s.inFlight = true;
    s.inFlightPatch = patch;
    s.inFlightDefaults = defs ?? null;
    s.pendingPatch = null;
    s.status = "saving";
    s.error = undefined;
    const currentDoc = s.acknowledgedDoc;
    const serialized = serializeAboutMePersonaDocument(currentDoc, patch, defs);
    notify(envId, s);
    const fail = (err: unknown) => settle(envId, s, { kind: "error", message: errMsg(err) });
    try {
      void save({ environmentId: envId, currentDoc, serialized }).then(
        (o) => settle(envId, s, o),
        fail,
      );
    } catch (err) {
      fail(err);
    }
    return true;
  };

  return {
    attach: (envId, listener, readCurrent) => {
      const s = getSlot(envId);
      s.listeners.add(listener);
      listener(buildSnap(envId, s));
      if (readCurrent && !s.loading) {
        const request = new AbortController();
        s.loading = request;
        void readLatest((args) => readCurrent(args, { signal: request.signal }), envId).then(
          (doc) => {
            if (s.loading !== request) return;
            delete s.loading;
            if (doc) applyLoadedDocument(envId, doc);
          },
        );
      }
      let off = false;
      return () => {
        if (off) return;
        off = true;
        s.listeners.delete(listener);
        if (!s.listeners.size) {
          s.loading?.abort();
          delete s.loading;
        }
      };
    },
    getSnapshot: (envId) => {
      const s = slots.get(envId);
      return s ? buildSnap(envId, s) : idleSnap(envId);
    },
    applyLoadedDocument,
    enqueuePatch: ({ environmentId, patch, defaults, saveProfile }) => {
      const s = getSlot(environmentId);
      s.pendingPatch = mergePatches(s.pendingPatch, patch);
      s.pendingDefaults = defaults;
      s.latestSaveProfile = saveProfile;
      s.status = "saving";
      s.error = undefined;
      if (s.inFlight) notify(environmentId, s);
      else dispatchWrite(environmentId, s);
    },
  };
}

const defaultProfileAutosaveRegistry: ProfileAutosaveRegistry = createProfileAutosaveRegistry();

export function useWorkspaceAvatarUrl(environmentId: EnvironmentId | null) {
  const readCurrent = useAtomCommand(exodusStreams.personaCurrent, { reportFailure: false });
  const [avatar, setAvatar] = useState<{ environmentId: EnvironmentId; url: string | undefined }>();
  const attach = useEffectEvent((id: EnvironmentId) =>
    defaultProfileAutosaveRegistry.attach(
      id,
      ({ acknowledgedDoc }) => {
        const url = parseAboutMePersonaDocument(acknowledgedDoc).avatarUrl;
        setAvatar((previous) =>
          previous?.environmentId === id && previous.url === url
            ? previous
            : { environmentId: id, url },
        );
      },
      readCurrent,
    ),
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Observe only the active host's acknowledged profile.
  useEffect(() => (environmentId ? attach(environmentId) : undefined), [environmentId]);
  return avatar?.environmentId === environmentId ? avatar.url : undefined;
}

const snapToState = (snap: EnvironmentAutosaveSnapshot | null) => ({
  aboutMeEntry: snap?.acknowledgedDoc
    ? { environmentId: snap.environmentId, doc: snap.acknowledgedDoc }
    : null,
  unsavedDraft:
    snap && snap.effectiveDraftContent !== null
      ? { environmentId: snap.environmentId, content: snap.effectiveDraftContent }
      : null,
  autosaveStatus: (snap?.status ?? "idle") as AutosaveState,
  autosaveError: snap?.error,
});

export function useAboutMeProfileController(opts: {
  readonly resolvedEnvId: EnvironmentId | null;
  readonly defaults: ProfileSerializationDefaults;
  readonly dispatchCommand: SettingsDispatchCommand;
}) {
  const { resolvedEnvId, defaults, dispatchCommand } = opts;
  const readPersonaCurrent = useAtomCommand(exodusStreams.personaCurrent, { reportFailure: false });
  const [trackedEnvId, setTrackedEnvId] = useState(resolvedEnvId);
  const [localDoc, setLocalDoc] = useState<PersonaDocumentView | null>(null);
  const [state, setState] = useState(() =>
    snapToState(resolvedEnvId ? defaultProfileAutosaveRegistry.getSnapshot(resolvedEnvId) : null),
  );

  if (trackedEnvId !== resolvedEnvId) {
    setTrackedEnvId(resolvedEnvId);
    setState(
      snapToState(resolvedEnvId ? defaultProfileAutosaveRegistry.getSnapshot(resolvedEnvId) : null),
    );
  }

  const onEnvMount = useEffectEvent((envId: EnvironmentId | null) => {
    if (!envId) return () => {};
    let hydrated = false;
    let lastStatus: AutosaveState | null = null;
    return defaultProfileAutosaveRegistry.attach(
      envId,
      (snap) => {
        const keep = !hydrated || snap.status !== "idle" || lastStatus !== "idle";
        setState((p) => ({
          ...snapToState(snap),
          autosaveStatus: keep ? snap.status : p.autosaveStatus,
          autosaveError: keep ? snap.error : p.autosaveError,
        }));
        hydrated = true;
        lastStatus = snap.status;
      },
      readPersonaCurrent,
    );
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Synchronize external Persona "about_me" doc and attach persistent autosave listener.
  useEffect(() => onEnvMount(resolvedEnvId), [resolvedEnvId]);

  const doc = resolvedEnvId
    ? state.aboutMeEntry?.environmentId === resolvedEnvId
      ? state.aboutMeEntry.doc
      : null
    : localDoc;
  const draft =
    resolvedEnvId !== null && state.unsavedDraft?.environmentId === resolvedEnvId
      ? state.unsavedDraft.content
      : null;
  const effectiveAboutMeDoc = draft !== null ? buildLocalAboutMeDoc(doc, draft) : doc;
  const statusCallbacks = {
    markSaved: () => setState((s) => ({ ...s, autosaveError: undefined, autosaveStatus: "saved" })),
    markError: (autosaveError: string) =>
      setState((s) => ({ ...s, autosaveError, autosaveStatus: "error" })),
    setSaving: () =>
      setState((s) => ({ ...s, autosaveError: undefined, autosaveStatus: "saving" })),
  };

  return {
    effectiveAboutMeDoc,
    autosaveStatus: state.autosaveStatus,
    autosaveError: state.autosaveError,
    statusCallbacks,
    handleUpdateProfile: (patch: UserProfilePatch) => {
      if (!resolvedEnvId) {
        setLocalDoc(
          buildLocalAboutMeDoc(
            doc,
            serializeAboutMePersonaDocument(effectiveAboutMeDoc, patch, defaults),
          ),
        );
        return statusCallbacks.markSaved();
      }
      defaultProfileAutosaveRegistry.enqueuePatch({
        environmentId: resolvedEnvId,
        patch,
        defaults,
        saveProfile: (saveInput) =>
          saveAboutMeProfile({ ...saveInput, dispatchCommand, readPersonaCurrent }),
      });
    },
  };
}
