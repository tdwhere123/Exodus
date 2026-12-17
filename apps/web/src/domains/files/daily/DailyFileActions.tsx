import { T } from "gt-react";
import type { WorkbenchDocument } from "@exodus/contracts/workspace";
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogPopup,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogClose,
} from "~/ui/overlays/alert-dialog";
import { Button } from "~/ui/primitives/button";

export type FileAction = "trash" | "restore" | "purge" | "export";

export function DailyFileActions({
  selected,
  trash,
  canWrite,
  busy,
  run,
}: {
  selected: readonly WorkbenchDocument[];
  trash: boolean;
  canWrite: boolean;
  busy: boolean;
  run: (action: FileAction) => void;
}) {
  const disabled = busy || !selected.length;
  if (!trash)
    return (
      <>
        <Button
          size="compact"
          variant="outline"
          disabled={busy || selected.length !== 1}
          onClick={() => run("export")}
        >
          <T>Export</T>
        </Button>
        {canWrite && (
          <Button
            size="compact"
            variant="ghost-destructive"
            disabled={disabled}
            onClick={() => run("trash")}
          >
            <T>Move to trash</T>
          </Button>
        )}
      </>
    );
  if (!canWrite) return null;
  return (
    <>
      <Button size="compact" variant="outline" disabled={disabled} onClick={() => run("restore")}>
        <T>Restore</T>
      </Button>
      <AlertDialog>
        <AlertDialogTrigger
          render={<Button size="compact" variant="ghost-destructive" disabled={disabled} />}
        >
          <T>Delete permanently</T>
        </AlertDialogTrigger>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Delete permanently?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>These files and their version histories cannot be recovered.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="max-h-48 overflow-auto break-all">
            {selected.map((d) => (
              <li key={d.documentId}>
                {d.ownerBotId} / {d.title}
              </li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <AlertDialogClose
              render={
                <Button variant="destructive" disabled={disabled} onClick={() => run("purge")} />
              }
            >
              <T>Delete permanently</T>
            </AlertDialogClose>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
