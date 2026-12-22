import { useInventoryDrop } from "./InventoryAssignment";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { sameExtensionSection } from "~/space/spaceLayout";
import { ManualPreview } from "./DocumentPreview";
import {
  PackageEditor,
  PackagePermissions,
  RequestPackage,
  type Bots,
  type Actions,
} from "./DocumentAuthoring";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@exodus/contracts/access";
import type {
  DocumentExtensionRequest,
  DocumentExtensionState,
} from "@exodus/contracts/observation";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Var, T, useGT } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  documentExtensionsCommand,
  useInvalidateDocumentCatalog,
} from "~/domains/environment/observation/observationQueries";
import { useEnvironmentScope } from "~/environments/access";
import { useEnvironment } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { ExtensionAudience } from "./ExtensionAudience";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { Button } from "~/ui/primitives/button";
import {
  CaretDown,
  CaretRight,
  Plus,
  DotsThree,
  FileText,
  Lightning,
  ListBullets,
  PuzzlePiece,
  SidebarSimple,
} from "~/ui/icons";
import { DocumentRelease } from "./DocumentRelease";
function packageSummary(entry: DocumentExtensionState) {
  const installed = entry.releases.find((release) => release.digest === entry.installedDigest);
  const current =
    installed ?? entry.releases.find((release) => !release.withdrawn) ?? entry.releases[0];
  const bundledMarkdown = entry.id === "exodus.markdown" && current?.source === "bundled";
  return { installed, current, bundledMarkdown };
}

type PackageProps = Actions & {
  readonly entry: DocumentExtensionState;
  readonly catalog: readonly DocumentExtensionState[];
  readonly installedOnly: boolean;
  readonly standalone: boolean;
  readonly onMonitoring: (() => void) | undefined;
  readonly spaceStore: SpaceStore;
  readonly bots: Bots;
  readonly environmentId: EnvironmentId;
};
type PackageDetails = PackageProps & ReturnType<typeof packageSummary>;

function PackagePlacement({
  entry,
  environmentId,
  spaceStore,
  installed: selected,
}: PackageDetails) {
  const ref = {
    environmentId,
    extensionId: entry.id,
    sectionId: selected?.provides.name ?? "",
  };
  const layout = useSyncExternalStore(
    spaceStore.subscribe,
    spaceStore.getSnapshot,
    spaceStore.getSnapshot,
  ).effectiveLayout;
  const sections = layout.navigation.extensionSections ?? [];
  const added = sections.some((item) => sameExtensionSection(item, ref));
  const stale = sections.filter(
    (item) =>
      item.environmentId === environmentId &&
      item.extensionId === entry.id &&
      !sameExtensionSection(item, ref),
  );
  const [full, setFull] = useState(false);
  return (
    <>
      {(added || (entry.enabled && selected?.navigation && !selected.withdrawn)) && (
        <div data-extension-placement="">
          <span>
            <SidebarSimple size={16} aria-hidden="true" />
            <T>Show in space navigation</T>
          </span>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => setFull(!spaceStore.setExtensionSection(ref, !added))}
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
      {stale.map((section) => (
        <div key={section.sectionId}>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => spaceStore.setExtensionSection(section, false)}
          >
            <T>
              Remove <Var>{section.sectionId}</Var> from this space
            </T>
          </Button>
        </div>
      ))}
    </>
  );
}

function PackageAudience({
  entry,
  standalone,
  bots,
  pending,
  request,
  installed: selected,
  current,
}: PackageDetails) {
  const gt = useGT();
  const target = { id: entry.id, expectedRevision: entry.revision };
  const title = current?.title ?? entry.id;
  const [chosen, setChosen] = useState<NonNullable<Bots>[number]["botId"] | null>(null);
  const recipient = bots?.find((bot) => bot.botId === chosen);
  return (
    <>
      {selected ? (
        <>
          <ExtensionAudience
            title={standalone ? title : gt("Bot access")}
            bots={bots}
            active={entry.botIds}
            disabled={pending}
            withdrawn={selected.withdrawn}
            onChange={(botId, enabled) => {
              setChosen(null);
              void request({ ...target, action: enabled ? "grant" : "revoke", botId });
            }}
          />
          <p>
            <T>Choose who can use this extension on text you share. Project access is separate.</T>
          </p>
        </>
      ) : (
        standalone &&
        current &&
        !current.withdrawn && (
          <ExtensionAudience
            title={title}
            bots={bots}
            active={[]}
            disabled={pending}
            beforeInstall
            chosen={chosen}
            onChange={(id) => setChosen(id === chosen ? null : id)}
          />
        )
      )}
      {recipient && !entry.botIds.includes(recipient.botId) && (
        <div data-extension-detail-actions="">
          {selected ? (
            <p role="status">
              {gt("Installed. Select {name} above to confirm access.", { name: recipient.name })}
            </p>
          ) : (
            <p role="status">
              {gt(
                "Review a version below before installing for {name}. Access stays off until you confirm.",
                { name: recipient.name },
              )}
            </p>
          )}
          <Button size="xs" variant="ghost" onClick={() => setChosen(null)}>
            <T>Cancel</T>
          </Button>
        </div>
      )}
    </>
  );
}

