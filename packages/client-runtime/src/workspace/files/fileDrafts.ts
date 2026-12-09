// Views may come and go without owning the user's edits. A successful save or
// discard releases a closed draft; closing a view never means "write to disk".
export interface FileDraftAccess {
  readonly current: () => object | null;
  readonly subscribe: (check: () => void) => () => void;
}

export function createFileDraftSessions<Document>(retain: (state: Document) => boolean) {
  const owners = new WeakMap<object, Map<string, ReturnType<typeof create>>>();

  function create(scope: object, key: string, initial: Document, access: FileDraftAccess) {
    const lifetime = new AbortController();
    const listeners = new Set<(state: Document | null) => void>();
    let state = initial;
    let retired = false;
    let stop: (() => void) | undefined;

    function retire() {
      retired = true;
      lifetime.abort();
      owners.get(scope)?.delete(key);
      stop?.();
      for (const listener of listeners) listener(null);
      listeners.clear();
    }

    function releaseIfIdle() {
      if (!retired && !listeners.size && !retain(state)) retire();
    }

    return {
      signal: lifetime.signal,
      current: () => (!retired && access.current() === scope ? state : null),
      set(next: Document) {
        if (retired || access.current() !== scope) return;
        state = next;
        for (const listener of listeners) listener(state);
        releaseIfIdle();
      },
      attach(listener: (state: Document | null) => void) {
        listeners.add(listener);
        // Remain subscribed for closed dirty files: changing a grant discards
        // the old authority's draft even when no pane is around to notice.
        stop ??= access.subscribe(() => {
          if (access.current() !== scope && !retired) retire();
        });
        listener(retired ? null : state);
        return () => {
          listeners.delete(listener);
          releaseIfIdle();
        };
      },
    };
  }

  return (scope: object, key: string, initial: Document, access: FileDraftAccess) => {
    let files = owners.get(scope);
    if (!files) owners.set(scope, (files = new Map()));
    let session = files.get(key);
    if (!session) files.set(key, (session = create(scope, key, initial, access)));
    return session;
  };
}
