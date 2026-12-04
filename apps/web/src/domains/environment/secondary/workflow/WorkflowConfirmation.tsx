import { T } from "gt-react";
import type { ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "~/ui/overlays/alert-dialog";
import { Button } from "~/ui/primitives/button";

export function WorkflowConfirmation({
  label,
  description,
  disabled,
  destructive = false,
  onConfirm,
}: {
  readonly label: ReactNode;
  readonly description: ReactNode;
  readonly disabled: boolean;
  readonly destructive?: boolean;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button size="compact" variant="outline" disabled={disabled} />}>
        {label}
      </AlertDialogTrigger>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{label}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Go back</T>
          </AlertDialogClose>
          <AlertDialogClose
            render={
              <Button
                variant={destructive ? "destructive" : "default"}
                disabled={disabled}
                onClick={onConfirm}
              />
            }
          >
            {label}
          </AlertDialogClose>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
