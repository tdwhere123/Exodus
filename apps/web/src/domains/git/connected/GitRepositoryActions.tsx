import { AuthSourceControlWriteScope } from "@exodus/contracts/access";
import { ProjectId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  SourceControlProviderDiscoveryItem,
  SourceControlSignInInput,
  SourceControlSignInPrompt,
} from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState, type FormEvent } from "react";

import { randomUUID } from "~/host/identity/clientIds";
import { DotsThree } from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/ui/overlays/menu";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { useEnvironmentScope } from "~/environments/access";
import { sourceControlEnvironment } from "~/environments/workspace/sourceControl";
import { useAtomCommand } from "~/rpc/atomHooks";
import { vcsEnvironment } from "~/environments/workspace/sourceControl";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

function commandError(
  result: { readonly _tag: string; readonly cause?: unknown },
  fallback: string,
) {
  if (result._tag !== "Failure" || !Cause.isCause(result.cause)) return null;
  const error = Cause.squash(result.cause);
  return error instanceof Error && error.message.length > 0 ? error.message : fallback;
}

function providerHost(provider: SourceControlProviderDiscoveryItem): string {
  return Option.getOrElse(provider.auth.host, () => "");
}

interface GitRepositoryActionsProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly isRepo: boolean;
}

interface ForgeAttempt {
  readonly input: SourceControlSignInInput;
  cancelling: boolean;
  waitOutcome?: { readonly message: string | null };
}

export function GitRepositoryActions(props: GitRepositoryActionsProps) {
  return <ScopedGitRepositoryActions key={props.environmentId} {...props} />;
}

