import { T, useGT } from "gt-react";
import { useState } from "react";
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
import { Input } from "~/ui/primitives/input";

export type FileAction = "trash" | "restore" | "purge" | "export" | "forgetMissing" | "resumeMove";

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
  run: (action: FileAction, names?: ReadonlyMap<string, string>) => void;
}) {
  const gt = useGT();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const disabled = busy || !selected.length;
  if (selected.some((file) => file.pendingMove)) {
    return (
      canWrite && (
        <Button
          size="compact"
          variant="outline"
          disabled={busy || selected.some((file) => !file.pendingMove)}
          onClick={() => run("resumeMove")}
        >
          <T>Resume interrupted operation</T>
        </Button>
      )
    );
  }
  const missing = selected.some((file) => file.byteSize === null);
  if (!trash && !missing)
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
  const mixed = missing && selected.some((file) => file.byteSize !== null);
  const label = missing ? gt("Remove missing records") : gt("Delete permanently");
  return (
    <>
      {!missing && (
        <AlertDialog>
          <AlertDialogTrigger
            render={<Button size="compact" variant="outline" disabled={disabled} />}
          >
            <T>Restore</T>
          </AlertDialogTrigger>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                <T>Restore documents</T>
              </AlertDialogTitle>
              <AlertDialogDescription>
                <T>
                  Choose a different name if a file already exists. Existing files are never
                  replaced.
                </T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="grid max-h-48 gap-2 overflow-auto">
              {selected.map((d) => (
                <label key={d.documentId}>
                  {d.title}
                  <Input
                    aria-label={gt("Restore name for {name}", { name: d.title })}
                    value={names.get(d.documentId) ?? d.title}
                    onChange={(event) =>
                      setNames(new Map(names).set(d.documentId, event.currentTarget.value))
                    }
                  />
                </label>
              ))}
            </div>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <AlertDialogClose
                render={
                  <Button
                    disabled={
                      disabled || selected.some((d) => !(names.get(d.documentId) ?? d.title).trim())
                    }
                    onClick={() => run("restore", names)}
                  />
                }
              >
                <T>Restore</T>
              </AlertDialogClose>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      )}
      <AlertDialog>
        <AlertDialogTrigger
          render={
            <Button size="compact" variant="ghost-destructive" disabled={disabled || mixed} />
          }
        >
          {label}
        </AlertDialogTrigger>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {missing ? gt("Remove missing records?") : gt("Delete permanently?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {missing
                ? gt(
                    "Only records and their version histories will be removed. No file will be deleted. If a file has returned, its record is kept.",
                  )
                : gt("These files and their version histories cannot be recovered.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="max-h-48 overflow-auto break-all">
            {selected.map((d) => (
              <li key={d.documentId}>
                {d.ownerBotId} / {d.title} · {d.documentId}
              </li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <AlertDialogClose
              render={
                <Button
                  variant="destructive"
                  disabled={disabled || mixed}
                  onClick={() => run(missing ? "forgetMissing" : "purge")}
                />
              }
            >
              {label}
            </AlertDialogClose>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
