import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";

import { mergeSpaceDocuments, type MergeableSpaceDocument } from "../spaceLayout";
import { decodePersistedSpaces } from "../spaceLayoutCodec";
import {
  canonicalDocument,
  isRecoveryStorageKey,
  persistRecovery as writeRecovery,
  readLayoutConflict,
  readLocalRecoveries,
  readPendingSave,
  recoveryKey,
  writeLayoutConflict,
  writePendingSave,
  type LocalLayoutRecovery,
  type LocalLayoutRecoveryCopy,
  type SpaceLayoutConflict,
} from "./spaceLayoutRecovery";
import { sharedSpaceLayout, type SpaceStorageLike } from "./spacePersistence";

export interface SpaceLayoutServerDocument {
  readonly revision: number;
  readonly layout: Readonly<Record<string, unknown>>;
  readonly viewOverrides: Readonly<Record<string, boolean>>;
}

export type SpaceLayoutServerPutResult =
  | { readonly status: "ok"; readonly document: SpaceLayoutServerDocument }
  | { readonly status: "conflict"; readonly latest: SpaceLayoutServerDocument }
  | { readonly status: "unavailable" };

export interface SpaceLayoutServerPort {
  read(): Promise<SpaceLayoutServerDocument>;
  subscribe(onDocument: (document: SpaceLayoutServerDocument) => void): () => void;
  put(input: {
    readonly expectedRevision: number;
    readonly layout: Readonly<Record<string, unknown>>;
    readonly viewOverrides: Readonly<Record<string, boolean>>;
  }): Promise<SpaceLayoutServerPutResult>;
}
/** `synced` is only the state where local and the saved server layout agree. */
export type SpaceLayoutSync = "synced" | "pending" | "conflict";

type RecoveryFeedback = "saved" | "failed" | "checking" | null;

interface LayoutSyncHost {
  readonly storage: SpaceStorageLike | null;
  readonly canSave: () => boolean;
  readonly currentDocument: () => MergeableSpaceDocument;
  readonly installDocument: (
    document: Pick<MergeableSpaceDocument, "activeSpaceId" | "spaces">,
    overrides?: Readonly<Partial<Record<ResourceRefKind, boolean>>>,
    persistOverrides?: boolean,
  ) => void;
  readonly commitRemote: () => void;
  readonly writeLocalDocument: () => void;
  readonly notify: (bumpRevision?: boolean) => void;
}

