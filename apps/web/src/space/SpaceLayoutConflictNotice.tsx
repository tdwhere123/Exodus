import { T } from "gt-react";
import { useSyncExternalStore } from "react";

import { Button } from "~/ui/primitives/button";

import type { SpaceStore } from "./spaceStore";

/** Shows the unsynced local layout beside the saved server layout until the user chooses. */
export function SpaceLayoutConflictNotice({ store }: { readonly store: SpaceStore }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const feedback = snapshot.layoutRecoveryFeedback;
  if (feedback === "checking") {
    return (
      <div data-ex-layout-conflict="" role="status" data-ex-layout-recovery-feedback="checking">
        <p>
          <T>Reading the latest saved layout. Confirm it before replacing the shared layout.</T>
        </p>
      </div>
    );
  }
  if (feedback === "failed" && snapshot.layoutConflict === null) {
    return (
      <div data-ex-layout-conflict="" role="status" data-ex-layout-recovery-feedback="failed">
        <p>
          <T>The latest saved layout could not be read. This window still has your local copy.</T>
        </p>
      </div>
    );
  }
  if (snapshot.layoutSync !== "conflict" || snapshot.layoutConflict === null) {
    if (!snapshot.layoutSaveError) return null;
    return (
      <div data-ex-layout-conflict="" role="status">
        {snapshot.layoutSaveError === "local" ? (
          <T>Could not save the layout on this device. Keep this window open.</T>
        ) : (
          <T>Could not sync this layout. This window still has your changes.</T>
        )}
      </div>
    );
  }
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
