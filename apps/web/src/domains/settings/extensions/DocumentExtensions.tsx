import { defaultSpaceStore } from "~/space/spaceStore";
import { sameExtensionSection } from "~/space/spaceLayout";
import {
  InstallAction,
  PackageEditor,
  PackagePermissions,
  RequestPackage,
  type Bots,
  type Actions,
} from "./DocumentAuthoring";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@exodus/contracts/access";
import type {
  DocumentExtensionRequest,
  DocumentExtensionResponse,
  DocumentExtensionState,
} from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  documentExtensionsCommand,
  useInvalidateDocumentCatalog,
} from "~/domains/environment/observation/observationQueries";
import { useEnvironmentScope } from "~/environments/access";
import { useEnvironment } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";

function Release({
  entry,
  release,
  pending,
  request,
}: Actions & {
  readonly entry: DocumentExtensionState;
  readonly release: DocumentExtensionState["releases"][number];
}) {
  const gt = useGT();
  const [json, setJson] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const installed = entry.releases.find((item) => item.digest === entry.installedDigest);
  const current = entry.installedDigest === release.digest;
  const target = { id: entry.id, expectedRevision: entry.revision, digest: release.digest };
  async function viewSource() {
    const result = await request({ action: "export", digest: release.digest });
    if (result?.kind === "package") setJson(result.json);
  }
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="tabular-nums">{release.version}</span>
        <span className="text-(--ex-text-muted)">{release.digest.slice(0, 10)}</span>
        <span className="text-(--ex-text-muted)">
          {release.source === "bundled" ? (
            <T>Exodus · bundled</T>
          ) : release.source === "local" ? (
            <T>Local catalog</T>
          ) : (
            <T>Private</T>
          )}
          {release.source !== "bundled" && release.author && (
            <T> · Listed author: {release.author}</T>
          )}
        </span>
        <PackagePermissions target={release} />
        {release.withdrawn ? (
          <T>Withdrawn</T>
        ) : (
          <>
            {current ? (
              <T>Installed</T>
            ) : (
              <InstallAction
                entry={entry}
                target={release}
                pending={pending}
                onInstall={(consent) => void request({ action: "install", ...target, ...consent })}
              >
                {!installed ? (
                  <T>Install</T>
                ) : release.version.localeCompare(installed.version, "en", { numeric: true }) >
                  0 ? (
                  <T>Upgrade</T>
                ) : (
                  <T>Roll back</T>
                )}
              </InstallAction>
            )}
            <Button
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={() => (json ? setJson(null) : void viewSource())}
            >
              {json ? <T>Hide source</T> : <T>View source</T>}
            </Button>
            {release.source === "local" && !confirm && (
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={pending}
                onClick={() => setConfirm(true)}
              >
                <T>Withdraw</T>
              </Button>
            )}
          </>
        )}
      </div>
      {confirm && (
        <div className="flex flex-wrap items-center gap-2">
          <p>
            <T>This version cannot be published again.</T>{" "}
            {current && <T>It will also be uninstalled.</T>}
          </p>
          <Button
            variant="ghost-destructive"
            size="xs"
            disabled={pending}
            onClick={() => void request({ action: "withdraw", ...target })}
          >
            <T>Confirm withdrawal</T>
          </Button>
          <Button variant="ghost" size="xs" onClick={() => setConfirm(false)}>
            <T>Cancel</T>
          </Button>
        </div>
      )}
      {json && (
        <>
          <Textarea size="sm" rows={5} aria-label={gt("Package source")} readOnly value={json} />
          <a
            className="w-fit text-(--ex-accent) underline"
            download={`${entry.id}-${release.version}.json`}
            href={`data:application/json;charset=utf-8,${encodeURIComponent(json)}`}
          >
            <T>Export package</T>
          </a>
        </>
      )}
    </div>
  );
}

