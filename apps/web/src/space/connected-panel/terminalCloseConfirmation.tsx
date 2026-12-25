import { T, Var } from "gt-react";
import { useState } from "react";
import type { MessageResolver } from "~/i18n/messages";
import { readConfirmTerminalCloseSetting } from "~/environments/settings/confirmTerminalClosePreference";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/ui/overlays/alert-dialog";
import { Button } from "~/ui/primitives/button";
import type { DockCommand } from "../dock/dockCommands";
import { closeViewsInLayout } from "../layout/resourceTree";
import { findViewLocation, type ViewRef } from "../spaceLayout";
import type { SpaceStore, SpaceStoreSnapshot } from "../spaceStore";
import { resolveViewMetadata } from "../viewRegistry";
import type { FreeformDocking, SpaceCloseViewsHandler } from "./FreeformPaneActions";
import { resolveViewTitle } from "./groupResourceTabs";

/**
 * Predicts which views would leave the effective layout completely (triggering
 * onViewsClosed and backing PTY termination) if closeView ran on snapshot.
 */
export function predictRemovedViewsForClose(
  snapshot: SpaceStoreSnapshot,
  group: "activity" | "resources",
  keys: string | readonly string[],
  paneIndex?: number,
): readonly ViewRef[] {
  const res = closeViewsInLayout(snapshot.effectiveLayout, group, keys, paneIndex);
  if (!res) return [];
  const layer = snapshot.temporaryStack.at(-1);
  const owner = layer?.openedTimelineKey ?? layer?.openedResourceKey;
  const pop = owner ? !findViewLocation(res.layout, owner) : res.becameEmpty;
  const nextLayout =
    pop && snapshot.temporaryStack.length > 0
      ? (snapshot.temporaryStack.at(-2)?.layout ?? snapshot.activeSpace.saved)
      : res.layout;
  return res.closed.filter((view) => !findViewLocation(nextLayout, view.identityKey));
}

export function TerminalCloseConfirmDialog(props: {
  readonly open: boolean;
  readonly label: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  if (!props.open) return null;
  return (
    <AlertDialog open onOpenChange={props.onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Terminate session</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              Terminating <Var>{props.label}</Var> will stop any running processes.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <AlertDialogClose render={<Button variant="destructive" onClick={props.onConfirm} />}>
            <T>Terminate session</T>
          </AlertDialogClose>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

interface PendingTerminalClose {
  readonly group: "activity" | "resources";
  readonly keys: string | readonly string[];
  readonly identityKeys: readonly string[];
  readonly paneIndex?: number | undefined;
  readonly expectedRevision?: number | undefined;
  readonly label: string;
}

export function useSpaceViewCloseConfirmation(input: {
  readonly store: SpaceStore;
  readonly freeformDocking?: FreeformDocking | undefined;
  readonly translate: MessageResolver;
}) {
  const { store, freeformDocking, translate } = input;
  const [pending, setPending] = useState<PendingTerminalClose | null>(null);

  const requestCloseViews: SpaceCloseViewsHandler = (group, keys, paneIndex, expectedRevision) => {
    const snapshot = store.getSnapshot();
    if (expectedRevision !== undefined && expectedRevision !== snapshot.revision) return false;
    const gone = predictRemovedViewsForClose(snapshot, group, keys, paneIndex);
    const confirmContext = {
      confirmTerminalClose: readConfirmTerminalCloseSetting(),
      isTerminalActive: freeformDocking?.isTerminalActive,
    };
    const viewsRequiringConfirmation = gone.filter((view) => {
      const confirmClose = resolveViewMetadata(view.resource.kind, store.registry).confirmClose;
      return confirmClose ? confirmClose(view.resource as never, confirmContext) : false;
    });
    if (viewsRequiringConfirmation.length > 0) {
      const label = viewsRequiringConfirmation
        .map((view) => resolveViewTitle(view, store.registry, translate, freeformDocking))
        .join(", ");
      const identityKeys = typeof keys === "string" ? [keys] : [...keys];
      setPending({ group, keys, identityKeys, paneIndex, expectedRevision, label });
      return false;
    }
    store.closeView(group, keys, paneIndex);
    return true;
  };

  const requestDockCommand = (command: DockCommand, expectedRevision?: number): boolean => {
    if (command.kind === "close-tab") {
      const { location } = command;
      if (location.container === "floating") {
        return requestCloseViews("resources", command.identityKey, undefined, expectedRevision);
      }
      return requestCloseViews(
        location.container,
        command.identityKey,
        location.container === "resources" ? location.paneIndex : undefined,
        expectedRevision,
      );
    }
    return store.applyDockCommand(command, expectedRevision);
  };

  const confirmPendingClose = () => {
    if (!pending) return;
    const target = pending;
    setPending(null);
    const latest = store.getSnapshot();
    if (target.expectedRevision === undefined || target.expectedRevision === latest.revision) {
      store.closeView(target.group, target.keys, target.paneIndex);
      return;
    }
    for (const identityKey of target.identityKeys) {
      const location = findViewLocation(store.getSnapshot().effectiveLayout, identityKey);
      if (location === null || location.container === "navigation") continue;
      if (location.container === "floating") {
        store.closeView("resources", identityKey);
      } else if (location.container === "resources") {
        store.closeView("resources", identityKey, location.paneIndex);
      } else {
        store.closeView("activity", identityKey);
      }
    }
  };

  const dialog = pending ? (
    <TerminalCloseConfirmDialog
      open
      label={pending.label}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      onConfirm={confirmPendingClose}
    />
  ) : null;

  return {
    requestCloseViews,
    requestDockCommand,
    dialog,
  };
}
