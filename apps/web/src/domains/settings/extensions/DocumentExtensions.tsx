import { useInventoryDrop } from "./InventoryAssignment";
import { useAtomValue } from "@effect/atom-react";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import { connectionAtomRuntime } from "~/connection/runtime";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { PackageEditor, RequestPackage, type Bots, type Actions } from "./DocumentAuthoring";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type {
  DocumentExtensionRequest,
  DocumentExtensionState,
  DocumentExtensionResponse,
} from "@exodus/contracts/observation";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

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
import {
  CaretRight,
  Plus,
  DotsThree,
  FileText,
  Lightning,
  ListBullets,
  SidebarSimple,
} from "~/ui/icons";
import { ExtensionRow, packageSummary } from "./documents/DocumentPackageDetails";

interface DocumentExtensionsProps {
  readonly environmentId: EnvironmentId;
  readonly assignedTo?: BotId | null;
  readonly importOnly?: boolean;
  readonly selectedId?: string;
  readonly onMonitoring?: (() => void) | undefined;
  readonly spaceStore?: SpaceStore;
  readonly onSelect?: (id: string, name: string) => void;
  readonly onBrowse?: (() => void) | undefined;
  readonly matchesInstalled?: (terms: readonly string[]) => boolean;
  readonly matchesCatalog?: (terms: readonly string[]) => boolean;
  readonly capability?: "all" | "view" | "automation";
  readonly piPlugins?: "visible" | "filtered" | "none" | "pending";
}

