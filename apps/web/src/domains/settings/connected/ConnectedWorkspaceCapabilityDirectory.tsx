import { DocumentExtensions } from "../extensions/DocumentExtensions";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type { ManagedSkillPackage } from "@exodus/contracts/bot";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, msg, useGT, useMessages } from "gt-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import {
  ExternalMcpHost,
  type ExternalMcpInventory,
} from "~/domains/work/automation/sources/ExternalAccountsPanel";
import { useEnvironmentScope } from "~/environments/access";
import { useEnvironmentPresentation, useEnvironmentProviders } from "~/environments/environments";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";
import {
  ArrowBendUpLeft,
  BookOpen,
  CaretLeft,
  CaretRight,
  Link,
  MagnifyingGlass,
  PuzzlePiece,
  X,
} from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { ConnectedBotSkillsSection } from "./ConnectedBotSkillsSection";
import "./workspaceCapabilities.css";

type Scope = "discover" | "installed";
type Kind = "plugin" | "skill" | "mcp";
type Filter = Kind | "all";
type Detail =
  | { readonly type: "source"; readonly kind: Kind }
  | { readonly type: "skill" | "mcp"; readonly id: string };
type Browse = { readonly filter: Filter; readonly query: string };
type McpService = ExternalMcpInventory["services"][number];
const EMPTY_BROWSE: Browse = { filter: "all", query: "" };

const SOURCES = {
  skill: {
    category: msg("Skills"),
    title: msg("Local Skills"),
    summary: msg("Give neighbors reusable instructions from a Markdown file."),
    source: msg("Local file"),
    details: msg(
      "Import a trusted SKILL.md file from this device. It is a text instruction, not an executable plugin. Installing it does not give it to a neighbor.",
    ),
    icon: BookOpen,
  },
  mcp: {
    category: msg("MCP"),
    title: msg("External MCP"),
    summary: msg("Connect tools from a service you know and choose who can use them."),
    source: msg("Manual connection"),
    details: msg(
      "Add a service URL in the Host connection form. Saving the address does not check the service, run a tool or grant access to a neighbor.",
    ),
    icon: Link,
  },
  plugin: {
    category: msg("Plugins"),
    title: msg("Published plugins"),
    summary: msg("Review and install document extensions on this host."),
    source: msg("Local catalog"),
    details: msg(
      "Test a document package or ask a Bot to draft one. Publishing here only adds it to this host.",
    ),
    icon: PuzzlePiece,
  },
} as const;
const DISCOVERY_ORDER = ["skill", "mcp", "plugin"] as const;

function matches(query: string, terms: readonly string[]) {
  const index = terms.map((term) => term.normalize("NFKC").toLocaleLowerCase()).join(" ");
  return query
    .normalize("NFKC")
    .toLocaleLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => index.includes(word));
}

function KindMark({ kind }: { readonly kind: Kind }) {
  const Icon = SOURCES[kind].icon;
  return (
    <span data-extension-mark="" data-kind={kind} aria-hidden="true">
      <Icon size={21} weight="regular" />
    </span>
  );
}

function EmptyResult({ children }: { readonly children: ReactNode }) {
  return (
    <div data-extensions-empty="" role="status">
      {children}
    </div>
  );
}

function SkillState({ skill }: { readonly skill: ManagedSkillPackage }) {
  return (
    <span data-extension-state="" data-active={skill.supported && skill.enabled ? "" : undefined}>
      {skill.supported ? (
        skill.enabled ? (
          <T>Installed · enabled</T>
        ) : (
          <T>Installed · disabled</T>
        )
      ) : (
        <T>Unavailable on this Host</T>
      )}
    </span>
  );
}

function ExtensionRow({
  kind,
  itemKey,
  title,
  subtitle,
  status,
  onOpen,
}: {
  readonly kind: Kind;
  readonly itemKey: string;
  readonly title: string;
  readonly subtitle: string;
  readonly status: ReactNode;
  readonly onOpen: () => void;
}) {
  return (
    <li>
      <button type="button" data-extension-row="" data-extension-origin={itemKey} onClick={onOpen}>
        <KindMark kind={kind} />
        <span data-extension-item-copy="">
          <strong>{title}</strong>
          <span>{subtitle}</span>
        </span>
        {status}
        <CaretRight size={14} aria-hidden="true" />
      </button>
    </li>
  );
}

interface WorkspaceCapabilityDirectoryProps {
  readonly environmentId: EnvironmentId | null;
  readonly onClose: () => void;
}

