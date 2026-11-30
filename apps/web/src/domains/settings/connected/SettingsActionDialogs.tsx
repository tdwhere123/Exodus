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
import { serverEnvironment } from "~/state/server";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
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
                  variant="outline"
                  onClick={() => void handleBrowse()}
                  disabled={submitting}
                >
                  <T>Browse</T>
                </Button>
              ) : null}
            </div>
            {displayError ? (
              <p role="alert" className="text-xs text-(--ex-danger)">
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
  readonly onRefresh: () => void;
}

export function ProviderConfigDialog({
  open,
  onOpenChange,
  environmentId,
  provider,
  onToggleEnabled,
  onRefresh,
}: ProviderConfigDialogProps) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [credentialValues, setCredentialValues] = useState<Record<string, string>>({});
  const [terminalReply, setTerminalReply] = useState("");
  const [callbackUrl, setCallbackUrl] = useState("");

  const authQuery = useEnvironmentQuery(
    open && environmentId && provider
      ? serverEnvironment.providerAuthState({
          environmentId,
          input: { instanceId: provider.instanceId },
        })
      : null,
  );
  const startAuth = useAtomCommand(serverEnvironment.startProviderAuth, { reportFailure: false });
  const respondAuth = useAtomCommand(serverEnvironment.respondProviderAuth, {
    reportFailure: false,
  });
  const completeAuth = useAtomCommand(serverEnvironment.completeProviderAuth, {
    reportFailure: false,
  });
  const cancelAuth = useAtomCommand(serverEnvironment.cancelProviderAuth, { reportFailure: false });
  const logoutAuth = useAtomCommand(serverEnvironment.logoutProviderAuth, { reportFailure: false });

  if (!provider) return null;

  const displayName = provider.displayName ?? provider.driver;
  const authState = authQuery.data;
  const interaction = authState?.interaction ?? null;
  const flowId = authState?.flowId ?? null;

  const runAuthCommand = async (
    fn: () => Promise<{ readonly _tag: string }>,
    failureCopy: string,
  ) => {
    try {
      const result = await fn();
      if (result._tag === "Failure") {
        setDialogError(failureCopy);
      } else {
        onRefresh();
      }
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : failureCopy);
    }
  };

  const runAction = async (fn: () => Promise<{ readonly _tag: string }>, failureCopy: string) => {
    setBusy(true);
    setDialogError(null);
    await runAuthCommand(fn, failureCopy).finally(() => setBusy(false));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setDialogError(null);
          setCredentialValues({});
          setTerminalReply("");
          setCallbackUrl("");
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>
              Configure <Var>{displayName}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            {provider.message ??
              provider.auth.label ??
              gt("Manage runtime availability and authentication.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex items-center justify-between gap-3 rounded-lg border border-(--ex-border) px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-sm font-medium text-(--ex-text)">
                <T>Enable provider</T>
              </div>
              <div className="text-xs text-(--ex-text-muted)">
                <T>Allow this runtime to serve models on the active host.</T>
              </div>
            </div>
            <Switch
              checked={provider.enabled}
              disabled={busy || !environmentId}
              aria-label={gt("Enable {name}", { name: displayName })}
              onCheckedChange={(checked) => {
                setBusy(true);
                setDialogError(null);
                void onToggleEnabled(provider, checked).finally(() => setBusy(false));
              }}
            />
          </div>

          {provider.setup?.canAuthenticate ? (
            <div className="flex flex-col gap-2 rounded-lg border border-(--ex-border) px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-medium text-(--ex-text)">
                  {authState ? (
                    <T>
                      Authentication status: <Var>{authState.phase}</Var>
                    </T>
                  ) : (
                    <T>Authentication</T>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {provider.auth.status === "authenticated" ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busy || !environmentId}
                      onClick={() => {
                        if (!environmentId) return;
                        void runAction(
                          () =>
                            logoutAuth({
                              environmentId,
                              input: { instanceId: provider.instanceId },
                            }),
                          gt("Could not sign out of provider."),
                        );
                      }}
                    >
                      <T>Sign out</T>
                    </Button>
                  ) : null}
                  {flowId ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted"
                      disabled={busy || !environmentId}
                      onClick={() => {
                        if (!environmentId) return;
                        void runAction(
                          () =>
                            cancelAuth({
                              environmentId,
                              input: { instanceId: provider.instanceId, flowId },
                            }),
                          gt("Could not cancel provider authentication."),
                        );
                      }}
                    >
                      <T>Cancel flow</T>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busy || !environmentId}
                      onClick={() => {
                        if (!environmentId) return;
                        void runAction(
                          () =>
                            startAuth({
                              environmentId,
                              input: { instanceId: provider.instanceId },
                            }),
                          gt("Could not start provider authentication."),
                        );
                      }}
                    >
                      <T>Authenticate</T>
                    </Button>
                  )}
                </div>
              </div>

              {authState?.methods && authState.methods.length > 1 && !flowId ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {authState.methods.map((method) => (
                    <Button
                      key={method.id}
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busy || !environmentId}
                      onClick={() => {
                        if (!environmentId) return;
                        void runAction(
                          () =>
                            startAuth({
                              environmentId,
                              input: { instanceId: provider.instanceId, methodId: method.id },
                            }),
                          gt("Could not start {name}.", { name: method.name }),
                        );
                      }}
                    >
                      {method.name}
                    </Button>
                  ))}
                </div>
              ) : null}

              {interaction?.type === "deviceCode" ? (
                <div className="space-y-1.5 text-xs">
                  <div>
                    <T>Verification code:</T>{" "}
                    <code className="font-mono font-semibold">{interaction.userCode}</code>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void ensureLocalApi().shell.openExternal(interaction.url)}
                  >
                    <T>Open sign-in page</T>
                  </Button>
                </div>
              ) : null}

              {interaction?.type === "browser" && flowId ? (
                <div className="space-y-2 text-xs">
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void ensureLocalApi().shell.openExternal(interaction.url)}
                    >
                      <T>Open sign-in page</T>
                    </Button>
                    {interaction.requiresConsent ? (
                      <Button
                        type="button"
                        size="xs"
                        disabled={busy || !environmentId}
                        onClick={() => {
                          if (!environmentId) return;
                          void runAction(
                            () =>
                              respondAuth({
                                environmentId,
                                input: {
                                  instanceId: provider.instanceId,
                                  flowId,
                                  interactionId: interaction.id,
                                  response: { type: "browser", action: "accept" },
                                },
                              }),
                            gt("Could not confirm sign-in."),
                          );
                        }}
                      >
                        <T>Continue sign-in</T>
                      </Button>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={callbackUrl}
                      onChange={(event) => setCallbackUrl(event.target.value)}
                      placeholder={gt("Paste callback URL if needed")}
                      aria-label={gt("Authentication callback URL")}
                      disabled={busy}
                    />
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busy || !environmentId || callbackUrl.trim().length === 0}
                      onClick={() => {
                        if (!environmentId) return;
                        void runAction(
                          () =>
                            completeAuth({
                              environmentId,
                              input: {
                                instanceId: provider.instanceId,
                                flowId,
                                callbackUrl: callbackUrl.trim(),
                              },
                            }),
                          gt("Could not complete sign-in."),
                        );
                      }}
                    >
                      <T>Complete</T>
                    </Button>
                  </div>
                </div>
              ) : null}

              {interaction?.type === "credentials" && flowId ? (
                <div className="space-y-2">
                  {interaction.fields.map((field) => (
                    <Input
                      key={field.name}
                      type={field.secret ? "password" : "text"}
                      value={credentialValues[field.name] ?? ""}
                      onChange={(event) =>
                        setCredentialValues((prev) => ({
                          ...prev,
                          [field.name]: event.target.value,
                        }))
                      }
                      placeholder={field.label}
                      aria-label={field.label}
                      disabled={busy}
                    />
                  ))}
                  <Button
                    type="button"
                    size="xs"
                    disabled={busy || !environmentId}
                    onClick={() => {
                      if (!environmentId) return;
                      void runAction(
                        () =>
                          respondAuth({
                            environmentId,
                            input: {
                              instanceId: provider.instanceId,
                              flowId,
                              interactionId: interaction.id,
                              response: { type: "credentials", values: credentialValues },
                            },
                          }),
                        gt("Could not submit provider credentials."),
                      );
                    }}
                  >
                    <T>Save credentials</T>
                  </Button>
                </div>
              ) : null}

              {interaction?.type === "terminal" && flowId ? (
                <div className="space-y-2">
                  <pre className="max-h-32 overflow-auto rounded bg-(--ex-code-bg) p-2 font-mono text-2xs text-(--ex-text)">
                    {interaction.output}
                  </pre>
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={terminalReply}
                      onChange={(event) => setTerminalReply(event.target.value)}
                      placeholder={gt("Enter prompt input")}
                      aria-label={gt("Provider setup terminal input")}
                      disabled={busy}
                    />
                    <Button
                      type="button"
                      size="xs"
                      disabled={busy || !environmentId}
                      onClick={() => {
                        if (!environmentId) return;
                        void runAction(
                          () =>
                            respondAuth({
                              environmentId,
                              input: {
                                instanceId: provider.instanceId,
                                flowId,
                                interactionId: interaction.id,
                                response: { type: "terminal", data: `${terminalReply}\n` },
                              },
                            }),
                          gt("Could not send setup response."),
                        ).then(() => setTerminalReply(""));
                      }}
                    >
                      <T>Send</T>
                    </Button>
                  </div>
                </div>
              ) : null}

              {authState?.message ? (
                <p className="text-xs text-(--ex-text-muted)">{authState.message}</p>
              ) : null}
            </div>
          ) : null}

          {dialogError ? (
            <p role="alert" className="text-xs text-(--ex-danger)">
              {dialogError}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button type="button" size="sm" variant="outline" />}>
            <T>Done</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