function PackageBody(props: PackageDetails) {
  const {
    entry,
    catalog,
    installedOnly,
    onMonitoring,
    request,
    pending,
    installed: selected,
    current,
  } = props;
  const target = { id: entry.id, expectedRevision: entry.revision };
  return (
    <div data-extension-package-body="">
      <PackagePlacement {...props} />
      <PackageAudience {...props} />
      {current?.summary && onMonitoring && (
        <div>
          <Button size="sm" variant="secondary" onClick={onMonitoring}>
            <T>Set up environment monitoring</T>
          </Button>
        </div>
      )}
      {entry.enabled && selected?.preview && !selected.withdrawn && (
        <div data-extension-preview="">
          <h4>
            <T>Try with sample text</T>
          </h4>
          <ManualPreview
            key={`${selected.digest}:${entry.revision}`}
            entry={entry}
            catalog={catalog}
            release={selected}
            pending={pending}
            request={request}
          />
        </div>
      )}
      <div data-extension-versions="">
        <h4>
          <T>Versions and permissions</T>
        </h4>
        <span>{entry.id}</span>
        {installedOnly
          ? selected && (
              <div className="grid gap-1">
                {selected.withdrawn && <T>Withdrawn</T>}
                <PackagePermissions target={selected} />
              </div>
            )
          : entry.releases.map((release) => (
              <DocumentRelease
                key={`${release.digest}:${entry.revision}`}
                entry={entry}
                release={release}
                pending={pending}
                request={request}
              />
            ))}
      </div>
      {selected && (
        <div data-extension-lifecycle="">
          <Button
            size="xs"
            variant="secondary"
            disabled={pending || (selected.withdrawn && !entry.enabled)}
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
      )}
    </div>
  );
}

function ExtensionRow(props: PackageProps) {
  const { entry, standalone } = props;
  const gt = useGT();
  const summary = packageSummary(entry);
  const { installed: selected, current, bundledMarkdown } = summary;
  const title = current?.title ?? entry.id;
  const Icon = current?.navigation
    ? SidebarSimple
    : current?.summary
      ? Lightning
      : current?.view === "lines"
        ? ListBullets
        : current?.preview
          ? FileText
          : PuzzlePiece;
  const features = [
    current?.navigation && gt("Space view"),
    current?.preview && (current.view === "lines" ? gt("List preview") : gt("Manual input")),
    current?.summary && gt("Event titles"),
  ].filter(Boolean);

  const body = <PackageBody {...props} {...summary} />;
  return (
    <article className="min-w-0" aria-label={title}>
      {standalone ? (
        <div data-market-package="">
          <header>
            <span
              data-view-mark={
                current?.navigation ? "file" : current?.summary ? "observation" : "artifact"
              }
            >
              <Icon size="1em" aria-hidden="true" />
            </span>
            <div>
              <h2 data-extension-detail-heading="" tabIndex={-1}>
                {title}
              </h2>
              <p>{features.join(" · ") || gt("Selected text")}</p>
            </div>
            <span data-extension-state="">
              {current?.withdrawn
                ? gt("Withdrawn")
                : !selected
                  ? gt("Not installed")
                  : entry.enabled
                    ? gt("Enabled")
                    : gt("Disabled")}
            </span>
          </header>
          {bundledMarkdown && (
            <p>
              <T>
                Select a Markdown passage in the editor to extract plain text. Try a sample below,
                then copy the result or share the selection with an authorized Bot.
              </T>
            </p>
          )}{" "}
          {body}
        </div>
      ) : (
        <details data-document-package="">
          {" "}
          <summary data-extension-row="">
            <span
              data-extension-mark=""
              data-kind={current?.navigation ? "view" : current?.summary ? "automation" : "plugin"}
            >
              <Icon size={19} aria-hidden="true" />
            </span>
            <span data-extension-item-copy="">
              <strong>{title}</strong>
              <span>
                {[features.length ? features.join(" · ") : gt("Selected text"), current?.version]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span data-extension-state="" data-active={entry.enabled ? "" : undefined}>
              {current?.withdrawn ? (
                <T>Withdrawn</T>
              ) : !selected ? (
                <T>Not installed</T>
              ) : entry.enabled ? (
                <T>Enabled</T>
              ) : (
                <T>Disabled</T>
              )}
            </span>
            <CaretDown size={14} aria-hidden="true" />
          </summary>
          {body}
        </details>
      )}
    </article>
  );
}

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
      } else if (response.kind === "catalog") setCatalog(response.extensions);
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
  return { pending, error, request, catalog };
}

function PackageResults({
  catalog,
  pending,
  request,
  bots,
  options,
}: Actions & {
  catalog: readonly DocumentExtensionState[];
  bots: Bots;
  options: DocumentExtensionsProps;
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
                pending={pending}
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
            />
          );
        })}
      </div>
    </>
  );
}

function HostPackages(options: DocumentExtensionsProps) {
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
  const { pending, error, request, catalog } = useHostCatalog(environmentId);
  if (importOnly)
    return (
      <div data-extension-import="">
        <p>
          <T>Review a JSON package from your device or start with an example.</T>
        </p>
        <PackageEditor catalog={catalog} pending={pending} request={request} />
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
          {!matchesInstalled && (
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
      {catalog && (
        <PackageResults
          catalog={catalog}
          pending={pending}
          request={request}
          bots={bots}
          options={options}
        />
      )}
      {!matchesInstalled && !matchesCatalog && !selectedId && (
        <div data-extension-create="">
          <RequestPackage environmentId={environmentId} bots={bots} />
          <details data-document-editor="">
            <summary>
              <T>Import or create a package</T>
            </summary>
            <PackageEditor catalog={catalog} pending={pending} request={request} />
          </details>
        </div>
      )}
    </>
  );
}

export function DocumentExtensions(props: DocumentExtensionsProps) {
  const { environmentId, matchesInstalled, matchesCatalog } = props;
  const host = useEnvironment(environmentId);
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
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
      ) : !write || !operate ? (
        <T>Managing packages requires Host settings and operation access.</T>
      ) : (
        <HostPackages key={environmentId} {...props} />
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
          <Icon size="1em" aria-hidden="true" />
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