export function ConnectedWorkspaceCapabilityDirectory({
  environmentId,
  onClose,
}: WorkspaceCapabilityDirectoryProps) {
  const gt = useGT();
  const t = useMessages();
  const [scope, setScope] = useState<Scope>("discover");
  const [filters, setFilters] = useState<Record<Scope, Browse>>({
    discover: EMPTY_BROWSE,
    installed: EMPTY_BROWSE,
  });
  const browse = filters[scope];
  const updateBrowse = (patch: Partial<Browse>) =>
    setFilters((previous) => ({ ...previous, [scope]: { ...previous[scope], ...patch } }));
  const [detail, setDetail] = useState<Detail | null>(null);
  const [manager, setManager] = useState<Kind | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const origin = useRef<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const { presentation } = useEnvironmentPresentation(environmentId);
  const liveEnvironment = presentation?.connection.phase === "connected" ? environmentId : null;
  const config = liveEnvironment === null ? null : presentation?.serverConfig;
  const canRead = useEnvironmentScope(liveEnvironment, AuthOrchestrationReadScope);
  const canManageMcp = useEnvironmentScope(liveEnvironment, AuthSettingsWriteScope);
  const canOperate = useEnvironmentScope(liveEnvironment, AuthOrchestrationOperateScope);
  const providers = useEnvironmentProviders();
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const skillWriter =
    liveEnvironment !== null && canRead && canManageMcp && canOperate
      ? { environmentId: liveEnvironment, dispatchCommand }
      : undefined;
  const domain = useExodusDomainProjection(canRead ? liveEnvironment : null);
  const skills =
    liveEnvironment !== null && canRead && domain.status === "ready"
      ? Object.values(domain.state.managedSkills)
      : [];
  const hostLabel = config?.environment.label;
  const discoverLabel = gt("Discover");
  const installedLabel = gt("Installed & connected");
  const activeLabel = scope === "discover" ? discoverLabel : installedLabel;
  const shown = (kind: Kind) => browse.filter === "all" || browse.filter === kind;
  const open = (next: Detail, id: string) => {
    origin.current = id;
    setDetail(next);
  };
  const back = () => {
    if (manager) setManager(null);
    else setDetail(null);
  };
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- restore the exact directory item after replacing the detail/connection view
  useLayoutEffect(() => {
    const root = page.current;
    if (!root) return;
    if (detail || manager) {
      root.querySelector<HTMLElement>("[data-extension-detail-heading]")?.focus();
      return;
    }
    if (!origin.current) return;
    const original = root.querySelector<HTMLElement>(
      '[data-extension-origin="' + CSS.escape(origin.current) + '"]',
    );
    (original ?? search.current)?.focus();
    origin.current = null;
  }, [detail, manager, origin]);

  const skillRows = skills.filter((skill) =>
    matches(browse.query, [
      skill.name,
      skill.description,
      skill.release,
      t(SOURCES.skill.category),
    ]),
  );
  const sources = DISCOVERY_ORDER.filter(
    (kind) =>
      shown(kind) &&
      matches(browse.query, [
        t(SOURCES[kind].category),
        t(SOURCES[kind].title),
        t(SOURCES[kind].summary),
        t(SOURCES[kind].source),
        kind === "skill" ? "SKILL.md Markdown" : kind,
      ]),
  );

  function browseDetail(kind: Kind) {
    const source = SOURCES[kind];
    return (
      <article data-extension-detail="" data-kind={kind}>
        <KindMark kind={kind} />
        <div>
          <span data-extension-type="">{t(source.category)}</span>
          <h2 tabIndex={-1} data-extension-detail-heading="">
            {t(source.title)}
          </h2>
          <p>{t(source.details)}</p>
          <div data-extension-detail-actions="">
            {kind === "mcp" &&
              (liveEnvironment !== null && canManageMcp ? (
                <Button size="sm" onClick={() => setManager("mcp")}>
                  {gt("Open MCP connections")}
                </Button>
              ) : (
                <p>{gt("Managing MCP services requires host settings access.")}</p>
              ))}
            {kind === "skill" &&
              (liveEnvironment !== null && canRead && config?.managedSkillsSupported ? (
                <Button size="sm" onClick={() => setManager("skill")}>
                  {gt("Open Skills manager")}
                </Button>
              ) : (
                <p>
                  {liveEnvironment === null
                    ? gt("Connect a host to manage its skills and MCP services.")
                    : !canRead
                      ? gt("Reading skills requires workspace read access.")
                      : config?.managedSkillsSupported === false
                        ? gt("This host cannot load local Markdown skills.")
                        : gt("Waiting for host capability information…")}
                </p>
              ))}
            {kind === "plugin" &&
              (liveEnvironment ? (
                <Button size="sm" onClick={() => setManager("plugin")}>
                  {gt("Open local catalog")}
                </Button>
              ) : (
                <T>Host disconnected</T>
              ))}
          </div>
        </div>
      </article>
    );
  }

  function itemDetail(kind: "skill" | "mcp", item: ManagedSkillPackage | McpService | undefined) {
    return (
      <article data-extension-detail="" data-kind={kind}>
        <KindMark kind={kind} />
        <div>
          <span data-extension-type="">{t(SOURCES[kind].category)}</span>
          <h2 tabIndex={-1} data-extension-detail-heading="">
            {item?.name ?? gt("Extension unavailable")}
          </h2>
          {!item ? (
            <p>
              <T>The Host no longer reports this extension.</T>
            </p>
          ) : "release" in item ? (
            <>
              <p>{item.description}</p>
              <p>
                <T>Local SKILL.md</T> · {item.release}
              </p>
              <div data-extension-detail-actions="">
                <SkillState skill={item} />
                <Button size="sm" variant="secondary" onClick={() => setManager("skill")}>
                  {gt("Open Skills manager")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p data-extension-endpoint="">{item.endpoint}</p>
              <p>
                {item.status}
                {item.toolCount !== null
                  ? " · " + t(msg("{count} advertised tools"), { count: item.toolCount })
                  : ""}
              </p>
              <p>
                <T>Finding tools does not authorize a neighbor to run them.</T>
              </p>
              <div data-extension-detail-actions="">
                {canManageMcp && (
                  <Button size="sm" variant="secondary" onClick={() => setManager("mcp")}>
                    {gt("Open MCP connections")}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </article>
    );
  }

  function installedPane(mcp?: ExternalMcpInventory) {
    if (detail?.type === "mcp") {
      if (mcp?.busy || mcp?.error)
        return (
          <article data-extension-detail="" data-kind="mcp">
            <KindMark kind="mcp" />
            <div>
              <h2 tabIndex={-1} data-extension-detail-heading="">
                {t(SOURCES.mcp.title)}
              </h2>
              {mcp.error ? (
                <p role="alert">{mcp.error}</p>
              ) : (
                <p role="status">
                  <T>Checking host settings…</T>
                </p>
              )}
              {mcp.error && (
                <Button size="sm" variant="secondary" onClick={mcp.refresh}>
                  {gt("Retry")}
                </Button>
              )}
            </div>
          </article>
        );
      return itemDetail(
        "mcp",
        mcp?.services.find(({ serverId }) => serverId === detail.id),
      );
    }
    const services =
      mcp?.services.filter((service) =>
        matches(browse.query, [service.name, service.endpoint, t(SOURCES.mcp.category)]),
      ) ?? [];

    return (
      <section role="tabpanel" aria-label={installedLabel} data-extension-inventory="">
        {liveEnvironment === null ? (
          <EmptyResult>
            <strong>
              <T>Host not connected</T>
            </strong>
            <p>
              <T>Connect a host to manage its skills and MCP services.</T>
            </p>
          </EmptyResult>
        ) : (
          <>
            {shown("skill") && (
              <section aria-label={t(SOURCES.skill.category)} data-extension-shelf="">
                <div data-extension-shelf-header="">
                  <h2>{t(SOURCES.skill.category)}</h2>
                  {canRead && config?.managedSkillsSupported && (
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      data-extension-origin="skill-manage"
                      onClick={() => {
                        open({ type: "source", kind: "skill" }, "skill-manage");
                        setManager("skill");
                      }}
                    >
                      {gt("Open Skills manager")}
                    </Button>
                  )}
                </div>
                {!canRead ? (
                  <p>
                    <T>Reading skills requires workspace read access.</T>
                  </p>
                ) : domain.status !== "ready" ? (
                  <p role="status">
                    <T>Waiting for host capability information…</T>
                  </p>
                ) : skillRows.length > 0 ? (
                  <ul>
                    {skillRows.map((skill) => (
                      <ExtensionRow
                        key={skill.skillId}
                        kind="skill"
                        itemKey={"skill:" + skill.skillId}
                        title={skill.name}
                        subtitle={t(msg("Local SKILL.md")) + " · " + skill.release}
                        status={<SkillState skill={skill} />}
                        onOpen={() =>
                          open({ type: "skill", id: skill.skillId }, "skill:" + skill.skillId)
                        }
                      />
                    ))}
                  </ul>
                ) : (
                  <p>
                    {skills.length
                      ? gt("No matching extensions.")
                      : gt("No local skills installed")}
                  </p>
                )}
              </section>
            )}
            {shown("mcp") && (
              <section aria-label={t(SOURCES.mcp.category)} data-extension-shelf="">
                <div data-extension-shelf-header="">
                  <h2>{t(SOURCES.mcp.category)}</h2>
                  {canManageMcp && (
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      onClick={() => {
                        open({ type: "source", kind: "mcp" }, "mcp-manage");
                        setManager("mcp");
                      }}
                      data-extension-origin="mcp-manage"
                    >
                      {gt("Open MCP connections")}
                    </Button>
                  )}
                </div>
                {!canManageMcp ? (
                  <p>
                    <T>Managing MCP services requires host settings access.</T>
                  </p>
                ) : mcp?.busy ? (
                  <p role="status">
                    <T>Checking host settings…</T>
                  </p>
                ) : mcp?.error ? (
                  <div data-extension-inline-error="">
                    <p role="alert">{mcp.error}</p>
                    <Button size="xs" variant="secondary" onClick={mcp.refresh}>
                      {gt("Retry")}
                    </Button>
                  </div>
                ) : services.length > 0 ? (
                  <ul>
                    {services.map((service) => (
                      <ExtensionRow
                        key={service.serverId}
                        kind="mcp"
                        itemKey={"mcp:" + service.serverId}
                        title={service.name}
                        subtitle={service.endpoint}
                        status={
                          <span
                            data-extension-state=""
                            data-active={service.state === "available" ? "" : undefined}
                          >
                            {service.status}
                          </span>
                        }
                        onOpen={() =>
                          open({ type: "mcp", id: service.serverId }, "mcp:" + service.serverId)
                        }
                      />
                    ))}
                  </ul>
                ) : (
                  <p>
                    {mcp?.services.length
                      ? gt("No matching extensions.")
                      : gt("No MCP services configured on this host.")}
                  </p>
                )}
              </section>
            )}
            {shown("plugin") && liveEnvironment && (
              <DocumentExtensions key={liveEnvironment} environmentId={liveEnvironment} />
            )}
          </>
        )}
      </section>
    );
  }

  return (
    <div
      data-slot="workspace-capabilities"
      data-testid="workspace-capabilities"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !detail) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !event.nativeEvent.isComposing) back();
      }}
    >
      <div data-capabilities-page="" ref={page}>
        <header data-capabilities-header="">
          <div>
            <p data-extension-kicker="">
              <PuzzlePiece size={14} aria-hidden="true" />
              <T>Workspace library</T>
            </p>
            <h1 data-capabilities-heading="" tabIndex={-1}>
              {gt("Extensions")}
            </h1>
            <p>
              <T>Discover plugins, bring your own Skills, or connect tools through MCP.</T>
            </p>
          </div>
          <Button size="sm" variant="ghost-muted" onClick={onClose}>
            <ArrowBendUpLeft size={15} aria-hidden="true" />
            {gt("Back to workspace")}
          </Button>
        </header>
        {detail ? (
          <div data-extension-detail-nav="">
            <Button size="sm" variant="ghost-muted" onClick={back}>
              <CaretLeft size={15} aria-hidden="true" />
              {manager ? gt("Back to extension details") : activeLabel}
            </Button>
          </div>
        ) : (
          <>
            <div data-extension-nav="">
              <SegmentedControl
                variant="text"
                ariaLabel={gt("Extension directory")}
                items={[
                  { id: "discover", label: discoverLabel },
                  { id: "installed", label: installedLabel },
                ]}
                value={scope}
                onValueChange={setScope}
              />
              <span
                data-extension-host=""
                data-connected={liveEnvironment !== null ? "" : undefined}
              >
                {hostLabel
                  ? t(msg("Host: {name}"), { name: hostLabel })
                  : liveEnvironment === null
                    ? gt("Host not connected")
                    : gt("Waiting for host capability information…")}
              </span>
            </div>
            <div data-extension-tools="">
              <div data-extension-filters="" role="group" aria-label={gt("Extension type")}>
                {(["all", "plugin", "skill", "mcp"] as const).map((filter) => (
                  <button
                    type="button"
                    key={filter}
                    aria-pressed={browse.filter === filter}
                    onClick={() => updateBrowse({ filter })}
                  >
                    {filter === "all" ? gt("All extensions") : t(SOURCES[filter].category)}
                  </button>
                ))}
              </div>
              <div data-extension-search="" role="search">
                <MagnifyingGlass size={16} aria-hidden="true" />
                <input
                  type="search"
                  aria-label={
                    scope === "discover"
                      ? gt("Search extensions")
                      : gt("Search installed extensions")
                  }
                  placeholder={
                    scope === "discover"
                      ? gt("Search extensions")
                      : gt("Search installed extensions")
                  }
                  ref={search}
                  value={browse.query}
                  onChange={(event) => updateBrowse({ query: event.target.value })}
                />
                {browse.query && (
                  <button
                    type="button"
                    onClick={() => {
                      updateBrowse({ query: "" });
                      search.current?.focus();
                    }}
                    aria-label={gt("Clear search")}
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </>
        )}

        {manager === "plugin" ? (
          <section data-extension-management="">
            <h2 tabIndex={-1} data-extension-detail-heading="">
              {t(SOURCES.plugin.source)}
            </h2>
            {liveEnvironment ? (
              <DocumentExtensions key={liveEnvironment} environmentId={liveEnvironment} />
            ) : (
              <T>Host disconnected</T>
            )}
          </section>
        ) : manager === "mcp" ? (
          <section data-extension-management="">
            <h2 tabIndex={-1} data-extension-detail-heading="">
              {gt("MCP connections")}
            </h2>
            {liveEnvironment !== null && canManageMcp ? (
              <ExternalMcpHost key={liveEnvironment} environmentId={liveEnvironment} />
            ) : (
              <p>
                <T>Managing MCP services requires host settings access.</T>
              </p>
            )}
          </section>
        ) : manager === "skill" ? (
          <section data-extension-management="">
            <h2 tabIndex={-1} data-extension-detail-heading="">
              {t(SOURCES.skill.title)}
            </h2>
            {liveEnvironment === null || !canRead ? (
              <p>
                <T>Connect a host to manage its skills and MCP services.</T>
              </p>
            ) : domain.status !== "ready" || config?.managedSkillsSupported === undefined ? (
              <p role="status">
                <T>Waiting for host capability information…</T>
              </p>
            ) : (
              <ConnectedBotSkillsSection
                state={domain.state}
                providers={providers.get(liveEnvironment) ?? []}
                supported={config.managedSkillsSupported}
                writer={skillWriter}
              />
            )}
          </section>
        ) : detail?.type === "source" ? (
          browseDetail(detail.kind)
        ) : detail?.type === "skill" ? (
          itemDetail(
            "skill",
            skills.find((skill) => skill.skillId === detail.id),
          )
        ) : scope === "installed" ? (
          liveEnvironment !== null && canManageMcp && shown("mcp") ? (
            <ExternalMcpHost
              key={liveEnvironment}
              environmentId={liveEnvironment}
              renderInventory={installedPane}
            />
          ) : (
            installedPane()
          )
        ) : (
          <section role="tabpanel" aria-label={discoverLabel} data-extension-discover="">
            {sources.length ? (
              <ul data-extension-cards="">
                {sources.map((kind) => (
                  <li key={kind}>
                    <button
                      type="button"
                      data-extension-card=""
                      data-kind={kind}
                      data-extension-origin={kind}
                      onClick={() => open({ type: "source", kind }, kind)}
                    >
                      <span data-extension-card-top="">
                        <KindMark kind={kind} />
                        <span data-extension-type="">{t(SOURCES[kind].category)}</span>
                      </span>
                      <span data-extension-card-copy="">
                        <strong>{t(SOURCES[kind].title)}</strong>
                        <span>{t(SOURCES[kind].summary)}</span>
                      </span>
                      <span data-extension-card-foot="">
                        <span>{t(SOURCES[kind].source)}</span>
                        <CaretRight size={15} aria-hidden="true" />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyResult>
                <strong>
                  <T>No matching extensions.</T>
                </strong>
                <p>
                  <T>Try a different search or extension type.</T>
                </p>
              </EmptyResult>
            )}
            <p data-extension-directory-note="">
              <T>
                Discover what you can add. Your own Skills and MCP connections are listed under
                Installed &amp; connected.
              </T>
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
