import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  type PersonalReadFolderRequest,
  type PersonalReadFolderResponse,
} from "@exodus/contracts/access";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@exodus/contracts/host";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useEnvironment, usePrimaryEnvironmentId } from "~/environments/environments";
import { useEnvironmentScope } from "~/environments/access";
import { ensureLocalApi } from "~/host/localApi";
import { getDesktopBridge } from "~/platform/platformBridge";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { FormSection } from "~/ui/form/FormSection";
import { FormRow } from "~/ui/form/FormRow";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import {
  isCurrentPersonalReadHost,
  isPersonalReadHost,
  personalReadFoldersCommand,
  personalReadFoldersQuery,
} from "./personalReadFolderCommands";

interface Target {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}
type ScopeState = Extract<PersonalReadFolderResponse, { kind: "state" }>;
type Review = Extract<PersonalReadFolderResponse, { kind: "prepared" }>;
type ProposedPath = Extract<PersonalReadFolderRequest, { action: "prepare" }>["paths"][number];

function usePersonalReadFolders({ environmentId, botId }: Target) {
  const gt = useGT();
  const resolve = useMessages();
  const query = useEnvironmentQuery(personalReadFoldersQuery(environmentId, botId), resolve);
  const command = useAtomCommand(personalReadFoldersCommand, { reportFailure: false });
  const [review, setReview] = useState<Review | null>(null);
  const [actionError, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const rejection = (response: Extract<PersonalReadFolderResponse, { kind: "rejected" }>) =>
    response.reason === "permission_denied"
      ? gt("Personal file access can only be managed from this computer's trusted desktop session.")
      : response.reason === "conflict"
        ? gt("Folder access changed. Refresh before confirming again.")
        : gt("Could not load or update personal file access.");
  const scope =
    query.data?.kind === "state" && query.data.environmentId === environmentId ? query.data : null;
  const error =
    actionError ??
    query.error ??
    (query.data?.kind === "rejected"
      ? rejection(query.data)
      : !scope && query.isSuccess
        ? gt("Could not load or update personal file access.")
        : null);
  const request = async (input: Exclude<PersonalReadFolderRequest, { action: "list" }>) => {
    if (inFlight.current || query.isPending || !isCurrentPersonalReadHost(environmentId)) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const result = await command({ environmentId, input }).catch(() => null);
    inFlight.current = false;
    setSubmitting(false);
    if (!isCurrentPersonalReadHost(environmentId)) return;
    if (result === null || result._tag !== "Success") {
      setError(gt("Could not load or update personal file access."));
      return;
    }
    const response = result.value;
    if (response.kind === "rejected") {
      setError(rejection(response));
      return;
    }
    if (response.environmentId !== environmentId) {
      setError(gt("Could not load or update personal file access."));
      return;
    }
    if (response.kind === "state") {
      setReview(null);
      query.refresh();
    } else setReview(response);
  };
  const refresh = () => {
    setError(null);
    setReview(null);
    query.refresh();
  };
  return {
    scope,
    review,
    error,
    busy: submitting || query.isPending,
    request,
    refresh,
    setReview,
    setError,
  };
}

function CandidateReview({
  review,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly review: Review;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (
    selected: Extract<PersonalReadFolderRequest, { action: "confirm" }>["selected"],
  ) => void;
}) {
  const gt = useGT();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (digest: string, checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(digest);
      else next.delete(digest);
      return next;
    });
  return (
    <div className="grid gap-3" data-slot="personal-folder-review">
      <p data-relation="relation-note">
        <T>
          Choose the folders this Bot may read. This does not allow writing, deletion, sharing, or
          access by other Bots or Workers.
        </T>
      </p>
      {review.candidates.length > 0 ? (
        <InsetGroup>
          {review.candidates.map((candidate) => (
            <FormRow
              key={candidate.candidateDigest}
              label={candidate.title}
              description={candidate.path}
              control={
                <Checkbox
                  checked={selected.has(candidate.candidateDigest)}
                  disabled={busy}
                  aria-label={gt("Allow read access to {folder}", { folder: candidate.title })}
                  onCheckedChange={(checked) => toggle(candidate.candidateDigest, checked === true)}
                />
              }
            />
          ))}
        </InsetGroup>
      ) : (
        <p data-relation="relation-note">
          <T>No eligible folders were found.</T>
        </p>
      )}
      {review.rejected.some(({ reason }) => reason === "overlap") ? (
        <p data-relation="relation-note">
          <T>
            Folders overlapping a registered project cannot be granted personal access. Choose a
            separate folder.
          </T>
        </p>
      ) : null}
      {review.rejected.some(({ reason }) => reason !== "overlap") ? (
        <p data-relation="relation-note">
          <T>Some folders were unavailable or protected and cannot be selected.</T>
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost-muted" onClick={onCancel} disabled={busy}>
          <T>Cancel</T>
        </Button>
        <Button
          type="button"
          disabled={busy || selected.size === 0}
          onClick={() =>
            onConfirm(
              review.candidates
                .filter((candidate) => selected.has(candidate.candidateDigest))
                .map(({ path, candidateDigest }) => ({ path, candidateDigest })),
            )
          }
        >
          <T>Confirm read access</T>
        </Button>
      </div>
    </div>
  );
}

function ScopeList({
  scope,
  busy,
  onRevoke,
}: {
  readonly scope: ScopeState;
  readonly busy: boolean;
  readonly onRevoke: (scopeId: string) => void;
}) {
  const gt = useGT();
  const active = scope.folders.filter((folder) => folder.status === "active");
  if (!active.length)
    return (
      <p data-relation="relation-note">
        <T>No personal folders are authorized for this Bot.</T>
      </p>
    );
  return (
    <InsetGroup>
      {active.map((folder) => (
        <FormRow
          key={folder.scopeId}
          label={folder.title}
          description={folder.path}
          control={
            <div className="flex items-center gap-2">
              <span className="text-(length:--ex-text-caption) text-(--ex-text-muted)">
                <T>Read only</T>
              </span>
              <Button
                type="button"
                variant="ghost-muted"
                size="compact"
                disabled={busy}
                aria-label={gt("Revoke access to {folder}", { folder: folder.title })}
                onClick={() => onRevoke(folder.scopeId)}
              >
                <T>Revoke</T>
              </Button>
            </div>
          }
        />
      ))}
    </InsetGroup>
  );
}

function useFolderAccessEditor({ environmentId, botId }: Target) {
  const gt = useGT();
  const { scope, review, request, refresh, error, busy, setReview, setError } =
    usePersonalReadFolders({
      environmentId,
      botId,
    });
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const pickingRef = useRef(false);
  const prepare = async (resolve: () => Promise<ReadonlyArray<ProposedPath>>) => {
    if (pickingRef.current || busy || !isCurrentPersonalReadHost(environmentId)) return;
    pickingRef.current = true;
    setPicking(true);
    setNotice(null);
    setError(null);
    try {
      const paths = await resolve();
      if (paths.length > 0) await request({ action: "prepare", botId, paths });
    } catch {
      setError(gt("Could not load or update personal file access."));
    }
    pickingRef.current = false;
    setPicking(false);
  };
  const recommend = () => {
    const bridge = getDesktopBridge();
    return prepare(async () => {
      const paths =
        (await bridge?.getPersonalFolderCandidates?.({ targetEnvironmentId: environmentId })) ?? [];
      if (!paths.length)
        setNotice(gt("No common folders were available. You can choose a folder instead."));
      return paths;
    });
  };
  const custom = () =>
    prepare(async () => {
      const path = await ensureLocalApi().dialogs.pickFolder({
        // The picker addresses the native primary backend pool, not its persistent Host ID.
        targetEnvironmentId: PRIMARY_LOCAL_ENVIRONMENT_ID,
      });
      return path ? [{ path, label: "custom" as const }] : [];
    });
  const revoke = async (scopeId: string) => {
    if (!scope || busy || !isCurrentPersonalReadHost(environmentId)) return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt("Revoke this Bot's read access to this folder?"),
      { variant: "destructive" },
    );
    if (confirmed)
      await request({ action: "revoke", botId, expectedStateDigest: scope.stateDigest, scopeId });
  };
  const working = busy || picking;
  return {
    scope,
    review,
    request,
    refresh,
    error,
    notice,
    working,
    setReview,
    recommend,
    custom,
    revoke,
  };
}

function PersonalReadFoldersActive({
  environmentId,
  botId,
  allowGrant,
}: Target & { readonly allowGrant: boolean }) {
  const {
    scope,
    review,
    request,
    refresh,
    error,
    notice,
    working,
    setReview,
    recommend,
    custom,
    revoke,
  } = useFolderAccessEditor({ environmentId, botId });
  return (
    <div className="grid gap-3" data-slot="personal-read-folders">
      {error ? (
        <Alert variant="error">
          <AlertDescription>{error}</AlertDescription>
          <Button type="button" variant="ghost-muted" disabled={working} onClick={refresh}>
            <T>Refresh</T>
          </Button>
        </Alert>
      ) : null}
      {notice ? (
        <p data-relation="relation-note" role="status">
          {notice}
        </p>
      ) : null}
      {!scope && !error ? (
        <p data-relation="relation-note" role="status">
          <T>Loading…</T>
        </p>
      ) : null}
      {scope ? (
        <ScopeList
          scope={scope}
          busy={working || review !== null || error !== null}
          onRevoke={(id) => void revoke(id)}
        />
      ) : null}
      {allowGrant && review ? (
        <CandidateReview
          key={
            review.stateDigest +
            review.candidates.map((candidate) => candidate.candidateDigest).join(":")
          }
          review={review}
          busy={working || error !== null}
          onCancel={() => setReview(null)}
          onConfirm={(selected) =>
            void request({
              action: "confirm",
              botId,
              expectedStateDigest: review.stateDigest,
              selected,
            })
          }
        />
      ) : null}
      {scope && !allowGrant ? (
        <p data-relation="relation-note">
          <T>Restore this Bot before granting more folders. You can revoke existing access.</T>
        </p>
      ) : null}
      {scope && allowGrant && !review ? (
        <div className="flex flex-wrap gap-2">
          {getDesktopBridge()?.getPersonalFolderCandidates ? (
            <Button
              type="button"
              variant="secondary"
              disabled={working || error !== null}
              onClick={() => void recommend()}
            >
              <T>Review recommended folders</T>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost-muted"
            disabled={working || error !== null}
            onClick={() => void custom()}
          >
            <T>Choose folder</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function PersonalReadFolders({
  environmentId,
  botId,
  lifecycle,
}: Target & { readonly lifecycle: "active" | "archived" | "deleting" | "deleted" }) {
  const canWrite = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const canManage =
    (lifecycle === "active" || lifecycle === "archived") &&
    canWrite &&
    canRead &&
    isPersonalReadHost(environmentId, primaryEnvironmentId, environment);
  return (
    <FormSection
      title={<T>Personal files</T>}
      description={
        <T>Grant this Bot read-only access to selected folders without creating a project.</T>
      }
    >
      {canManage ? (
        <PersonalReadFoldersActive
          key={`${environmentId}:${botId}:${lifecycle}`}
          allowGrant={lifecycle === "active"}
          environmentId={environmentId}
          botId={botId}
        />
      ) : (
        <p data-relation="relation-note">
          <T>Personal file access can only be managed from this Bot's trusted local desktop.</T>
        </p>
      )}
    </FormSection>
  );
}
