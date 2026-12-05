import { T } from "gt-react";
import { useSyncExternalStore } from "react";

import { Button } from "~/ui/primitives/button";

import type { SpaceStore } from "./spaceStore";

/** Shows the unsynced local layout beside the saved server layout until the user chooses. */
export function SpaceLayoutConflictNotice({ store }: { readonly store: SpaceStore }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  if (snapshot.layoutSync !== "conflict" || snapshot.layoutConflict === null) return null;
  const feedback = snapshot.layoutRecoveryFeedback;
  return (
    <div data-ex-layout-conflict="" role="status" data-ex-layout-sync={snapshot.layoutSync}>
      {feedback === "failed" ? (
        <p data-ex-layout-recovery-feedback="failed">
          <T>The local copy was not saved. This window still has your layout.</T>
        </p>
      ) : feedback === "saved" ? (
        <p data-ex-layout-recovery-feedback="saved">
          <T>Local copy saved. Restore it from Spaces.</T>
        </p>
      ) : (
        <p>
          <T>
            This window's layout is not saved. Keep a local copy on this window, use the saved
            layout, or replace the conflicting saved layout with this one.
          </T>
        </p>
      )}
      <div data-ex-layout-conflict-actions="">
        <Button size="sm" variant="secondary" onClick={() => store.keepLocalLayout()}>
          <T>Keep a local copy</T>
        </Button>
        {feedback === "failed" ? null : (
          <Button size="sm" variant="secondary" onClick={() => store.chooseSavedLayout()}>
            <T>Use the saved layout</T>
          </Button>
        )}
        <Button size="sm" onClick={() => store.replaceSharedLayout()}>
          <T>Replace the shared layout</T>
        </Button>
      </div>
    </div>
  );
}
