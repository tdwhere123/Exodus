import { createFileDraftSessions } from "@exodus/client-runtime/workspace";
import {
  useState,
  useRef,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useSyncExternalStore,
} from "react";
import type { FileEditorState, ProjectFileEditorIo, ProjectFileEditorProps } from "../editingTypes";
import { createProjectFileEditorIo } from "../projectFileEditorIo";
import {
  changeFileDraft,
  createFileEditorState,
  discardFileDraft,
  loadFileEditor,
  overwriteSave,
  reloadLatest,
  resolveEffectiveReadOnly,
  saveWithConflictCheck,
  toggleCompareDiff,
} from "../editingController";

const retainDraft = (state: FileEditorState) =>
  state.isDirty ||
  state.numberDrafts.size > 0 ||
  state.conflict !== null ||
  state.phase === "saving";
const fileDraftSession = createFileDraftSessions(retainDraft);

interface DraftTarget {
  readonly environmentId?: ProjectFileEditorProps["environmentId"] | null | undefined;
  readonly projectId?: ProjectFileEditorProps["projectId"] | undefined;
  readonly cwd?: string | null | undefined;
  readonly relativePath: string | null;
  readonly io?: ProjectFileEditorIo | undefined;
}
const noSubscription = () => () => {};
function draftAccess(target: DraftTarget) {
  const io =
    target.io ??
    (target.environmentId ? createProjectFileEditorIo(target.environmentId) : undefined);
  return target.projectId && target.cwd && io?.draftAccess
    ? io.draftAccess(target.projectId, target.cwd)
    : { current: () => io?.readFile ?? null, subscribe: noSubscription };
}
export function isFileDraftBlocked(target: DraftTarget) {
  const scope = draftAccess(target).current();
  if (!scope || target.relativePath === null) return false;
  const state = fileDraftSession.current(
    scope,
    JSON.stringify([target.environmentId, target.projectId, target.cwd, target.relativePath]),
  );
  return state !== null && retainDraft(state);
}
export function useFileDraftBlocked(target: DraftTarget) {
  const access = draftAccess(target);
  const scope = useSyncExternalStore(access.subscribe, access.current, () => null);
  return useSyncExternalStore(
    (listener) => (scope ? fileDraftSession.subscribe(scope, listener) : () => {}),
    () => isFileDraftBlocked(target),
    () => false,
  );
}

function startEditorRead(
  cwd: string,
  relativePath: string,
  readFile: ProjectFileEditorIo["readFile"],
  onLoaded: (state: FileEditorState) => void,
) {
  const request = new AbortController();
  void loadFileEditor({ cwd, relativePath }, readFile, request.signal).then((loaded) => {
    if (!request.signal.aborted) onLoaded(loaded);
  });
  return request;
}

