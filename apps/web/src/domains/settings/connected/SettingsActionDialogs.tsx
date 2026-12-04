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
import { useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { Check, Copy, GoogleLogo } from "~/ui/icons";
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
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { Switch } from "~/ui/primitives/switch";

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

export type ProviderInstanceCompactionOverride =
  | "default"
  | "onReturn"
  | "beforeCacheExpires"
  | "off";

export interface ProviderConfigDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly provider: ServerProvider | null;
  readonly idleCompactionOverride?: ProviderInstanceCompactionOverride | undefined;
  readonly onToggleEnabled: (provider: ServerProvider, enabled: boolean) => Promise<void>;
  readonly onChangeIdleCompaction?:
    | ((provider: ServerProvider, mode: ProviderInstanceCompactionOverride) => Promise<void>)
    | undefined;
}

export function ProviderConfigDialog({
  open,
  onOpenChange,
  environmentId,
  provider,
  idleCompactionOverride = "default",
  onToggleEnabled,
  onChangeIdleCompaction,
}: ProviderConfigDialogProps) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);

  if (!provider) return null;
  const displayName = provider.displayName ?? provider.driver;

  const compactionLabel = (mode: ProviderInstanceCompactionOverride) => {
    switch (mode) {
      case "default":
        return gt("Use host default");
      case "onReturn":
        return gt("When you return");
      case "beforeCacheExpires":
        return gt("Before cache expires");
      case "off":
        return gt("Never");
    }
  };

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
            {provider.message ?? gt("Manage runtime availability and instance defaults.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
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

            {onChangeIdleCompaction ? (
              <div className="flex items-center justify-between gap-3 rounded-(--ex-radius-card) bg-(--ex-well-bg) px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-(color:--ex-text)">
                    <T>Idle compaction override</T>
                  </div>
                  <div className="text-xs text-(color:--ex-text-muted)">
                    <T>Override the host compaction policy for this provider instance.</T>
                  </div>
                </div>
                <Select
                  value={idleCompactionOverride}
                  disabled={busy || !environmentId}
                  onValueChange={(value) => {
                    if (
                      value === "default" ||
                      value === "onReturn" ||
                      value === "beforeCacheExpires" ||
                      value === "off"
                    ) {
                      setBusy(true);
                      void onChangeIdleCompaction(provider, value).finally(() => setBusy(false));
                    }
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Idle compaction override")}>
                    <SelectValue>{compactionLabel(idleCompactionOverride)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="default">
                      <T>Use host default</T>
                    </SelectItem>
                    <SelectItem value="onReturn">
                      <T>When you return</T>
                    </SelectItem>
                    <SelectItem value="beforeCacheExpires">
                      <T>Before cache expires</T>
                    </SelectItem>
                    <SelectItem value="off">
                      <T>Never</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-3 rounded-(--ex-radius-card) bg-(--ex-well-bg) px-3.5 py-2.5 text-xs text-(color:--ex-text-muted)">
              <span>
                <T>
                  Driver: <Var>{provider.driver}</Var> · Models: <Var>{provider.models.length}</Var>
                </T>
              </span>
              {provider.version ? (
                <span data-slot="settings-mono-value">{provider.version}</span>
              ) : null}
            </div>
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

export interface IssuedPairingCredential {
  readonly credential: string;
  readonly expiresAt: string;
  readonly pairingUrl: string | null;
}

export interface PairNewClientDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onIssueCredential: (
    label: string,
  ) => Promise<
    | ({ readonly ok: true } & IssuedPairingCredential)
    | { readonly ok: false; readonly message: string }
  >;
}

export function PairNewClientDialog({
  open,
  onOpenChange,
  onIssueCredential,
}: PairNewClientDialogProps) {
  const gt = useGT();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedPairingCredential | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setLabel("");
      setError(null);
      setIssued(null);
    }
    onOpenChange(nextOpen);
  };

  const handleGenerate = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    void onIssueCredential(label.trim())
      .then((outcome) => {
        if (!outcome.ok) {
          setError(outcome.message);
          return;
        }
        setIssued({
          credential: outcome.credential,
          expiresAt: outcome.expiresAt,
          pairingUrl: outcome.pairingUrl,
        });
      })
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Pair new client</T>
          </DialogTitle>
          <DialogDescription>
            <T>Generate a one-time pairing credential to connect another browser or device.</T>
          </DialogDescription>
        </DialogHeader>
        {issued ? (
          <>
            <DialogPanel>
              <div className="flex flex-col gap-3">
                <div className="rounded-(--ex-radius-card) bg-(--ex-well-bg) p-3">
                  <div className="mb-1 text-xs text-(color:--ex-text-muted)">
                    <T>One-time pairing credential</T>
                  </div>
                  <code data-slot="settings-mono-value" className="block break-all text-xs">
                    {issued.pairingUrl ?? issued.credential}
                  </code>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-(color:--ex-text-muted)">
                  <span>
                    <T>
                      Expires <Var>{issued.expiresAt}</Var>
                    </T>
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() =>
                      copyToClipboard(issued.pairingUrl ?? issued.credential, undefined)
                    }
                  >
                    {isCopied ? (
                      <>
                        <Check size={12} weight="regular" aria-hidden="true" />
                        <T>Copied</T>
                      </>
                    ) : (
                      <>
                        <Copy size={12} weight="regular" aria-hidden="true" />
                        <T>Copy</T>
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button type="button" size="sm" variant="default" />}>
                <T>Done</T>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={handleGenerate}>
            <DialogPanel>
              <div className="flex flex-col gap-2">
                <Input
                  value={label}
                  onValueChange={setLabel}
                  placeholder={gt("Device label (optional, e.g. Work iPad)")}
                  aria-label={gt("Device label")}
                  disabled={busy}
                />
                {error ? (
                  <p role="alert" className="text-xs text-(color:--ex-error)">
                    {error}
                  </p>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button type="button" size="sm" variant="ghost" />}>
                <T>Cancel</T>
              </DialogClose>
              <Button type="submit" size="sm" disabled={busy}>
                <T>Generate code</T>
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogPopup>
    </Dialog>
  );
}

export interface LocalGoogleSignInDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmitOAuth?:
    | ((input: {
        readonly clientId: string;
      }) => Promise<{ readonly ok: boolean; readonly error?: string }> | void)
    | undefined;
}

export function LocalGoogleSignInDialog({
  open,
  onOpenChange,
  onSubmitOAuth,
}: LocalGoogleSignInDialogProps) {
  const gt = useGT();
  const [clientId, setClientId] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setFeedback(null);
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = clientId.trim();
    if (!trimmed) {
      setFeedback(gt("Enter a Google OAuth desktop client ID to continue."));
      return;
    }
    if (!onSubmitOAuth) {
      setFeedback(
        gt(
          "Local Google OAuth sign-in requires host account support. Save your client ID once host Google OAuth RPCs are enabled.",
        ),
      );
      return;
    }
    setBusy(true);
    setFeedback(null);
    void Promise.resolve(onSubmitOAuth({ clientId: trimmed }))
      .then((result) => {
        if (result && !result.ok) {
          setFeedback(result.error ?? gt("Could not start Google sign-in."));
          return;
        }
        onOpenChange(false);
      })
      .catch((error) => {
        setFeedback(error instanceof Error ? error.message : gt("Could not start Google sign-in."));
      })
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <GoogleLogo size={16} weight="regular" aria-hidden="true" />
              <T>Sign in with Google</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Connect your Google account locally to sync your display name, email, and profile
              photo without requiring managed cloud relay.
            </T>
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <DialogPanel>
            <div className="flex flex-col gap-2">
              <Input
                value={clientId}
                onValueChange={(next) => {
                  setClientId(next);
                  setFeedback(null);
                }}
                font="mono"
                placeholder={gt("xxxx.apps.googleusercontent.com")}
                aria-label={gt("Google OAuth Client ID")}
                disabled={busy}
              />
              {feedback ? (
                <p role="status" className="text-xs text-(color:--ex-text-muted)">
                  {feedback}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" size="sm" variant="ghost" />}>
              <T>Cancel</T>
            </DialogClose>
            <Button type="submit" size="sm" disabled={busy}>
              <T>Continue with Google</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
