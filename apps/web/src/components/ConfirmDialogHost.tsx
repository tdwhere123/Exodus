import { T } from "gt-react";
import { useSyncExternalStore } from "react";

import {
  completeConfirmDialogClose,
  readConfirmDialogState,
  respondToConfirmDialog,
  subscribeConfirmDialogHost,
} from "../host/confirmDialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/ui/overlays/alert-dialog";
import { Button } from "~/ui/primitives/button";

export function ConfirmDialogHost() {
  const state = useSyncExternalStore(
    subscribeConfirmDialogHost,
    readConfirmDialogState,
    readConfirmDialogState,
  );
  const open = state.status === "confirming";
  const message = state.status === "idle" ? "" : state.message;
  const variant = state.status === "idle" ? "default" : state.variant;
  const initialFocus = state.status === "idle" ? undefined : state.initialFocus;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) respondToConfirmDialog(false);
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) completeConfirmDialogClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Confirm</T>
          </AlertDialogTitle>
          <AlertDialogDescription>{message}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose
            render={<Button variant="outline" size="sm" autoFocus={initialFocus === "cancel"} />}
          >
            <T>Cancel</T>
          </AlertDialogClose>
          {initialFocus === "confirm" && variant !== "destructive" ? (
            <AlertDialogAction size="sm" onClick={() => respondToConfirmDialog(true)}>
              <T>Confirm</T>
            </AlertDialogAction>
          ) : (
            <Button
              variant={variant === "destructive" ? "destructive" : "default"}
              size="sm"
              autoFocus={initialFocus === "confirm"}
              onClick={() => respondToConfirmDialog(true)}
            >
              <T>Confirm</T>
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
