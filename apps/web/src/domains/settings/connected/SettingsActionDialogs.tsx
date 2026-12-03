import { T, useGT, Var } from "gt-react";
import { useState, type FormEvent } from "react";

import {
  findExistingAddProject,
  resolveAddProjectPath,
  type EnvironmentProject,
} from "@exodus/client-runtime/workspace";
import type { ServerProvider } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";

import { ensureLocalApi } from "~/host/localApi";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";

export interface AddProjectFolderDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly existingProjects: ReadonlyArray<EnvironmentProject>;
  readonly environmentId: EnvironmentId | null;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onSubmit: (workspaceRoot: string) => void;
}

export function AddProjectFolderDialog({
  open,
  onOpenChange,
  existingProjects,
  environmentId,
  submitting,
  error,
  onSubmit,
}: AddProjectFolderDialogProps) {
  const gt = useGT();
  const [rawPath, setRawPath] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const canBrowseNative = typeof window !== "undefined" && Boolean(window.desktopBridge);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setRawPath("");
      setLocalError(null);
    }
    onOpenChange(nextOpen);
  };

  const handleBrowse = async () => {
    const picked = await ensureLocalApi().dialogs.pickFolder(
      environmentId ? { targetEnvironmentId: environmentId } : undefined,
    );
    if (picked) {
      setRawPath(picked);
      setLocalError(null);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!environmentId) {
      setLocalError(gt("Connect to a workspace host before adding a project folder."));
      return;
    }
    const platform = typeof navigator !== "undefined" ? navigator.platform : "linux";
    const resolved = resolveAddProjectPath({ rawPath, platform });
    if (!resolved.ok) {
      setLocalError(resolved.error);
      return;
    }
    const duplicate = findExistingAddProject({
      projects: existingProjects,
      environmentId,
      path: resolved.path,
    });
    if (duplicate) {
      setLocalError(gt("Folder is already added as {name}.", { name: duplicate.title }));
      return;
    }
    setLocalError(null);
    onSubmit(resolved.path);
  };

  const displayError = localError ?? error;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Add project folder</T>
          </DialogTitle>
          <DialogDescription>
            <T>Enter an absolute local directory path on the active host.</T>
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <DialogPanel>
            <div className="flex items-center gap-2">
              <Input
                value={rawPath}
                onChange={(event) => {
                  setRawPath(event.target.value);
                  setLocalError(null);
                }}
                placeholder={gt("/path/to/project")}
                aria-label={gt("Project folder path")}
                disabled={submitting}
              />
              {canBrowseNative ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleBrowse()}
                  disabled={submitting}
                >
                  <T>Browse</T>
                </Button>
              ) : null}
            </div>
            {displayError ? (
              <p role="alert" className="text-xs text-(color:--ex-error)">
                {displayError}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="ghost" size="sm" />}>
              <T>Cancel</T>
            </DialogClose>
            <Button type="submit" size="sm" disabled={submitting || !environmentId}>
              <T>Add folder</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export interface ProviderConfigDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly provider: ServerProvider | null;
  readonly onToggleEnabled: (provider: ServerProvider, enabled: boolean) => Promise<void>;
}

export function ProviderConfigDialog({
  open,
  onOpenChange,
  environmentId,
  provider,
  onToggleEnabled,
}: ProviderConfigDialogProps) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);

  if (!provider) return null;
  const displayName = provider.displayName ?? provider.driver;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>
              Configure <Var>{displayName}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            {provider.message ?? gt("Manage runtime availability.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex items-center justify-between gap-3 rounded-(--ex-radius-card) bg-(--ex-well-bg) px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-sm font-medium text-(color:--ex-text)">
                <T>Enable provider</T>
              </div>
              <div className="text-xs text-(color:--ex-text-muted)">
                <T>Allow this runtime to serve models on the active host.</T>
              </div>
            </div>
            <Switch
              checked={provider.enabled}
              disabled={busy || !environmentId}
              aria-label={gt("Enable {name}", { name: displayName })}
              onCheckedChange={(checked) => {
                setBusy(true);
                void onToggleEnabled(provider, checked).finally(() => setBusy(false));
              }}
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button type="button" size="sm" variant="ghost" />}>
            <T>Done</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
