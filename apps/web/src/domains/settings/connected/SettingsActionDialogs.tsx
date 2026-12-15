import {
  findExistingAddProject,
  resolveAddProjectPath,
  type EnvironmentProject,
} from "@exodus/client-runtime/workspace";
import { GoogleSignInInput, type ServerProvider } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import { useState, type FormEvent, type ReactNode } from "react";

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
import { InsetGroup } from "~/ui/form/InsetGroup";
import { SettingsSelectRow, SettingsSwitchRow } from "../fields/SettingsFields";

function Modal(p: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  onSubmit?: (e: FormEvent) => void;
  submitLabel?: ReactNode;
  submitDisabled?: boolean;
  feedback?: string | null;
  feedbackRole?: "alert" | "status";
  doneVariant?: "ghost" | "default";
  children: ReactNode;
}) {
  const role = p.feedbackRole ?? "alert";
  const body = (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-3">
          {p.children}
          {p.feedback ? (
            <p
              role={role}
              className={`text-xs ${role === "status" ? "text-(color:--ex-text-muted)" : "text-(color:--ex-error)"}`}
            >
              {p.feedback}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose
          render={
            <Button
              type="button"
              size="sm"
              variant={p.onSubmit ? "ghost" : (p.doneVariant ?? "ghost")}
            />
          }
        >
          {p.onSubmit ? <T>Cancel</T> : <T>Done</T>}
        </DialogClose>
        {p.onSubmit ? (
          <Button type="submit" size="sm" disabled={p.submitDisabled}>
            {p.submitLabel}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
  return (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogDescription>{p.description}</DialogDescription>
        </DialogHeader>
        {p.onSubmit ? <form onSubmit={p.onSubmit}>{body}</form> : body}
      </DialogPopup>
    </Dialog>
  );
}

export function AddProjectFolderDialog(p: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly existingProjects: ReadonlyArray<EnvironmentProject>;
  readonly environmentId: EnvironmentId | null;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onSubmit: (workspaceRoot: string) => void;
}) {
  const gt = useGT();
  const [rawPath, setRawPath] = useState("");
  const [dlgErr, setDlgErr] = useState<string | null>(null);
  const canBrowse = typeof window !== "undefined" && Boolean(window.desktopBridge);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!p.environmentId)
      return setDlgErr(gt("Connect to a workspace host before adding a project folder."));
    const resolved = resolveAddProjectPath({
      rawPath,
      platform: typeof navigator !== "undefined" ? navigator.platform : "linux",
    });
    if (!resolved.ok) return setDlgErr(resolved.error);
    const dup = findExistingAddProject({
      projects: p.existingProjects,
      environmentId: p.environmentId,
      path: resolved.path,
    });
    if (dup) return setDlgErr(gt("Folder is already added as {name}.", { name: dup.title }));
    setDlgErr(null);
    p.onSubmit(resolved.path);
  };

  return (
    <Modal
      open={p.open}
      onOpenChange={(next) => {
        if (!next) {
          setRawPath("");
          setDlgErr(null);
        }
        p.onOpenChange(next);
      }}
      title={<T>Add project folder</T>}
      description={<T>Enter an absolute local directory path on the active host.</T>}
      onSubmit={onSubmit}
      submitLabel={<T>Add folder</T>}
      submitDisabled={p.submitting || !p.environmentId}
      feedback={dlgErr ?? p.error}
    >
      <div className="flex items-center gap-2">
        <Input
          value={rawPath}
          onChange={(e) => {
            setRawPath(e.target.value);
            setDlgErr(null);
          }}
          placeholder={gt("/path/to/project")}
          aria-label={gt("Project folder path")}
          disabled={p.submitting}
        />
        {canBrowse ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={p.submitting}
            onClick={() =>
              void ensureLocalApi()
                .dialogs.pickFolder(
                  p.environmentId ? { targetEnvironmentId: p.environmentId } : undefined,
                )
                .then((dir) => {
                  if (dir) {
                    setRawPath(dir);
                    setDlgErr(null);
                  }
                })
            }
          >
            <T>Browse</T>
          </Button>
        ) : null}
      </div>
    </Modal>
  );
}

export type ProviderInstanceCompactionOverride =
  | "default"
  | "onReturn"
  | "beforeCacheExpires"
  | "off";

export function ProviderConfigDialog(p: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly provider: ServerProvider | null;
  readonly idleCompactionOverride?: ProviderInstanceCompactionOverride | undefined;
  readonly onToggleEnabled: (provider: ServerProvider, enabled: boolean) => Promise<void> | void;
  readonly onChangeIdleCompaction?:
    | ((provider: ServerProvider, mode: ProviderInstanceCompactionOverride) => Promise<void> | void)
    | undefined;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const provider = p.provider;
  if (!provider) return null;
  const displayName = provider.displayName ?? provider.driver;
  const run = (fn: () => Promise<void> | void) => {
    setBusy(true);
    void Promise.resolve(fn()).finally(() => setBusy(false));
  };

  return (
    <Modal
      open={p.open}
      onOpenChange={p.onOpenChange}
      title={
        <T>
          Configure <Var>{displayName}</Var>
        </T>
      }
      description={provider.message ?? gt("Manage runtime availability and instance defaults.")}
    >
      <InsetGroup>
        <SettingsSwitchRow
          label={<T>Enable provider</T>}
          description={<T>Allow this runtime to serve models on the active host.</T>}
          checked={provider.enabled}
          disabled={busy || !p.environmentId}
          switchAriaLabel={gt("Enable {name}", { name: displayName })}
          onCheckedChange={(c) => run(() => p.onToggleEnabled(provider, c))}
        />
        {p.onChangeIdleCompaction ? (
          <SettingsSelectRow<ProviderInstanceCompactionOverride>
            label={<T>Idle compaction override</T>}
            description={<T>Override the host compaction policy for this provider instance.</T>}
            ariaLabel={gt("Idle compaction override")}
            triggerSlot="select-trigger"
            value={p.idleCompactionOverride ?? "default"}
            disabled={busy || !p.environmentId}
            options={[
              ["default", <T key="default">Use host default</T>],
              ["onReturn", <T key="onReturn">When you return</T>],
              ["beforeCacheExpires", <T key="beforeCacheExpires">Before cache expires</T>],
              ["off", <T key="off">Never</T>],
            ]}
            onValueChange={(mode) => run(() => p.onChangeIdleCompaction!(provider, mode))}
          />
        ) : null}
      </InsetGroup>
      <div className="flex items-center justify-between gap-3 rounded-(--ex-radius-card) bg-(--ex-well-bg) px-3.5 py-2.5 text-xs text-(color:--ex-text-muted)">
        <span>
          <T>
            Driver: <Var>{provider.driver}</Var> · Models: <Var>{provider.models.length}</Var>
          </T>
        </span>
        {provider.version ? <span data-slot="settings-mono-value">{provider.version}</span> : null}
      </div>
    </Modal>
  );
}

export interface IssuedPairingCredential {
  readonly credential: string;
  readonly expiresAt: string;
  readonly pairingUrl: string | null;
}

export function PairNewClientDialog(p: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onIssueCredential: (
    label: string,
  ) => Promise<
    | ({ readonly ok: true } & IssuedPairingCredential)
    | { readonly ok: false; readonly message: string }
  >;
}) {
  const gt = useGT();
  const [s, setS] = useState({
    label: "",
    busy: false,
    error: null as string | null,
    issued: null as IssuedPairingCredential | null,
  });
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const CopyIcon = isCopied ? Check : Copy;

  return (
    <Modal
      open={p.open}
      onOpenChange={(next) => {
        if (!next) setS({ label: "", busy: false, error: null, issued: null });
        p.onOpenChange(next);
      }}
      title={<T>Pair new client</T>}
      description={
        <T>Generate a one-time pairing credential to connect another browser or device.</T>
      }
      {...(s.issued
        ? { doneVariant: "default" as const }
        : {
            submitLabel: <T>Generate code</T>,
            submitDisabled: s.busy,
            feedback: s.error,
            onSubmit: (e: FormEvent) => {
              e.preventDefault();
              setS((c) => ({ ...c, busy: true, error: null }));
              void p.onIssueCredential(s.label.trim()).then((out) =>
                setS((c) => ({
                  ...c,
                  busy: false,
                  ...(out.ok ? { issued: out } : { error: out.message }),
                })),
              );
            },
          })}
    >
      {!s.issued ? (
        <Input
          value={s.label}
          onValueChange={(label) => setS((c) => ({ ...c, label }))}
          placeholder={gt("Device label (optional, e.g. Work iPad)")}
          aria-label={gt("Device label")}
          disabled={s.busy}
        />
      ) : (
        <>
          <div className="rounded-(--ex-radius-card) bg-(--ex-well-bg) p-3">
            <div className="mb-1 text-xs text-(color:--ex-text-muted)">
              <T>One-time pairing credential</T>
            </div>
            <code data-slot="settings-mono-value" className="block break-all text-xs">
              {s.issued.pairingUrl ?? s.issued.credential}
            </code>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs text-(color:--ex-text-muted)">
            <span>
              {(() => {
                const issued = s.issued;
                return (
                  <T>
                    Expires <Var>{issued.expiresAt}</Var>
                  </T>
                );
              })()}
            </span>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() =>
                copyToClipboard(s.issued?.pairingUrl ?? s.issued?.credential ?? "", undefined)
              }
            >
              <CopyIcon size={12} weight="regular" aria-hidden="true" />
              {isCopied ? <T>Copied</T> : <T>Copy</T>}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

const isGoogleSignInInput = Schema.is(GoogleSignInInput);

export function LocalGoogleSignInDialog(p: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmitOAuth?:
    | ((input: {
        readonly clientId: string;
      }) => Promise<{ readonly ok: boolean; readonly error?: string }> | void)
    | undefined;
}) {
  const gt = useGT();
  const [s, setS] = useState({ clientId: "", busy: false, feedback: null as string | null });
  const patch = (u: Partial<typeof s>) => setS((c) => ({ ...c, ...u }));

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const clientId = s.clientId.trim();
    if (!isGoogleSignInInput({ clientId }))
      return patch({ feedback: gt("Enter a Google OAuth desktop client ID to continue.") });
    if (!p.onSubmitOAuth)
      return patch({
        feedback: gt(
          "Local Google OAuth sign-in requires host account support. Save your client ID once host Google OAuth RPCs are enabled.",
        ),
      });
    patch({ busy: true, feedback: null });
    try {
      const res = await p.onSubmitOAuth({ clientId });
      patch({
        busy: false,
        ...(res && !res.ok ? { feedback: res.error ?? gt("Could not start Google sign-in.") } : {}),
      });
      if (!res || res.ok) p.onOpenChange(false);
    } catch (err) {
      patch({
        busy: false,
        feedback: err instanceof Error ? err.message : gt("Could not start Google sign-in."),
      });
    }
  };

  return (
    <Modal
      open={p.open}
      onOpenChange={(next) => {
        if (!next) setS((c) => ({ ...c, feedback: null }));
        p.onOpenChange(next);
      }}
      title={
        <span className="inline-flex items-center gap-2">
          <GoogleLogo size={16} weight="regular" aria-hidden="true" />
          <T>Sign in with Google</T>
        </span>
      }
      description={
        <T>
          Enter a public Desktop app client ID from Google Cloud. This host saves the ID and
          requests your name, email and photo only. Gmail connects separately. Never enter a client
          secret.
        </T>
      }
      onSubmit={(e) => void onSubmit(e)}
      submitLabel={<T>Continue with Google</T>}
      submitDisabled={s.busy}
      feedback={s.feedback}
      feedbackRole="alert"
    >
      <Input
        value={s.clientId}
        onValueChange={(clientId) => setS((c) => ({ ...c, clientId, feedback: null }))}
        font="mono"
        placeholder={gt("xxxx.apps.googleusercontent.com")}
        aria-label={gt("Google OAuth Client ID")}
        disabled={s.busy}
      />
    </Modal>
  );
}