function ManualPreview({
  entry,
  digest,
  pending,
  request,
}: Actions & { readonly entry: DocumentExtensionState; readonly digest: string }) {
  const gt = useGT();
  const [draft, setDraft] = useState<{
    text: string;
    result?: Extract<DocumentExtensionResponse, { kind: "preview" }>;
  }>({ text: "" });
  const valid = draft.text.length > 0 && draft.text.length <= 4096;
  async function preview() {
    if (!valid || pending) return;
    const submitted = { text: draft.text };
    setDraft(submitted);
    const result = await request({
      action: "preview",
      id: entry.id,
      expectedRevision: entry.revision,
      digest,
      text: submitted.text,
    });
    if (result?.kind === "preview") {
      // Editing even back to the original text retires the in-flight preview.
      setDraft((current) => (current === submitted ? { ...submitted, result } : current));
    }
  }
  return (
    <div className="grid min-w-0 gap-2">
      <Textarea
        size="sm"
        rows={2}
        aria-label={gt("Manual preview input")}
        placeholder={gt("Enter text to try this version")}
        spellCheck={false}
        value={draft.text}
        onChange={(event) => setDraft({ text: event.currentTarget.value })}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="secondary"
          disabled={pending || !valid}
          onClick={() => void preview()}
        >
          <T>Run preview</T>
        </Button>
        <span className="text-(--ex-text-muted)">
          <T>Runs once on this Host without a Bot.</T>
        </span>
        {draft.text.length > 4096 && (
          <span role="alert">
            <T>Enter up to 4,096 characters.</T>
          </span>
        )}
      </div>
      {draft.result && (
        <div
          role="status"
          className="grid min-w-0 gap-1 rounded-(--ex-radius-control) bg-(--ex-surface-subtle) p-3"
        >
          <span className="text-(--ex-text-muted) tabular-nums">
            {gt("Preview · {units} work units", { units: draft.result.workUnits })}
          </span>
          {draft.result.text === "" ? (
            <T>Empty output</T>
          ) : (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere">
              {draft.result.text}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

function ExtensionRow({
  environmentId,
  entry,
  bots,
  pending,
  request,
}: Actions & {
  readonly entry: DocumentExtensionState;
  readonly bots: Bots;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const target = { id: entry.id, expectedRevision: entry.revision };
  const selected = entry.releases.find((item) => item.digest === entry.installedDigest);
  const title = selected?.title ?? entry.releases[0]?.title ?? entry.id;
  const ref = { environmentId, extensionId: entry.id, sectionId: "document.extract" };
  const layout = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    defaultSpaceStore.getSnapshot,
    defaultSpaceStore.getSnapshot,
  ).effectiveLayout;
  const added =
    layout.navigation.extensionSections?.some((item) => sameExtensionSection(item, ref)) ?? false;
  const [full, setFull] = useState(false);
  return (
    <article className="grid min-w-0 gap-2 py-2" aria-label={title}>
      <div className="flex flex-wrap items-center gap-2">
        <strong>{title}</strong>
        <span className="text-(--ex-text-muted)">{entry.id}</span>
        {!selected ? <T>Not installed</T> : entry.enabled ? <T>Enabled</T> : <T>Disabled</T>}
      </div>
      {(added || (entry.enabled && selected?.navigation)) && (
        <div>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => setFull(!defaultSpaceStore.setExtensionSection(ref, !added))}
          >
            {added ? <T>Remove from this space</T> : <T>Add to this space</T>}
          </Button>
          {full && (
            <p role="alert">
              <T>Remove a navigation section before adding another.</T>
            </p>
          )}
        </div>
      )}
      {selected && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="secondary"
              disabled={pending}
              onClick={() =>
                void request({ ...target, action: entry.enabled ? "disable" : "enable" })
              }
            >
              {entry.enabled ? <T>Disable</T> : <T>Enable</T>}
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={pending}
              onClick={() => void request({ ...target, action: "uninstall" })}
            >
              <T>Uninstall</T>
            </Button>
            <p className="text-(--ex-text-muted)">
              <T>Changing versions or uninstalling clears Bot access.</T>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span>
              <T>Selected text</T>
            </span>
            {bots === null ? (
              <T>Bot list unavailable</T>
            ) : bots.length === 0 ? (
              <T>No active Bots</T>
            ) : (
              bots.map(({ botId, name }) => {
                const granted = entry.botIds.includes(botId);
                return (
                  <div key={botId} className="flex min-w-0 items-center gap-1">
                    <span className="min-w-0">{name}</span>
                    <Button
                      size="xs"
                      variant={granted ? "secondary" : "ghost"}
                      disabled={pending}
                      aria-label={
                        granted
                          ? gt("Revoke access for {name}", { name })
                          : gt("Allow {name}", { name })
                      }
                      onClick={() =>
                        void request({ ...target, action: granted ? "revoke" : "grant", botId })
                      }
                    >
                      {granted ? <T>Revoke</T> : <T>Allow</T>}
                    </Button>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
      {entry.enabled && selected?.preview && !selected.withdrawn && (
        <ManualPreview
          key={`${selected.digest}:${entry.revision}`}
          entry={entry}
          digest={selected.digest}
          pending={pending}
          request={request}
        />
      )}
      {entry.releases.map((release) => (
        <Release
          key={`${release.digest}:${entry.revision}`}
          entry={entry}
          release={release}
          pending={pending}
          request={request}
        />
      ))}
    </article>
  );
}

function HostPackages({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const projection = useExodusDomainProjection(environmentId);
  const bots =
    projection.status === "ready"
      ? Object.values(projection.state.bots).filter((bot) => bot.lifecycle === "active")
      : null;
  const invalidate = useInvalidateDocumentCatalog(environmentId);
  const run = useAtomCommand(documentExtensionsCommand, { reportFailure: false });
  const [catalog, setCatalog] = useState<readonly DocumentExtensionState[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const request = useStableCallback(
    async (input: DocumentExtensionRequest, signal?: AbortSignal) => {
      if (busy.current) return null;
      busy.current = true;
      setPending(true);
      setError(null);
      try {
        const result = await run({ environmentId, input }, { signal });
        if (signal?.aborted) return null;
        if (result._tag === "Failure") throw result.cause;
        const response = result.value;
        if (response.kind === "rejected") {
          if (response.reason === "permission_denied" || response.reason === "conflict")
            setCatalog(null);
          setError(gt("The Host declined this request ({reason}).", { reason: response.reason }));
        } else if (response.kind === "catalog") setCatalog(response.extensions);
        return response;
      } catch {
        if (!signal?.aborted) {
          setCatalog(null);
          setError(gt("Host status unknown. Refresh before making changes."));
        }
        return null;
      } finally {
        if (
          !signal?.aborted &&
          input.action !== "list" &&
          input.action !== "export" &&
          input.action !== "preview" &&
          input.action !== "inspect"
        )
          invalidate();
        if (!signal?.aborted) {
          busy.current = false;
          setPending(false);
        }
      }
    },
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- load one snapshot for the mounted, authorized Host
  useEffect(() => {
    const controller = new AbortController();
    void request({ action: "list" }, controller.signal);
    return () => {
      controller.abort();
      busy.current = false;
    };
  }, [request]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="secondary"
          disabled={pending}
          onClick={() => void request({ action: "list" })}
        >
          <T>Refresh</T>
        </Button>
        {pending && (
          <span role="status">
            <T>Checking with the Host…</T>
          </span>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      {catalog?.length === 0 && (
        <p>
          <T>No document packages yet.</T>
        </p>
      )}
      {catalog?.map((entry) => (
        <ExtensionRow
          environmentId={environmentId}
          key={entry.id}
          entry={entry}
          bots={bots}
          pending={pending}
          request={request}
        />
      ))}
      <RequestPackage environmentId={environmentId} bots={bots} />
      <PackageEditor catalog={catalog} pending={pending} request={request} />
    </>
  );
}

export function DocumentExtensions({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const host = useEnvironment(environmentId);
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  return (
    <section className="grid min-w-0 gap-3 text-xs wrap-anywhere">
      <div className="grid gap-1">
        <h3 className="font-medium">
          <T>Document extensions</T> · {host?.label ?? environmentId}
        </h3>
        <p className="text-(--ex-text-muted)">
          <T>Choose an enabled extension when sharing selected text with an authorized Bot.</T>
        </p>
      </div>
      {host?.connection.phase !== "connected" ? (
        <T>Host disconnected</T>
      ) : !write || !operate ? (
        <T>Managing packages requires Host settings and operation access.</T>
      ) : (
        <HostPackages key={environmentId} environmentId={environmentId} />
      )}
    </section>
  );
}