export function useEditorSession({
  editable,
  cwd,
  relativePath,
  environmentId,
  projectId,
  io: injectedIo,
  activeWriter = null,
  activeWriterId,
  onCleanRefresh,
}: ProjectFileEditorProps & {
  readonly editable: boolean;
  readonly onCleanRefresh?: (previousContents: string, nextContents: string) => void;
}) {
  const [defaultIo] = useState(() => createProjectFileEditorIo(environmentId));
  const io = injectedIo ?? defaultIo;
  const { readFile, writeFile } = io;
  const getDraftAccess = io.draftAccess;
  const access =
    projectId && getDraftAccess
      ? getDraftAccess(projectId, cwd)
      : {
          current: () => readFile,
          subscribe: () => () => {},
        };
  const scope = useSyncExternalStore(access.subscribe, access.current, () => null);
  const fileKey = JSON.stringify([environmentId, projectId, cwd, relativePath]);
  const [snapshot, setSnapshot] = useState(() => ({
    scope,
    document: createFileEditorState(editable),
  }));
  const document = snapshot.scope === scope ? snapshot.document : createFileEditorState(editable);
  const owner = useRef<ReturnType<typeof fileDraftSession> | null>(null);
  const detach = useRef<(() => void) | null>(null);
  const writerIdentity = activeWriter === null ? null : (activeWriterId ?? activeWriter);
  const [consent, setConsent] = useState({ scope, writerIdentity, unlocked: false });
  const sameWriter = consent.scope === scope && consent.writerIdentity === writerIdentity;
  const editingUnlocked = sameWriter && consent.unlocked;
  if (!sameWriter) setConsent({ scope, writerIdentity, unlocked: false });

  const pendingLoad = useRef<AbortController | null>(null);
  const writerLocked = activeWriter !== null && !editingUnlocked;
  // Consent belongs to this committed view and writer, not to every pane sharing the draft.
  const dispatchPermit = useRef<object | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- retire a queued write before the replacement writer or unmounted editor can send it.
  useLayoutEffect(() => {
    dispatchPermit.current = scope && !writerLocked ? { writerIdentity } : null;
    return () => {
      dispatchPermit.current = null;
    };
  }, [scope, writerIdentity, writerLocked]);
  function readDocument(refresh = false) {
    pendingLoad.current?.abort();
    if (!scope || !editable) return;
    const before = owner.current?.current();
    pendingLoad.current = startEditorRead(cwd, relativePath, readFile, (loaded) => {
      if (access.current() !== scope) return;
      if (loaded.baselineVersionToken === null) {
        detach.current?.();
        owner.current = null;
        setSnapshot({ scope, document: loaded });
        return;
      }
      if (refresh && owner.current) {
        const latest = owner.current.current();
        if (latest && latest === before && !retainDraft(latest)) {
          if (latest.baselineContents !== loaded.baselineContents) {
            onCleanRefresh?.(latest.baselineContents, loaded.baselineContents);
          }
          owner.current.set(loaded);
        }
        return;
      }
      const session = fileDraftSession(scope, fileKey, loaded, access);
      owner.current = session;
      detach.current = session.attach((next) => {
        setSnapshot({ scope, document: next ?? createFileEditorState(editable) });
      });
    });
  }
  const readOnMount = useEffectEvent(readDocument);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- every editor mount must authorize a fresh file read before subscribing to a retained draft.
  useEffect(() => {
    if (!editable || scope === null) return;
    readOnMount();
    return () => {
      pendingLoad.current?.abort();
      detach.current?.();
      detach.current = null;
      owner.current = null;
    };
  }, [editable, scope]);

  const state: FileEditorState = { ...document, activeWriter, editingUnlocked };

  function update(change: (current: FileEditorState) => FileEditorState) {
    const session = owner.current;
    const current = session?.current();
    if (current && session) {
      const next = change({ ...current, activeWriter, editingUnlocked });
      session.set({ ...next, activeWriter: null, editingUnlocked: false });
    }
  }
  async function save(forceOverwrite = false) {
    const session = owner.current;
    const current = session?.current();
    if (!session || !current) return;
    const input = { ...current, activeWriter, editingUnlocked };
    if (resolveEffectiveReadOnly(input) || input.numberDrafts.size > 0) return;
    if (forceOverwrite ? input.conflict === null : input.conflict !== null || !input.isDirty)
      return;
    const permit = dispatchPermit.current;
    let refused = false;
    const maySend = () => {
      const allowed =
        permit !== null &&
        dispatchPermit.current === permit &&
        session.current() !== null &&
        session.current()!.numberDrafts.size === 0;
      if (!allowed) refused = true;
      return allowed;
    };
    session.set({ ...current, phase: "saving" });
    const saveFile = forceOverwrite ? overwriteSave : saveWithConflictCheck;
    const result = await saveFile(
      input,
      { cwd, relativePath },
      { readFile, writeFile: (request) => writeFile(request, maySend) },
      {
        signal: session.signal,
        canWrite: maySend,
      },
    );
    session.set({ ...(refused ? current : result), activeWriter: null, editingUnlocked: false });
  }

  return {
    state,
    changeNumberDraft(path: string, draft: string | null) {
      update((current) => {
        if (resolveEffectiveReadOnly(current)) return current;
        const numberDrafts = new Map(current.numberDrafts);
        if (draft === null) numberDrafts.delete(path);
        else numberDrafts.set(path, draft);
        return { ...current, numberDrafts };
      });
    },
    writerLocked,
    currentFile: scope ? io.currentFile : undefined,
    save,
    retry() {
      readDocument();
    },
    refreshCleanDocument() {
      readDocument(true);
    },
    unlock() {
      setConsent({ scope, writerIdentity, unlocked: true });
    },
    relock() {
      setConsent({ scope, writerIdentity, unlocked: false });
    },
    changeDraft(contents: string) {
      update((current) => changeFileDraft(current, contents));
    },
    discard() {
      update(discardFileDraft);
    },
    compare() {
      update(toggleCompareDiff);
    },
    reload() {
      update(reloadLatest);
    },
    conversion: injectedIo?.conversion ?? defaultIo.conversion,
  };
}