/** Owns the revision, conflict, and recovery state of a window's shared layout. */
export function createSpaceLayoutSync({
  storage,
  canSave,
  currentDocument,
  installDocument,
  commitRemote,
  writeLocalDocument,
  notify,
}: LayoutSyncHost) {
  let serverPort: SpaceLayoutServerPort | null = null;
  // Revision this client has merged and may send as the next expectedRevision.
  let serverRevision = 0;
  // Latest remote revision observed. A failed merge must not become the save base.
  const storedConflict = readLayoutConflict(storage);
  let seenRevision = storedConflict?.revision ?? 0;
  let layoutConflict = storedConflict;
  let localRecoveries = readLocalRecoveries(storage);
  let heldRecoveryId: string | null = null;
  let layoutRecoveryFeedback: RecoveryFeedback = null;
  let shownServer: { readonly revision: number; readonly remote: MergeableSpaceDocument } | null =
    null;
  let confirmingRecovery = false;
  let pendingSave = readPendingSave(storage) || storedConflict !== null;
  let serverChain: Promise<void> = Promise.resolve();
  let applyingRemote = false;
  let saveFailed = false;
  let serverGeneration = 0;
  // Bumps on every local publish. A receipt only confirms the snapshot that was sent.
  // A reopened conflict or pending save starts ahead of ackedSeq so attach cannot look synced.
  let localPublishSeq = pendingSave ? 1 : 0;
  let ackedSeq = 0;
  let confirmed: MergeableSpaceDocument | null = null;
  let sentRecords: Array<{
    readonly seq: number;
    readonly expectedRevision: number;
    readonly layoutJson: string;
    readonly overridesJson: string;
  }> = [];
  let lastRetry: { readonly seq: number; readonly revision: number } | null = null;

  const noteSeen = (next: number) => {
    if (next > seenRevision) seenRevision = next;
  };

  const noteSaveBase = (next: number) => {
    noteSeen(next);
    if (next > serverRevision) serverRevision = next;
  };

  const writePending = (pending: boolean) => {
    pendingSave = pending;
    writePendingSave(storage, pending, canSave);
  };

  const markPending = () => {
    if (!pendingSave) writePending(true);
  };

  const persistConflict = (next: SpaceLayoutConflict | null) => {
    layoutConflict = next;
    writeLayoutConflict(storage, next);
  };

  const persistRecovery = (next: Parameters<typeof writeRecovery>[1]): boolean => {
    const copies = writeRecovery(storage, next);
    if (!copies) return false;
    localRecoveries = copies;
    return true;
  };

  const onRecoveryStorage = (event: StorageEvent) => {
    if (!storage || !isRecoveryStorageKey(event.key)) return;
    localRecoveries = readLocalRecoveries(storage);
    notify();
  };

  const overridesFrom = (
    record: Readonly<Record<string, boolean>>,
  ): Partial<Record<ResourceRefKind, boolean>> => {
    const overrides: Partial<Record<ResourceRefKind, boolean>> = {};
    for (const [key, value] of Object.entries(record)) {
      overrides[key as ResourceRefKind] = value;
    }
    return overrides;
  };

  const showConflict = (next: SpaceLayoutConflict | null) => {
    persistConflict(next);
    if (next !== null) markPending();
    notify(false);
  };

  const enqueuePut = (replacementRevision?: number) => {
    const port = serverPort;
    if (!port || applyingRemote) return;
    const generation = serverGeneration;
    serverChain = serverChain.then(async () => {
      if (serverPort !== port || generation !== serverGeneration || applyingRemote) return;
      // A preceding write can discover a conflict after this edit was queued.
      if (
        replacementRevision === undefined
          ? layoutConflict !== null || confirmingRecovery
          : layoutConflict?.revision !== replacementRevision || seenRevision !== replacementRevision
      )
        return;
      // Read the revision and the document at send time. An edit that landed while an
      // older put was in flight must not reuse that put's expected revision.
      const sentSeq = localPublishSeq;
      const expectedRevision = replacementRevision ?? serverRevision;
      const { activeSpaceId, spaces, viewOverrides } = currentDocument();
      const layout = { version: 3, activeSpaceId, spaces };
      sentRecords = [
        ...sentRecords.slice(-7),
        {
          seq: sentSeq,
          expectedRevision,
          layoutJson: JSON.stringify(layout),
          overridesJson: JSON.stringify(viewOverrides),
        },
      ];
      let result: Awaited<ReturnType<SpaceLayoutServerPort["put"]>>;
      try {
        result = await port.put({
          expectedRevision,
          layout,
          viewOverrides,
        });
      } catch {
        if (generation === serverGeneration && sentSeq > ackedSeq) {
          saveFailed = true;
          notify(false);
        }
        return;
      }
      if (serverPort !== port || generation !== serverGeneration || applyingRemote) return;
      if (result.status === "ok") receiveServerDocument(result.document, sentSeq, "ok");
      else if (result.status === "conflict")
        receiveServerDocument(result.latest, sentSeq, "conflict");
      else if (sentSeq > ackedSeq) {
        saveFailed = true;
        notify(false);
      }
    });
  };

  const publishServer = () => {
    // An unresolved conflict stays local. Publishing the whole layout at the
    // remote revision would overwrite the other window.
    if (!serverPort || applyingRemote || layoutConflict !== null || confirmingRecovery) return;
    enqueuePut();
  };

  const retryUnconfirmed = () => {
    if (!serverPort || applyingRemote) return;
    if (lastRetry?.seq === localPublishSeq && lastRetry.revision === serverRevision) return;
    lastRetry = { seq: localPublishSeq, revision: serverRevision };
    publishServer();
  };

  const hasEditsSinceLastSend = () => {
    const latest = sentRecords.at(-1);
    if (!latest) return localPublishSeq > ackedSeq;
    return localPublishSeq > latest.seq;
  };

  const rememberBase = () => {
    confirmed = JSON.parse(JSON.stringify(currentDocument())) as MergeableSpaceDocument;
  };

  const rememberConfirmed = () => {
    saveFailed = false;
    rememberBase();
    ackedSeq = localPublishSeq;
    writePending(false);
  };

  const currentMatchesSent = (seq: number) => {
    const record = sentRecords.findLast((item) => item.seq === seq);
    const { activeSpaceId, spaces, viewOverrides } = currentDocument();
    const json = JSON.stringify({ version: 3, activeSpaceId, spaces });
    return record?.layoutJson === json && record.overridesJson === JSON.stringify(viewOverrides);
  };

  const adoptDocument = (
    decoded: Pick<MergeableSpaceDocument, "activeSpaceId" | "spaces">,
    remoteOverrides: Record<string, boolean>,
    sameOverrides: boolean,
    revision: number,
  ) => {
    noteSaveBase(revision);
    persistConflict(null);
    applyingRemote = true;
    installDocument(decoded, sameOverrides ? undefined : remoteOverrides, true);
    commitRemote();
    applyingRemote = false;
    rememberConfirmed();
  };

  const reconcileUnconfirmed = (
    remote: MergeableSpaceDocument,
    revision: number,
    ackIfServerHasMerge: boolean,
  ) => {
    noteSeen(revision);
    const base = confirmed ? canonicalDocument(confirmed) : null;
    const local = canonicalDocument(currentDocument());
    const remoteDocument = canonicalDocument(remote);
    const merged =
      base && local && remoteDocument ? mergeSpaceDocuments(base, local, remoteDocument) : null;
    if (!merged || !local || !remoteDocument) {
      showConflict({ revision, remote: remoteDocument ?? remote });
      return;
    }
    noteSaveBase(revision);
    persistConflict(null);
    const mergedJson = JSON.stringify(merged);
    const installed = mergedJson !== JSON.stringify(local);
    if (installed) {
      applyingRemote = true;
      const overrides =
        JSON.stringify(merged.viewOverrides) !== JSON.stringify(currentDocument().viewOverrides)
          ? { ...merged.viewOverrides }
          : undefined;
      installDocument(merged, overrides, true);
      commitRemote();
      applyingRemote = false;
    }
    if (mergedJson !== JSON.stringify(remoteDocument)) retryUnconfirmed();
    else if (ackIfServerHasMerge) rememberConfirmed();
    else rememberBase();
    if (!installed) showConflict(null);
  };

  const receiveServerDocument = (
    document: SpaceLayoutServerDocument,
    sentSeq: number | null,
    origin: "ok" | "conflict" | "snapshot",
  ) => {
    if (applyingRemote || document.revision < seenRevision) return;
    if (
      origin === "ok" &&
      sentSeq !== null &&
      sentSeq === localPublishSeq &&
      currentMatchesSent(sentSeq)
    ) {
      confirmingRecovery = false;
      noteSaveBase(document.revision);
      persistConflict(null);
      rememberConfirmed();
      showConflict(null);
      return;
    }
    const decoded =
      document.layout.version === 1 ||
      document.layout.version === 2 ||
      document.layout.version === 3
        ? decodePersistedSpaces(JSON.stringify(document.layout))
        : null;
    if (!decoded) {
      noteSeen(document.revision);
      // An unreadable document is never a write base. Only an empty store can be seeded.
      if (document.revision === 0 && Object.keys(document.layout).length === 0) {
        publishServer();
      }
      return;
    }
    const remoteOverrides: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(document.viewOverrides)) {
      if (typeof value === "boolean") remoteOverrides[key] = value;
    }
    const shared = sharedSpaceLayout(decoded.spaces);
    const remoteDocument: MergeableSpaceDocument = {
      activeSpaceId: shared.activeSpaceId,
      spaces: shared.spaces,
      viewOverrides: remoteOverrides,
    };
    noteSeen(document.revision);
    shownServer = { revision: document.revision, remote: remoteDocument };
    const localDocument = currentDocument();
    const { activeSpaceId, spaces, viewOverrides } = localDocument;
    if (confirmingRecovery) {
      const sameLayout =
        JSON.stringify({ version: 3, activeSpaceId, spaces }) ===
          JSON.stringify({
            version: 3,
            activeSpaceId: remoteDocument.activeSpaceId,
            spaces: remoteDocument.spaces,
          }) && JSON.stringify(viewOverrides) === JSON.stringify(remoteDocument.viewOverrides);
      if (layoutRecoveryFeedback === "checking") layoutRecoveryFeedback = null;
      if (sameLayout) {
        confirmingRecovery = false;
        noteSaveBase(document.revision);
        persistConflict(null);
        rememberConfirmed();
        showConflict(null);
        return;
      }
      showConflict({ revision: document.revision, remote: remoteDocument });
      return;
    }
    const remoteSpacesJson = JSON.stringify(shared);
    const localSpacesJson = JSON.stringify({ version: 3, activeSpaceId, spaces });
    const remoteOverridesJson = JSON.stringify(remoteOverrides);
    const sameOverrides = remoteOverridesJson === JSON.stringify(localDocument.viewOverrides);
    const lastSendConflict =
      origin === "conflict" &&
      sentSeq !== null &&
      sentSeq === localPublishSeq &&
      !hasEditsSinceLastSend();
    if (remoteSpacesJson === localSpacesJson && sameOverrides) {
      noteSaveBase(document.revision);
      persistConflict(null);
      if (lastSendConflict) rememberBase();
      else rememberConfirmed();
      showConflict(null);
      return;
    }
    const rawLayoutJson = JSON.stringify(document.layout);
    const olderSnapshot =
      origin !== "conflict" &&
      (sentRecords.some(
        (record) =>
          record.seq > ackedSeq &&
          record.expectedRevision + 1 === document.revision &&
          record.seq < localPublishSeq &&
          record.layoutJson === rawLayoutJson &&
          record.overridesJson === remoteOverridesJson,
      ) ||
        (sentSeq !== null && sentSeq !== localPublishSeq && origin === "ok"));
    if (olderSnapshot) {
      noteSeen(document.revision);
      if (layoutConflict === null) {
        noteSaveBase(document.revision);
        retryUnconfirmed();
      }
      return;
    }
    if (
      layoutConflict !== null ||
      lastSendConflict ||
      hasEditsSinceLastSend() ||
      localPublishSeq > ackedSeq
    ) {
      reconcileUnconfirmed(remoteDocument, document.revision, !lastSendConflict);
      return;
    }
    adoptDocument(shared, remoteOverrides, sameOverrides, document.revision);
  };

  const layoutIsUnsynced = () => layoutConflict !== null || localPublishSeq > ackedSeq;

  const saveUnsyncedRecovery = (): boolean => {
    const document = canonicalDocument(currentDocument());
    if (!document) return false;
    const key = recoveryKey(document);
    if (!key) return false;
    if (localRecoveries.some((copy) => recoveryKey(copy.document) === key)) return true;
    const conflict = layoutConflict;
    const remote = conflict
      ? canonicalDocument(conflict.remote)
      : shownServer
        ? canonicalDocument(shownServer.remote)
        : document;
    if (!remote) return false;
    return persistRecovery({
      document,
      conflictRevision: conflict?.revision ?? shownServer?.revision ?? seenRevision,
      remote,
    });
  };

  const noteHoldFailure = () => {
    layoutRecoveryFeedback = "failed";
    notify();
  };

  const applyLocalRecovery = (recovery: LocalLayoutRecovery): boolean => {
    const decoded = canonicalDocument(recovery.document);
    const storedRemote = canonicalDocument(recovery.remote);
    if (!decoded || !storedRemote) return false;
    const shown =
      shownServer && shownServer.revision >= seenRevision
        ? canonicalDocument(shownServer.remote)
        : null;
    if (serverPort && shownServer && shownServer.revision >= seenRevision && !shown) return false;
    confirmingRecovery = true;
    installDocument(decoded, overridesFrom(decoded.viewOverrides));
    if (localPublishSeq <= ackedSeq) localPublishSeq = ackedSeq + 1;
    markPending();
    if (!serverPort) {
      noteSeen(recovery.conflictRevision);
      persistConflict({ revision: recovery.conflictRevision, remote: storedRemote });
      writeLocalDocument();
      return true;
    }
    if (shown && shownServer) {
      layoutRecoveryFeedback = null;
      persistConflict({ revision: shownServer.revision, remote: shown });
      writeLocalDocument();
      return true;
    }
    layoutRecoveryFeedback = "checking";
    persistConflict(null);
    writeLocalDocument();
    const port = serverPort;
    const generation = serverGeneration;
    void port.read().then(
      (document) => {
        if (generation !== serverGeneration || !confirmingRecovery) return;
        receiveServerDocument(document, null, "snapshot");
      },
      () => {
        if (generation !== serverGeneration || !confirmingRecovery) return;
        layoutRecoveryFeedback = "failed";
        notify();
      },
    );
    return true;
  };

  return {
    getSnapshot: () => ({
      layoutSaveError: saveFailed ? ("server" as const) : null,
      layoutConflict,
      localRecovery: localRecoveries[0]?.document ?? null,
      localRecoveries: localRecoveries.map(
        ({ id, document, savedAt }): LocalLayoutRecoveryCopy => ({
          id,
          document,
          savedAt,
        }),
      ),
      heldRecoveryId,
      layoutRecoveryFeedback,
      layoutSync: (layoutConflict
        ? "conflict"
        : localPublishSeq > ackedSeq
          ? "pending"
          : "synced") as SpaceLayoutSync,
    }),
    listenToRecoveryStorage: () => {
      if (typeof window !== "undefined" && storage === window.localStorage) {
        window.addEventListener("storage", onRecoveryStorage);
      }
    },
    onLocalLayoutChange: () => {
      if (applyingRemote) return;
      localPublishSeq += 1;
      markPending();
      publishServer();
    },
    onLocalViewOverridesChange: () => {
      localPublishSeq += 1;
      markPending();
      publishServer();
    },
    keepLocalLayout: () => {
      const conflict = layoutConflict;
      if (!conflict) return false;
      const document = canonicalDocument(currentDocument());
      const remote = canonicalDocument(conflict.remote);
      if (!document || !remote) return false;
      const saved = persistRecovery({ document, conflictRevision: conflict.revision, remote });
      layoutRecoveryFeedback = saved ? "saved" : "failed";
      notify();
      return saved;
    },
    chooseSavedLayout: () => {
      const conflict = layoutConflict;
      if (!conflict) return false;
      if (serverPort && conflict.revision !== seenRevision) return false;
      const decoded = canonicalDocument(conflict.remote);
      if (!decoded) return false;
      confirmingRecovery = false;
      saveFailed = false;
      installDocument(decoded, overridesFrom(decoded.viewOverrides));
      noteSaveBase(conflict.revision);
      persistConflict(null);
      writePending(false);
      ackedSeq = localPublishSeq;
      writeLocalDocument();
      rememberBase();
      return true;
    },
    openLocalRecovery: (id?: string) => {
      const recovery = id ? localRecoveries.find((copy) => copy.id === id) : localRecoveries[0];
      if (!recovery) return false;
      if (layoutIsUnsynced()) {
        if (!saveUnsyncedRecovery()) {
          noteHoldFailure();
          return false;
        }
        heldRecoveryId = recovery.id;
        notify();
        return false;
      }
      heldRecoveryId = null;
      return applyLocalRecovery(recovery);
    },
    confirmOpenLocalRecovery: () => {
      const recovery = localRecoveries.find((copy) => copy.id === heldRecoveryId);
      if (!recovery) return false;
      if (layoutIsUnsynced()) {
        const document = canonicalDocument(currentDocument());
        const key = document ? recoveryKey(document) : null;
        const savedAlready =
          key !== null && localRecoveries.some((copy) => recoveryKey(copy.document) === key);
        if (!savedAlready) {
          if (!saveUnsyncedRecovery()) {
            noteHoldFailure();
            return false;
          }
          notify();
          return false;
        }
      }
      heldRecoveryId = null;
      return applyLocalRecovery(recovery);
    },
    replaceSharedLayout: () => {
      const conflict = layoutConflict;
      if (!conflict || !serverPort || conflict.revision !== seenRevision) return false;
      localPublishSeq += 1;
      markPending();
      const saveRevision = conflict.revision;
      notify();
      enqueuePut(saveRevision);
      return true;
    },
    attachServer: (port: SpaceLayoutServerPort | null) => {
      serverGeneration += 1;
      // A disconnected transport may never settle its last put. Generation checks
      // discard late receipts, while the new port must be free to reconcile.
      serverChain = Promise.resolve();
      serverPort = port;
      serverRevision = 0;
      seenRevision = Math.max(seenRevision, layoutConflict?.revision ?? 0);
      const retainUnsynced = layoutConflict !== null || pendingSave || localPublishSeq > ackedSeq;
      if (!retainUnsynced) {
        localPublishSeq = 0;
        ackedSeq = 0;
        confirmed = null;
        sentRecords = [];
      } else if (localPublishSeq <= ackedSeq) {
        localPublishSeq = ackedSeq + 1;
      }
      lastRetry = null;
      if (!port) return () => {};
      const generation = serverGeneration;
      let cancelled = false;
      const onDocument = (document: SpaceLayoutServerDocument) => {
        if (!cancelled && generation === serverGeneration)
          receiveServerDocument(document, null, "snapshot");
      };
      const unsubscribe = port.subscribe(onDocument);
      void port.read().then(
        (document) => onDocument(document),
        () => {
          if (!cancelled && generation === serverGeneration && layoutIsUnsynced()) {
            saveFailed = true;
            notify(false);
          }
        },
      );
      return () => {
        cancelled = true;
        unsubscribe();
        if (generation === serverGeneration) {
          serverPort = null;
          serverGeneration += 1;
        }
      };
    },
    dispose: () => {
      serverGeneration += 1;
      serverPort = null;
      if (typeof window !== "undefined" && storage === window.localStorage) {
        window.removeEventListener("storage", onRecoveryStorage);
      }
    },
  };
}