function useHostCatalog(environmentId: EnvironmentId) {
  const gt = useGT();
  const invalidate = useInvalidateDocumentCatalog(environmentId);
  const run = useAtomCommand(documentExtensionsCommand, { reportFailure: false });
  const [catalog, setCatalog] = useState<readonly DocumentExtensionState[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sources, setSources] = useState<
    Extract<DocumentExtensionResponse, { kind: "catalog" }>["sources"]
  >([]);
  const busy = useRef(false);
  const request = useStableCallback(
    async (input: DocumentExtensionRequest, signal?: AbortSignal) => {
      if (busy.current) return null;
      busy.current = true;
      setPending(true);
      setError(null);
      const result = await run({ environmentId, input }, { signal }).catch(() => null);
      if (signal?.aborted) return null;
      const response = result?._tag === "Success" ? result.value : null;
      if (response === null) {
        setCatalog(null);
        setError(gt("Host status unknown. Refresh before making changes."));
      } else if (response.kind === "rejected") {
        if (
          input.action === "discover" ||
          response.reason === "withdrawn" ||
          response.reason === "permission_denied" ||
          response.reason === "conflict"
        )
          setCatalog(null);
        setError(
          response.reason === "catalog_unavailable"
            ? gt(
                "The registry is unavailable. Check the Host’s local publishing source and try again.",
              )
            : gt("The Host declined this request ({reason}).", { reason: response.reason }),
        );
      } else if (response.kind === "catalog") {
        setCatalog(response.extensions);
        setSources(response.sources ?? []);
      }
      if (
        input.action !== "list" &&
        input.action !== "export" &&
        input.action !== "preview" &&
        input.action !== "inspect"
      )
        invalidate();
      busy.current = false;
      setPending(false);
      return response;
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
  return { pending, error, request, catalog, sources };
}

function PackageResults({
  catalog,
  pending,
  request,
  bots,
  options,
  readOnly,
}: Actions & {
  catalog: readonly DocumentExtensionState[];
  bots: Bots;
  options: DocumentExtensionsProps;
  readOnly: boolean;
}) {
  const gt = useGT();
  const { matchesInstalled, selectedId, capability, onSelect, piPlugins } = options;
  const match = matchesInstalled ?? options.matchesCatalog;
  const eligible = catalog.filter((entry) => {
    const { installed, current, bundledMarkdown } = packageSummary(entry);
    if (selectedId && entry.id !== selectedId) return false;
    if (matchesInstalled && !installed) return false;
    // The bundled selection example also demonstrates event titles in releases 1.2 and 1.3.
    if (capability === "automation") return Boolean(current?.summary) && !bundledMarkdown;
    return capability !== "view" || Boolean(current?.navigation);
  });
  const visible = eligible.filter((entry) => {
    if (selectedId) return true;
    if (options.assignedTo && !entry.botIds.includes(options.assignedTo)) return false;
    if (!match) return true;
    const releases = matchesInstalled
      ? entry.releases.filter((release) => release.digest === entry.installedDigest)
      : entry.releases;
    return match([
      entry.id,
      ...releases.flatMap((release) => [
        release.title,
        release.version,
        release.author ?? "",
        release.provides.name,
        release.origin ?? "",
        release.source,
        release.navigation ? gt("Space view") : "",
        release.summary ? gt("Event titles") : "",
        release.preview ? gt("Manual input") : "",
        release.view === "lines" ? gt("List preview") : "",
      ]),
    ]);
  });
  const plugins = matchesInstalled && (capability ?? "all") === "all";
  if (!visible.length && plugins && (piPlugins === "visible" || piPlugins === "pending"))
    return null;
  const filtered = eligible.length > 0 || (plugins && piPlugins === "filtered");
  return (
    <>
      {matchesInstalled && onSelect && !(plugins && piPlugins === "visible") && (
        <h2 data-market-more="">
          {capability === "automation"
            ? gt("Automations")
            : capability === "view"
              ? gt("Views")
              : gt("Plugins")}
        </h2>
      )}
      {!visible.length && (
        <p>
          {filtered ? (
            <T>No matching extensions.</T>
          ) : capability === "automation" ? (
            matchesInstalled ? (
              <T>No automations installed yet.</T>
            ) : (
              <T>No automations available yet.</T>
            )
          ) : plugins ? (
            <>
              <T>No plugins installed yet.</T>
              {options.onBrowse && (
                <Button size="xs" variant="ghost-muted" onClick={options.onBrowse}>
                  {gt("Browse plugins")}
                </Button>
              )}
            </>
          ) : (
            <T>No document packages yet.</T>
          )}
        </p>
      )}
      <div data-extension-packages="" data-market-grid={onSelect ? "" : undefined}>
        {visible.map((entry) => {
          if (onSelect) {
            return (
              <PackageTile
                key={entry.id}
                entry={entry}
                matchesInstalled={!!matchesInstalled}
                onSelect={onSelect}
                request={request}
                pending={pending || readOnly}
              />
            );
          }
          return (
            <ExtensionRow
              spaceStore={options.spaceStore ?? defaultSpaceStore}
              standalone={!!selectedId}
              onMonitoring={options.onMonitoring}
              environmentId={options.environmentId}
              installedOnly={matchesInstalled !== undefined}
              key={entry.id}
              entry={entry}
              catalog={catalog}
              bots={bots}
              pending={pending}
              request={request}
              readOnly={readOnly}
            />
          );
        })}
      </div>
    </>
  );
}

function HostPackages(options: DocumentExtensionsProps & { readOnly: boolean }) {
  const { environmentId, matchesInstalled, importOnly, selectedId, onBrowse, matchesCatalog } =
    options;
  const gt = useGT();
  const projection = useExodusDomainProjection(environmentId, ["bots"]);
  const bots =
    projection.status === "ready"
      ? Object.values(projection.state.bots).filter(
          (bot) => bot.lifecycle === "active" && !bot.deletionBarrierAt,
        )
      : null;
  const { pending, error, request, catalog, sources } = useHostCatalog(environmentId);
  const { readOnly } = options;
  if (importOnly && !readOnly)
    return (
      <div data-extension-import="">
        <p>
          <T>Review a JSON package from your device or start with an example.</T>
        </p>
        <PackageEditor
          environmentId={environmentId}
          catalog={catalog}
          pending={pending}
          request={request}
        />
        {error && (
          <div role="alert">
            {error}
            <Button
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={() => void request({ action: "list" })}
            >
              <T>Refresh</T>
            </Button>
          </div>
        )}
      </div>
    );
  return (
    <>
      {readOnly && (
        <p role="status">
          <T>
            Read-only access shows installed versions. Managing packages requires Host settings and
            operation access.
          </T>
        </p>
      )}
      {((!matchesInstalled && !selectedId) || pending || error) && (
        <div data-extension-catalog-actions="">
          {matchesCatalog && (
            <h2>
              {onBrowse ? (
                <button type="button" data-market-more="" onClick={onBrowse}>
                  {gt("Browse plugins")}
                  <CaretRight size={14} aria-hidden="true" />
                </button>
              ) : (
                <T>Extension catalog</T>
              )}
            </h2>
          )}
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={pending}
            onClick={() => void request({ action: "list" })}
          >
            <T>Refresh</T>
          </Button>
          {!matchesInstalled && !readOnly && (
            <Button
              size="xs"
              variant="secondary"
              disabled={pending}
              onClick={() => void request({ action: "discover" })}
            >
              <T>Discover from registry</T>
            </Button>
          )}
          {pending && (
            <span role="status">
              <T>Checking with the Host…</T>
            </span>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      {sources?.map((source) => (
        <div key={source.origin} role="status">
          <span>
            {source.origin} ·{" "}
            {source.status === "refreshed"
              ? gt("Refreshed")
              : source.status === "partial"
                ? gt("Partially refreshed")
                : source.status === "unavailable"
                  ? gt("Source unavailable")
                  : gt("Not refreshed in this query")}
          </span>
          {source.failures.map((failure) => (
            <p key={failure.digest}>
              {failure.id} · {failure.version} ·{" "}
              {gt("Release not refreshed ({reason}).", { reason: failure.reason })}
            </p>
          ))}
        </div>
      ))}
      {catalog && (
        <PackageResults
          catalog={catalog}
          pending={pending}
          request={request}
          bots={bots}
          options={options}
          readOnly={readOnly}
        />
      )}
      {!readOnly && !matchesInstalled && !matchesCatalog && !selectedId && (
        <div data-extension-create="">
          <RequestPackage environmentId={environmentId} bots={bots} />
          <details data-document-editor="">
            <summary>
              <T>Import or create a package</T>
            </summary>
            <PackageEditor
              environmentId={environmentId}
              catalog={catalog}
              pending={pending}
              request={request}
            />
          </details>
        </div>
      )}
    </>
  );
}

export function DocumentExtensions(props: DocumentExtensionsProps) {
  const { environmentId, matchesInstalled, matchesCatalog } = props;
  const generation = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const host = useEnvironment(environmentId);
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  return (
    <section className="grid min-w-0 gap-3 text-xs wrap-anywhere">
      {!matchesInstalled && !matchesCatalog && !props.selectedId && !props.importOnly && (
        <div className="grid gap-1">
          <h3 className="font-medium">
            <T>Document extensions</T> · {host?.label ?? environmentId}
          </h3>
          <p className="text-(--ex-text-muted)">
            <T>Choose an enabled extension when sharing selected text with an authorized Bot.</T>
          </p>
        </div>
      )}
      {host?.connection.phase !== "connected" ? (
        <T>Host disconnected</T>
      ) : !read ? (
        <T>Viewing installed packages requires Host read access.</T>
      ) : (
        <HostPackages
          key={`${environmentId}:${generation}:${write && operate ? "manage" : "read"}`}
          {...props}
          readOnly={!write || !operate}
        />
      )}
    </section>
  );
}

function PackageTile({
  entry,
  matchesInstalled,
  onSelect,
  request,
  pending,
}: Actions & {
  entry: DocumentExtensionState;
  matchesInstalled: boolean;
  onSelect: NonNullable<DocumentExtensionsProps["onSelect"]>;
}) {
  const gt = useGT();
  const { current, installed, bundledMarkdown } = packageSummary(entry);
  const drop = useInventoryDrop(
    entry.botIds,
    matchesInstalled && installed && !installed.withdrawn && entry.enabled && !pending
      ? (bot) =>
          void request({
            id: entry.id,
            expectedRevision: entry.revision,
            action: "grant",
            botId: bot.botId,
          })
      : undefined,
  );
  const title = current?.title ?? entry.id;
  const Icon = current?.navigation
    ? SidebarSimple
    : current?.summary
      ? Lightning
      : current?.view === "lines"
        ? ListBullets
        : FileText;
  const description = current?.withdrawn
    ? gt("Withdrawn")
    : matchesInstalled && installed
      ? [installed.version, entry.enabled ? gt("Enabled") : gt("Disabled")].join(" · ")
      : bundledMarkdown
        ? gt("Extract readable text from Markdown selections.")
        : current?.navigation
          ? gt("Add a panel to your space")
          : current?.summary
            ? gt("Organize titles from monitored events")
            : current?.preview
              ? gt("Try a transformation on your own text")
              : gt("Process text you select in a document");
  return (
    <article aria-label={title}>
      <button
        type="button"
        data-market-item=""
        {...drop}
        data-extension-origin={"package:" + entry.id}
        onClick={() => onSelect(entry.id, title)}
      >
        <span
          data-view-mark={
            current?.navigation ? "file" : current?.summary ? "observation" : "artifact"
          }
        >
          <Icon size="1.05em" weight="duotone" aria-hidden="true" />
        </span>
        <span data-extension-item-copy="">
          <strong>{title}</strong>
          <span>
            {description}
            {matchesInstalled && entry.botIds.length > 0 && (
              <> · {gt("{count} assigned", { count: entry.botIds.length })}</>
            )}
          </span>
        </span>
        {installed || current?.withdrawn ? (
          <DotsThree size={18} aria-hidden="true" />
        ) : (
          <Plus size={17} aria-hidden="true" />
        )}
      </button>
    </article>
  );
}