function ScopedGitRepositoryActions({ environmentId, cwd, isRepo }: GitRepositoryActionsProps) {
  const gt = useGT();
  const resolve = useMessages();
  const canWrite = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const initRepo = useAtomCommand(vcsEnvironment.init, { reportFailure: false });
  const createWorktree = useAtomCommand(vcsEnvironment.createWorktree, { reportFailure: false });
  const refreshBranch = useAtomCommand(vcsEnvironment.refreshBranch, { reportFailure: false });
  const startClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const startSignIn = useAtomCommand(sourceControlEnvironment.startSignIn, {
    reportFailure: false,
  });
  const waitForSignIn = useAtomCommand(sourceControlEnvironment.waitForSignIn, {
    reportFailure: false,
  });
  const cancelSignIn = useAtomCommand(sourceControlEnvironment.cancelSignIn, {
    reportFailure: false,
  });
  const publish = useAtomCommand(sourceControlEnvironment.publishRepository, {
    reportFailure: false,
  });
  const checkStarred = useAtomCommand(sourceControlEnvironment.checkStarred, {
    reportFailure: false,
  });
  const star = useAtomCommand(sourceControlEnvironment.star, { reportFailure: false });
  const checkAppAccess = useAtomCommand(sourceControlEnvironment.checkAppAccess, {
    reportFailure: false,
  });

  const [forgeOpen, setForgeOpen] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [worktreeOpen, setWorktreeOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attemptRef = useRef<ForgeAttempt | null>(null);
  const [signInPending, setSignInPending] = useState(false);
  const [cancellingSignIn, setCancellingSignIn] = useState(false);
  const [prompt, setPrompt] = useState<SourceControlSignInPrompt | null>(null);
  const [lookupName, setLookupName] = useState("");
  const [lookupTarget, setLookupTarget] = useState<{
    readonly provider: SourceControlProviderDiscoveryItem["kind"];
    readonly repository: string;
  } | null>(null);
  const [starred, setStarred] = useState<boolean | null>(null);
  const [appAccess, setAppAccess] = useState<string | null>(null);
  const discovery = useEnvironmentQuery(
    forgeOpen ? sourceControlEnvironment.discovery({ environmentId, input: {} }) : null,
    resolve,
  );
  const lookupQuery = useEnvironmentQuery(
    forgeOpen && lookupTarget
      ? sourceControlEnvironment.repository({ environmentId, input: { ...lookupTarget, cwd } })
      : null,
    resolve,
  );

  const run = async (work: () => Promise<{ readonly _tag: string; readonly cause?: unknown }>) => {
    setBusy(true);
    setError(null);
    const result = await work();
    setBusy(false);
    const message = commandError(result, gt("The Git request failed."));
    if (message) setError(message);
    return result._tag === "Success";
  };

  const finishSignIn = (attempt: ForgeAttempt) => {
    if (attemptRef.current !== attempt) return;
    attemptRef.current = null;
    setSignInPending(false);
    setCancellingSignIn(false);
    setPrompt(null);
    discovery.refresh();
  };

  const beginForgeSignIn = async (input: SourceControlSignInInput) => {
    if (attemptRef.current !== null) return;
    const attempt: ForgeAttempt = { input, cancelling: false };
    attemptRef.current = attempt;
    setSignInPending(true);
    setError(null);
    const started = await startSignIn({ environmentId, input });
    if (attemptRef.current !== attempt) return;
    if (started._tag !== "Success") {
      setError(
        commandError(started, gt("The Git request failed.")) ?? gt("The Git request failed."),
      );
      finishSignIn(attempt);
      return;
    }
    setPrompt(started.value);
    const settled = await waitForSignIn({ environmentId, input: attempt.input });
    if (attemptRef.current !== attempt) return;
    const message =
      settled._tag === "Success"
        ? null
        : (commandError(settled, gt("The Git request failed.")) ?? gt("The Git request failed."));
    if (attempt.cancelling) {
      // Wait can report cancellation before the cancel command receives its own result.
      attempt.waitOutcome = { message };
      return;
    }
    if (message !== null) setError(message);
    finishSignIn(attempt);
  };

  const cancelForgeSignIn = async () => {
    const attempt = attemptRef.current;
    if (attempt === null || attempt.cancelling) return;
    attempt.cancelling = true;
    setCancellingSignIn(true);
    setError(null);
    const cancelled = await cancelSignIn({ environmentId, input: attempt.input });
    if (attemptRef.current !== attempt) return;
    attempt.cancelling = false;
    if (cancelled._tag === "Success") {
      finishSignIn(attempt);
      return;
    }
    const outcome = attempt.waitOutcome;
    setCancellingSignIn(false);
    if (outcome) {
      setError(outcome.message);
      finishSignIn(attempt);
    } else {
      setError(
        commandError(cancelled, gt("The Git request failed.")) ?? gt("The Git request failed."),
      );
    }
  };

  const actionError = error ? (
    <p role="alert" className="basis-full text-xs">
      {error}
    </p>
  ) : null;

  return (
    <div data-slot="git-repository-actions" className="flex flex-wrap items-center gap-1">
      {!isRepo ? (
        <Button
          type="button"
          size="xs"
          variant="secondary"
          disabled={!canWrite || busy}
          onClick={() => void run(() => initRepo({ environmentId, input: { cwd } }))}
        >
          <T>Initialize repository</T>
        </Button>
      ) : null}
      {isRepo ? (
        <Menu>
          <MenuTrigger
            aria-label={gt("Repository")}
            render={<Button type="button" size="icon-xs" variant="ghost-muted" />}
          >
            <DotsThree size={15} weight="bold" aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup align="end" sideOffset={4}>
            <MenuItem
              disabled={!canWrite || busy}
              onClick={() => {
                setError(null);
                setWorktreeOpen(true);
              }}
            >
              <T>Create worktree</T>
            </MenuItem>
            <MenuItem
              disabled={!canWrite || busy}
              onClick={() => void run(() => refreshBranch({ environmentId, input: { cwd } }))}
            >
              <T>Refresh branch</T>
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              disabled={!canWrite || busy}
              onClick={() => {
                setError(null);
                setCloneOpen(true);
              }}
            >
              <T>Clone repository</T>
            </MenuItem>
            <MenuItem
              onClick={() => {
                setError(null);
                setForgeOpen(true);
              }}
            >
              <T>Forge</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={!canWrite || busy}
          onClick={() => {
            setError(null);
            setCloneOpen(true);
          }}
        >
          <T>Clone repository</T>
        </Button>
      )}
      {!cloneOpen && !worktreeOpen && !forgeOpen ? actionError : null}
      <Dialog open={forgeOpen} onOpenChange={setForgeOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Forge</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div data-slot="git-forge-panel" className="flex flex-col gap-2 py-1">
              {actionError}
              {discovery.error ? <p role="alert">{discovery.error}</p> : null}
              {(discovery.data?.sourceControlProviders ?? []).map((provider) => {
                const host = providerHost(provider);
                return (
                  <div key={provider.kind} className="flex flex-wrap items-center gap-2 text-xs">
                    <span>{provider.label}</span>
                    <span>{provider.auth.status}</span>
                    {provider.appSignIn && host.length > 0 ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={!canWrite || busy || signInPending}
                        onClick={() => void beginForgeSignIn({ provider: provider.kind, host })}
                      >
                        <T>Sign in</T>
                      </Button>
                    ) : null}
                  </div>
                );
              })}
              {prompt ? (
                <div role="status">
                  <p>
                    <T>Enter this code in your browser:</T> {prompt.userCode}
                  </p>
                  <a href={prompt.verificationUri}>{prompt.verificationUri}</a>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={!canWrite || cancellingSignIn}
                    onClick={() => void cancelForgeSignIn()}
                  >
                    <T>Cancel sign-in</T>
                  </Button>
                </div>
              ) : null}
              <form
                className="flex flex-wrap gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  const provider = discovery.data?.sourceControlProviders[0];
                  const repository = lookupName.trim();
                  if (!provider || repository.length === 0) return;
                  const host = providerHost(provider);
                  setLookupTarget({ provider: provider.kind, repository });
                  void run(async () => {
                    const found = { _tag: "Success" as const };
                    if (host.length > 0) {
                      const access = await checkAppAccess({
                        environmentId,
                        input: { provider: provider.kind, host, repository },
                      });
                      if (access._tag === "Success") setAppAccess(access.value.status);
                      const starState = await checkStarred({
                        environmentId,
                        input: { provider: provider.kind, host, repository },
                      });
                      if (starState._tag === "Success") setStarred(starState.value);
                    }
                    return found;
                  });
                }}
              >
                <Input
                  size="compact"
                  value={lookupName}
                  onChange={(event) => setLookupName(event.currentTarget.value)}
                  placeholder={gt("owner/name")}
                  aria-label={gt("Repository")}
                />
                <Button type="submit" size="xs" variant="secondary" disabled={!canWrite || busy}>
                  <T>Look up</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={!canWrite || busy || lookupName.trim().length === 0}
                  onClick={() => {
                    const provider = discovery.data?.sourceControlProviders[0];
                    const host = provider ? providerHost(provider) : "";
                    if (!provider || host.length === 0) return;
                    void run(() =>
                      star({
                        environmentId,
                        input: { provider: provider.kind, host, repository: lookupName.trim() },
                      }),
                    ).then((ok) => {
                      if (ok) setStarred(true);
                    });
                  }}
                >
                  <T>Star</T>
                </Button>
              </form>
              {lookupQuery.data ? (
                <p>{lookupQuery.data.url || lookupQuery.data.nameWithOwner}</p>
              ) : null}
              {lookupQuery.error ? <p role="alert">{lookupQuery.error}</p> : null}
              {appAccess ? (
                <p>
                  <T>App access:</T> {appAccess}
                </p>
              ) : null}
              {starred !== null ? <p>{starred ? <T>Starred</T> : <T>Not starred</T>}</p> : null}
              {isRepo ? (
                <form
                  className="flex flex-wrap gap-1"
                  onSubmit={(event: FormEvent<HTMLFormElement>) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    const provider = discovery.data?.sourceControlProviders[0];
                    const repository = String(data.get("repository") ?? "").trim();
                    const visibility = data.get("visibility") === "public" ? "public" : "private";
                    if (!provider || repository.length === 0) return;
                    void run(() =>
                      publish({
                        environmentId,
                        input: { cwd, provider: provider.kind, repository, visibility },
                      }),
                    );
                  }}
                >
                  <Input
                    name="repository"
                    size="compact"
                    aria-label={gt("Publish repository name")}
                  />
                  <select name="visibility" aria-label={gt("Visibility")} defaultValue="private">
                    <option value="private">{gt("Private")}</option>
                    <option value="public">{gt("Public")}</option>
                  </select>
                  <Button type="submit" size="xs" variant="secondary" disabled={!canWrite || busy}>
                    <T>Publish</T>
                  </Button>
                </form>
              ) : null}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      <Dialog open={cloneOpen} onOpenChange={setCloneOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Clone repository</T>
            </DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const title = String(data.get("title") ?? "").trim();
              const destinationPath = String(data.get("destination") ?? "").trim();
              const remoteUrl = String(data.get("remote") ?? "").trim();
              if (title.length === 0 || destinationPath.length === 0) return;
              void run(() =>
                startClone({
                  environmentId,
                  input: {
                    projectId: ProjectId.make(randomUUID()),
                    title,
                    createdAt: new Date().toISOString(),
                    destinationPath,
                    ...(remoteUrl.length > 0 ? { remoteUrl } : {}),
                  },
                }),
              ).then((ok) => {
                if (ok) setCloneOpen(false);
              });
            }}
          >
            <DialogPanel>
              <div className="flex flex-col gap-2">
                <Input
                  name="title"
                  aria-label={gt("Project title")}
                  placeholder={gt("Project title")}
                />
                <Input
                  name="destination"
                  aria-label={gt("Destination path")}
                  placeholder={gt("Destination path")}
                />
                <Input name="remote" aria-label={gt("Remote URL")} placeholder={gt("Remote URL")} />
              </div>
              {actionError}
            </DialogPanel>
            <DialogFooter>
              <Button type="button" size="sm" variant="ghost" onClick={() => setCloneOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                <T>Start clone</T>
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
      <Dialog open={worktreeOpen} onOpenChange={setWorktreeOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Create worktree</T>
            </DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const refName = String(data.get("ref") ?? "").trim();
              if (refName.length === 0) return;
              void run(() =>
                createWorktree({
                  environmentId,
                  input: { cwd, refName, path: null },
                }),
              ).then((ok) => {
                if (ok) setWorktreeOpen(false);
              });
            }}
          >
            <DialogPanel>
              <div className="flex flex-col gap-2">
                <Input name="ref" aria-label={gt("Ref name")} placeholder={gt("Ref name")} />
                <p>
                  <T>The host places this worktree in its managed folder.</T>
                </p>
              </div>
              {actionError}
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setWorktreeOpen(false)}
              >
                <T>Cancel</T>
              </Button>
              <Button type="submit" size="sm" variant="secondary" disabled={busy}>
                <T>Create</T>
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
