import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { WorkbenchFolderCommand, WorkbenchFolderResult } from "@exodus/contracts/workspace";
import { T, useGT, Var } from "gt-react";
import { useRef, useState, type ReactNode } from "react";
import { cn } from "~/ui/cn";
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
import { HostFolderBrowser } from "~/host/overlays/HostFolderBrowser";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { isDesktopPlatform } from "~/platform/platformBridge";

type Preview = Extract<WorkbenchFolderResult, { kind: "preview" }>;
type FolderFailureKind = Exclude<
  WorkbenchFolderResult["kind"],
  "preview" | "registered" | "registration_unknown"
>;

export interface AddProjectFolderGrantTarget {
  readonly botName: string;
  readonly defaultAccess?: "read" | "work";
}

function folderErrorMessage(kind: FolderFailureKind, gt: ReturnType<typeof useGT>): string {
  const messages: Record<FolderFailureKind, string> = {
    invalid: gt("Enter an absolute host folder path and a valid new folder name."),
    denied: gt("This session cannot register this folder."),
    conflict: gt(
      "The folder identity changed or the new folder already exists. Inspect the existing folder before confirming again.",
    ),
    failed: gt(
      "The host could not inspect or register this folder. Check the path and permissions.",
    ),
  };
  return messages[kind];
}

function isNewDirectoryPreview(result: Preview, creatingChild: boolean): boolean {
  return (
    creatingChild ||
    ("created" in result && (result as { readonly created?: boolean }).created === true)
  );
}

function FolderAccessSelector({
  botName,
  value,
  disabled,
  onChange,
}: {
  readonly botName: string;
  readonly value: "read" | "work";
  readonly disabled: boolean;
  readonly onChange: (next: "read" | "work") => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs font-medium text-(color:--ex-text-muted)">
        <T>
          Access for <Var>{botName}</Var>
        </T>
      </span>
      <div
        role="radiogroup"
        aria-label={gt("Folder access for {botName}", { botName })}
        className="inline-flex items-center gap-0.5 rounded-(--ex-radius-row) bg-(--ex-well-bg) p-0.5"
      >
        {(["read", "work"] as const).map((option) => {
          const selected = value === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(option)}
              className={cn(
                "inline-flex h-6 cursor-pointer items-center rounded-(--ex-radius-control) border-0 px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-55",
                selected
                  ? "bg-(--ex-surface) text-(color:--ex-text) shadow-(--ex-shadow-subtle)"
                  : "bg-transparent text-(color:--ex-text-muted) hover:text-(color:--ex-text)",
              )}
            >
              {option === "read" ? <T>Read-only</T> : <T>Read &amp; write</T>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function AddProjectFolderDialog(p: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly description?: ReactNode | undefined;
  readonly grantTarget?: AddProjectFolderGrantTarget | undefined;
  readonly onRegistered?:
    | ((folder: {
        readonly projectId: ProjectId;
        readonly workspaceRoot: string;
        readonly created: boolean;
        readonly access?: "read" | "work";
      }) => void)
    | undefined;
  readonly onSubmit: (input: WorkbenchFolderCommand) => Promise<WorkbenchFolderResult>;
}) {
  const gt = useGT();
  const defaultAccess = p.grantTarget?.defaultAccess ?? "work";
  const [path, setPath] = useState("");
  const [childName, setChildName] = useState("");
  const [access, setAccess] = useState<"read" | "work">(defaultAccess);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [unknownRoot, setUnknownRoot] = useState<string | null>(null);
  const [registered, setRegistered] = useState(false);
  const pending = useRef(false);

  const edit = () => {
    setPreview(null);
    setFeedback("");
    setUnknownRoot(null);
    setRegistered(false);
  };
  const resetForm = () => {
    edit();
    setPath("");
    setChildName("");
    setAccess(defaultAccess);
  };

  const submit = async () => {
    if (pending.current || !p.environmentId) return;
    pending.current = true;
    setBusy(true);
    setFeedback("");
    const creatingChild = !unknownRoot && childName.trim().length > 0;
    const choice = unknownRoot
      ? { path: unknownRoot }
      : { path, ...(childName ? { childName } : {}) };
    let confirmingRoot = preview?.workspaceRoot ?? null;
    try {
      let result = await p.onSubmit(
        preview
          ? { action: "confirm", ...choice, identity: preview.identity }
          : { action: "inspect", ...choice },
      );
      setPreview(null);
      if (
        !preview &&
        !unknownRoot &&
        p.grantTarget &&
        result.kind === "preview" &&
        !isNewDirectoryPreview(result, creatingChild)
      ) {
        confirmingRoot = result.workspaceRoot;
        result = await p.onSubmit({
          action: "confirm",
          ...choice,
          identity: result.identity,
        });
      }
      if (result.kind === "preview") {
        setPreview(result);
      } else if (result.kind === "registered") {
        if (p.onRegistered) {
          const chosenAccess = p.grantTarget ? access : undefined;
          resetForm();
          p.onOpenChange(false);
          p.onRegistered({
            projectId: result.projectId,
            workspaceRoot: result.workspaceRoot,
            created: result.created,
            ...(chosenAccess !== undefined ? { access: chosenAccess } : {}),
          });
        } else {
          setRegistered(true);
          setFeedback(
            gt("Folder registered. Bot access and conversation work locations are unchanged."),
          );
        }
      } else if (result.kind === "registration_unknown") {
        setUnknownRoot(confirmingRoot ?? choice.path);
        setFeedback(
          gt(
            "Registration could not be verified. Check the existing folder before confirming registration again.",
          ),
        );
      } else {
        setFeedback(folderErrorMessage(result.kind, gt));
      }
    } catch {
      if (confirmingRoot) setUnknownRoot(confirmingRoot);
      setPreview(null);
      setFeedback(
        gt("Could not check folder registration. Inspect the folder again before retrying."),
      );
    }
    pending.current = false;
    setBusy(false);
  };

  return (
    <Dialog
      open={p.open}
      onOpenChange={(open) => {
        if (pending.current) return;
        if (!open) resetForm();
        p.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Add project folder</T>
          </DialogTitle>
          <DialogDescription>
            {p.description ?? (
              <T>
                Register an existing folder or create a folder on the active host. Registration does
                not grant Bot access or switch a conversation.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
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
                {isDesktopPlatform() ? (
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
              </div>
              {p.open && p.environmentId ? (
                <HostFolderBrowser
                  environmentId={p.environmentId}
                  selectedPath={path}
                  disabled={busy || registered}
                  onSelectPath={(nextPath) => {
                    edit();
                    setPath(nextPath);
                  }}
                />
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
              {p.grantTarget ? (
                <FolderAccessSelector
                  botName={p.grantTarget.botName}
                  value={access}
                  disabled={busy || registered}
                  onChange={setAccess}
                />
              ) : null}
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
                resetForm();
                p.onOpenChange(false);
              }}
            >
              {registered ? <T>Done</T> : <T>Cancel</T>}
            </Button>
            {!registered ? (
              <Button type="submit" disabled={busy || !p.environmentId || !path}>
                {preview ? (
                  p.grantTarget ? (
                    <T>Confirm &amp; switch</T>
                  ) : (
                    <T>Confirm registration</T>
                  )
                ) : unknownRoot ? (
                  <T>Check registration</T>
                ) : p.grantTarget ? (
                  <T>Add &amp; switch</T>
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
