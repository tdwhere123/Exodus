import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { WorkbenchFolderCommand, WorkbenchFolderResult } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "~/ui/overlays/dialog";
import { ensureLocalApi } from "~/host/localApi";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

type Preview = Extract<WorkbenchFolderResult, { kind: "preview" }>;

export function AddProjectFolderDialog(p: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly onSubmit: (input: WorkbenchFolderCommand) => Promise<WorkbenchFolderResult>;
}) {
  const gt = useGT();
  const [path, setPath] = useState("");
  const [childName, setChildName] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [unknownRoot, setUnknownRoot] = useState<string | null>(null);
  const [registered, setRegistered] = useState(false);
  const pending = useRef(false);

  const submit = async () => {
    if (pending.current || !p.environmentId) return;
    pending.current = true;
    setBusy(true);
    setFeedback("");
    const choice = unknownRoot
      ? { path: unknownRoot }
      : { path, ...(childName ? { childName } : {}) };
    try {
      const result = await p.onSubmit(
        preview
          ? { action: "confirm", ...choice, identity: preview.identity }
          : { action: "inspect", ...choice },
      );
      setPreview(null);
      if (result.kind === "preview") setPreview(result);
      else if (result.kind === "registered") {
        setRegistered(true);
        setFeedback(
          gt("Folder registered. Bot access and conversation work locations are unchanged."),
        );
      } else if (result.kind === "registration_unknown") {
        setUnknownRoot(preview?.workspaceRoot ?? choice.path);
        setFeedback(
          gt(
            "Registration could not be verified. Check the existing folder before confirming registration again.",
          ),
        );
      } else {
        const messages = {
          invalid: gt("Enter an absolute host folder path and a valid new folder name."),
          denied: gt("This session cannot register this folder."),
          conflict: gt(
            "The folder identity changed or the new folder already exists. Inspect the existing folder before confirming again.",
          ),
          failed: gt(
            "The host could not inspect or register this folder. Check the path and permissions.",
          ),
        };
        setFeedback(messages[result.kind]);
      }
    } catch {
      if (preview) setUnknownRoot(preview.workspaceRoot);
      setPreview(null);
      setFeedback(
        gt("Could not check folder registration. Inspect the folder again before retrying."),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const edit = () => {
    setPreview(null);
    setFeedback("");
    setUnknownRoot(null);
    setRegistered(false);
  };
  return (
    <Dialog
      open={p.open}
      onOpenChange={(open) => {
        if (pending.current) return;
        if (!open) {
          edit();
          setPath("");
          setChildName("");
        }
        p.onOpenChange(open);
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Add project folder</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Register an existing folder or create a folder on the active host. Registration does
              not grant Bot access or switch a conversation.
            </T>
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <Input
                aria-label={gt("Existing folder or parent path")}
                placeholder={gt("/path/to/folder")}
                value={path}
                disabled={busy || registered}
                onChange={(event) => {
                  edit();
                  setPath(event.target.value);
                }}
              />
              {typeof window !== "undefined" && window.desktopBridge ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy || registered}
                  onClick={() => {
                    void ensureLocalApi()
                      .dialogs.pickFolder(
                        p.environmentId ? { targetEnvironmentId: p.environmentId } : undefined,
                      )
                      .then((folder) => {
                        if (folder && !pending.current) {
                          edit();
                          setPath(folder);
                        }
                      })
                      .catch(() => setFeedback(gt("Could not open the folder picker.")));
                  }}
                >
                  <T>Browse</T>
                </Button>
              ) : null}
              <Input
                aria-label={gt("New folder name (optional)")}
                placeholder={gt("New folder name (optional)")}
                value={childName}
                disabled={busy || registered}
                onChange={(event) => {
                  edit();
                  setChildName(event.target.value);
                }}
              />
              {preview ? (
                <p role="status">
                  {gt("Confirm folder registration for {path}.", { path: preview.workspaceRoot })}
                </p>
              ) : null}
              {unknownRoot ? (
                <p>{gt("Check registration at {path}.", { path: unknownRoot })}</p>
              ) : null}
              {feedback ? <p role={registered ? "status" : "alert"}>{feedback}</p> : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                edit();
                setPath("");
                setChildName("");
                p.onOpenChange(false);
              }}
            >
              {registered ? <T>Done</T> : <T>Cancel</T>}
            </Button>
            {!registered ? (
              <Button type="submit" disabled={busy || !p.environmentId || !path}>
                {preview ? (
                  <T>Confirm registration</T>
                ) : unknownRoot ? (
                  <T>Check registration</T>
                ) : (
                  <T>Inspect folder</T>
                )}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
