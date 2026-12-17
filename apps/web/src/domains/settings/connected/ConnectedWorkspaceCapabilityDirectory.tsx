import {
  McpAssignmentRow,
  SOURCES,
  KindMark,
  EmptyResult,
  SkillState,
} from "../extensions/ExtensionInventory";
import { InventoryAssignment } from "../extensions/InventoryAssignment";
import { ConnectorDirectory } from "../extensions/ConnectorDirectory";
import type { ConnectorPreset } from "../extensions/connectorCatalog";
import { SkillAudience, InstalledSkillShelves } from "../extensions/SkillAudience";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { WorkspaceViewDirectory } from "../view-catalog/WorkspaceViewDirectory";
import { RequestPackage } from "../extensions/DocumentAuthoring";
import { DocumentExtensions } from "../extensions/DocumentExtensions";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type { ManagedSkillPackage } from "@exodus/contracts/bot";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, msg, useGT, useMessages } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import {
  ExternalMcpHost,
  type ExternalMcpInventory,
} from "~/domains/work/automation/sources/ExternalAccountsPanel";
import { useEnvironmentScope } from "~/environments/access";
import { useEnvironmentPresentation, useEnvironmentProviders } from "~/environments/environments";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";
import { CaretRight } from "~/ui/icons";
import {
  ExtensionDirectoryHeader,
  type Scope,
  type Kind,
  type Filter,
  type Browse,
} from "../extensions/ExtensionDirectoryHeader";
import { Button } from "~/ui/primitives/button";
import {
  SkillListing,
  SkillSourceDetail,
  skillSources,
  publisherForSkill,
  type SkillSource,
} from "../extensions/SkillSources";
import { ConnectedBotSkillsSection, managedSkillWrite } from "./ConnectedBotSkillsSection";
import "./workspaceCapabilities.css";

function nextArtwork(current: number | null) {
  const draw = Math.floor(Math.random() * (current === null ? 4 : 3));
  return current !== null && draw >= current ? draw + 1 : draw;
}
type Detail =
  | { type: "guide"; source: SkillSource; name: string }
  | { readonly type: "connector"; readonly preset: ConnectorPreset; readonly name: string }
  | { readonly type: "view" | "package"; readonly id: string; readonly name: string }
  | { readonly type: "add" }
  | { readonly type: "source"; readonly kind: Kind }
  | { readonly type: "skill" | "mcp"; readonly id: string; readonly name: string };
type McpService = ExternalMcpInventory["services"][number];
const EMPTY_BROWSE: Browse = { filter: "all", query: "" };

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

interface WorkspaceCapabilityDirectoryProps {
  readonly initialFilter?: Filter | undefined;
  readonly spaceStore?: SpaceStore | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly onMonitoring?: (() => void) | undefined;
  readonly onClose: () => void;
}

export function ConnectedWorkspaceCapabilityDirectory({
  environmentId,
  onMonitoring,
  initialFilter = "all",
  spaceStore = defaultSpaceStore,
  onClose,
}: WorkspaceCapabilityDirectoryProps) {
  const gt = useGT();
  const t = useMessages();
  const [art, setArt] = useState<number | null>(null);
  const [botFilter, setBotFilter] = useState<BotId | null>(null);
  const [scope, setScope] = useState<Scope>("discover");
  const [filters, setFilters] = useState<Record<Scope, Browse>>({
    discover: { ...EMPTY_BROWSE, filter: initialFilter },
    installed: EMPTY_BROWSE,
  });
  const browse = filters[scope];
  const updateBrowse = (patch: Partial<Browse>) =>
    setFilters((previous) => ({ ...previous, [scope]: { ...previous[scope], ...patch } }));
  const [detail, setDetail] = useState<Detail | null>(null);
  const [manager, setManager] = useState<"skill" | "mcp" | null>(null);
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
  const skillSource = (skill: ManagedSkillPackage) =>
    skill.components?.name ??
    (skill.fileCount
      ? gt("Skill folder · {count} files", { count: skill.fileCount })
      : gt("Local SKILL.md"));
  const shown = (kind: Kind) => browse.filter === "all" || browse.filter === kind;
  const packageFilter =
    browse.filter === "view" || browse.filter === "automation" ? browse.filter : "all";
  const showPackages = shown("plugin") || packageFilter !== "all";
  const filterNames: Record<Filter, string> = {
    all: gt("All extensions"),
    view: gt("Views"),
    plugin: t(SOURCES.plugin.category),
    skill: t(SOURCES.skill.category),
    mcp: t(SOURCES.mcp.category),
    automation: gt("Automations"),
  };
  const matchesPackage = (terms: readonly string[]) =>
    matches(browse.query, [...terms, t(SOURCES.plugin.category)]);

  const [fromAdd, setFromAdd] = useState(false);
  const scroll = useRef(0);
  const category = browse.filter !== "all";
  const selectCategory = (filter: Filter) => {
    updateBrowse({ filter });
    page.current?.parentElement?.scrollTo(0, 0);
  };
  const open = (next: Detail, id: string) => {
    setArt(nextArtwork(art));
    setFromAdd(detail?.type === "add");
    if (detail?.type !== "add") scroll.current = page.current?.parentElement?.scrollTop ?? 0;
    origin.current = id;
    setDetail(next);
  };
  const back = () => {
    if (manager) setManager(null);
    else if (fromAdd) {
      setFromAdd(false);
      origin.current = "add";
      setDetail({ type: "add" });
    } else if (detail) setDetail(null);
    else selectCategory("all");
  };
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- restore the exact directory item after replacing the detail/connection view
  useLayoutEffect(() => {
    const root = page.current;
    if (!root) return;
    if (detail || manager) {
      root.parentElement?.scrollTo(0, 0);
      root.querySelector<HTMLElement>("[data-extension-detail-heading]")?.focus();
      return;
    }
    if (!origin.current) return;
    const original = root.querySelector<HTMLElement>(
      '[data-extension-origin="' + CSS.escape(origin.current) + '"]',
    );
    root.parentElement?.scrollTo(0, scroll.current);
    (original ?? search.current)?.focus({ preventScroll: true });
    origin.current = null;
  }, [detail, manager, origin, scroll, page, search]);

  const bots =
    canRead && domain.status === "ready"
      ? Object.values(domain.state.bots).filter(
          (bot) => bot.lifecycle === "active" && !bot.deletionBarrierAt,
        )
      : [];
  const selectedBot =
    scope === "installed" && browse.filter !== "view"
      ? (bots.find((bot) => bot.botId === botFilter)?.botId ?? null)
      : null;
  const skillRows = skills.filter(
    (skill) =>
      (!selectedBot ||
        Object.values(domain.state.skillConfigs).some(
          (config) =>
            config.enabled && config.botId === selectedBot && config.skillId === skill.skillId,
        )) &&
      matches(browse.query, [
        skill.name,
        publisherForSkill(skill)?.author ?? "",
        publisherForSkill(skill)?.name ?? "",
        skill.description,
        skill.release,
        t(SOURCES[skill.source === "pi_package" ? "plugin" : "skill"].category),
      ]),
  );
  const guides = skillSources.filter(
    (item) =>
      shown(item.kind) &&
      matches(browse.query, [
        item.author,
        item.name,
        item.id,
        t(item.summary),
        t(SOURCES[item.kind].category),
      ]),
  );
  const sources = DISCOVERY_ORDER.filter(
    (kind) =>
      detail?.type === "add" ||
      (shown(kind) &&
        matches(browse.query, [
          t(SOURCES[kind].category),
          t(SOURCES[kind].title),
          t(SOURCES[kind].summary),
          t(SOURCES[kind].source),
          kind === "skill" ? "SKILL.md Markdown" : kind,
        ])),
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
          <div data-view-picture="">
            <div data-audience-paper="">
              <p>{t(source.details)}</p>
            </div>
          </div>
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
          </div>
        </div>
      </article>
    );
  }

  function itemDetail(kind: Kind, item: ManagedSkillPackage | McpService | undefined) {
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
              {domain.status === "ready" && (
                <SkillAudience
                  key={item.skillId}
                  state={domain.state}
                  skill={item}
                  writer={skillWriter}
                />
              )}
              <p>{item.description}</p>
              {item.components && (
                <details>
                  <summary>
                    {gt("{skills} Skills · {prompts} prompts · {hooks} hooks", {
                      skills: item.components.skills.length,
                      prompts: item.components.prompts.length,
                      hooks: item.components.hooks.length,
                    })}
                  </summary>
                  <p>{item.components.skills.join(", ")}</p>
                  <p>{item.components.hooks.join(", ")}</p>
                </details>
              )}
              <p>
                {skillSource(item)} · {item.release}
              </p>
              <div data-extension-detail-actions="">
                <SkillState skill={item} />
                {item.name === skillSources[0].id &&
                  item.source !== "pi_package" &&
                  skillWriter && (
                    <Button
                      size="sm"
                      onClick={() =>
                        setDetail({
                          type: "guide",
                          source: skillSources[0],
                          name: skillSources[0].name,
                        })
                      }
                    >
                      {gt("Review plugin folder")}
                    </Button>
                  )}
                <Button size="sm" variant="secondary" onClick={() => setManager("skill")}>
                  {gt("Open Skills manager")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div data-view-picture="">
                <div data-audience-paper="">
                  <p data-extension-endpoint="">{item.endpoint}</p>
                </div>
              </div>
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
      mcp?.services.filter(
        (service) =>
          (!selectedBot || service.botIds.includes(selectedBot)) &&
          matches(browse.query, [service.name, service.endpoint, t(SOURCES.mcp.category)]),
      ) ?? [];

    return (
      <section role="tabpanel" aria-label={installedLabel} data-extension-inventory="">
        <InventoryAssignment
          key={liveEnvironment ?? "offline"}
          bots={browse.filter === "view" ? [] : bots}
          selected={selectedBot}
          select={setBotFilter}
        >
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
              <InstalledSkillShelves
                skillRows={skillRows}
                hasSkills={skills.some((skill) => skill.source !== "pi_package")}
                filter={browse.filter}
                state={domain.status === "ready" ? domain.state : undefined}
                canRead={canRead}
                supported={!!config?.managedSkillsSupported}
                writer={skillWriter}
                skillSource={skillSource}
                open={(skill) =>
                  open(
                    { type: "skill", id: skill.skillId, name: skill.name },
                    "skill:" + skill.skillId,
                  )
                }
                manage={() => {
                  open({ type: "source", kind: "skill" }, "skill-manage");
                  setManager("skill");
                }}
              />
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
                        <McpAssignmentRow
                          key={service.serverId + ":" + service.version}
                          service={service}
                          bots={bots}
                          onOpen={() =>
                            open(
                              { type: "mcp", id: service.serverId, name: service.name },
                              "mcp:" + service.serverId,
                            )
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
              {showPackages && liveEnvironment && (
                <DocumentExtensions
                  key={liveEnvironment}
                  environmentId={liveEnvironment}
                  spaceStore={spaceStore}
                  matchesInstalled={matchesPackage}
                  assignedTo={selectedBot}
                  onSelect={(id, name) => open({ type: "package", id, name }, "package:" + id)}
                  capability={packageFilter}
                />
              )}
            </>
          )}
          {!selectedBot && viewList}
        </InventoryAssignment>
      </section>
    );
  }

  const sourceList = sources.length > 0 && (
    <section data-extension-add="">
      <h2>
        <T>Add from a source</T>
      </h2>
      <ul data-extension-cards="">
        {sources.map((kind) => (
          <li key={kind}>
            <button
              type="button"
              data-extension-card=""
              data-extension-origin={kind}
              onClick={() => open({ type: "source", kind }, kind)}
            >
              <KindMark kind={kind} />
              <span data-extension-item-copy="">
                <strong>{t(SOURCES[kind].title)}</strong>
                <span>{t(SOURCES[kind].source)}</span>
              </span>
              <CaretRight size={14} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
  const detailLabel =
    detail?.type === "add"
      ? gt("Add")
      : detail?.type === "source"
        ? t(SOURCES[detail.kind].title)
        : (detail?.name ?? null);
  const viewList = (browse.filter === "all" || browse.filter === "view") && (
    <WorkspaceViewDirectory
      store={spaceStore}
      installed={scope === "installed"}
      compact={scope === "discover" && !category && !browse.query}
      matches={(terms) => matches(browse.query, terms)}
      {...(!category && { onBrowse: () => selectCategory("view") })}
      onOpen={(id, name) => open({ type: "view", id, name }, "view:" + id)}
    />
  );
  return (
    <div
      data-art={art ?? undefined}
      data-slot="workspace-capabilities"
      data-testid="workspace-capabilities"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || (!detail && !category)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !event.nativeEvent.isComposing) back();
      }}
    >
      <div data-capabilities-page="" ref={page}>
        <ExtensionDirectoryHeader
          scope={scope}
          setScope={setScope}
          search={search}
          browse={browse}
          updateBrowse={updateBrowse}
          selectCategory={selectCategory}
          filterNames={filterNames}
          detailLabel={detailLabel}
          fromAdd={fromAdd}
          manager={!!manager}
          back={back}
          goTo={(target) => {
            setManager(null);
            setFromAdd(false);
            if (target === "add") {
              open({ type: "add" }, "add");
              return;
            }
            setDetail(null);
            if (target === "root") selectCategory("all");
          }}
          hostLabel={hostLabel}
          connected={liveEnvironment !== null}
          onClose={onClose}
        />
        {!manager && detail?.type === "guide" ? (
          <SkillSourceDetail
            key={liveEnvironment}
            source={detail.source}
            skills={skills}
            write={
              config?.managedSkillsSupported && domain.status === "ready"
                ? managedSkillWrite(skillWriter)
                : undefined
            }
            manage={() => setManager("skill")}
          />
        ) : detail?.type === "connector" ? (
          <ConnectorDirectory
            selected={detail.preset}
            environmentId={canManageMcp ? liveEnvironment : null}
          />
        ) : detail?.type === "view" ? (
          <WorkspaceViewDirectory
            store={spaceStore}
            selected={detail.id}
            onMonitoring={onMonitoring}
          />
        ) : detail?.type === "package" ? (
          liveEnvironment ? (
            <DocumentExtensions
              environmentId={liveEnvironment}
              spaceStore={spaceStore}
              selectedId={detail.id}
              onMonitoring={onMonitoring}
            />
          ) : (
            <T>Host disconnected</T>
          )
        ) : detail?.type === "add" ? (
          <div data-market-add="">
            <h2 data-extension-detail-heading="" tabIndex={-1}>
              <T>Add an extension</T>
            </h2>
            {sourceList}
            <aside data-extension-side="">
              {liveEnvironment && canRead && canManageMcp && canOperate && (
                <RequestPackage
                  key={liveEnvironment}
                  environmentId={liveEnvironment}
                  bots={domain.status === "ready" ? bots : null}
                />
              )}
            </aside>
          </div>
        ) : detail?.type === "source" && detail.kind === "plugin" ? (
          <section data-extension-management="">
            <h2 tabIndex={-1} data-extension-detail-heading="">
              {t(SOURCES.plugin.title)}
            </h2>
            {liveEnvironment ? (
              <DocumentExtensions
                key={liveEnvironment}
                environmentId={liveEnvironment}
                importOnly
              />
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
              <ExternalMcpHost
                key={liveEnvironment}
                environmentId={liveEnvironment}
                serviceId={detail?.type === "mcp" ? detail.id : undefined}
              />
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
            skills.some((skill) => skill.skillId === detail.id && skill.source === "pi_package")
              ? "plugin"
              : "skill",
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
            {viewList}
            <div data-extension-results="">
              {showPackages &&
                (liveEnvironment ? (
                  <DocumentExtensions
                    key={liveEnvironment}
                    environmentId={liveEnvironment}
                    capability={packageFilter}
                    spaceStore={spaceStore}
                    onSelect={(id, name) => open({ type: "package", id, name }, "package:" + id)}
                    onBrowse={!category ? () => selectCategory("plugin") : undefined}
                    matchesCatalog={matchesPackage}
                  />
                ) : (
                  <EmptyResult>
                    <T>Host disconnected</T>
                  </EmptyResult>
                ))}
              {!showPackages && !shown("mcp") && !guides.length && sources.length === 0 && (
                <EmptyResult>
                  <strong>
                    <T>No matching extensions.</T>
                  </strong>
                  <p>
                    <T>Try a different search or extension type.</T>
                  </p>
                </EmptyResult>
              )}
            </div>
            {shown("mcp") && (
              <ConnectorDirectory
                matches={(terms) => matches(browse.query, terms)}
                compact={!category && !browse.query}
                onBrowse={() => selectCategory("mcp")}
                onOpen={(preset) =>
                  open({ type: "connector", preset, name: preset.name }, "connector:" + preset.id)
                }
              />
            )}
            <SkillListing
              items={guides}
              open={(source) =>
                open({ type: "guide", source, name: source.name }, "guide:" + source.id)
              }
            />
            {sourceList}
          </section>
        )}
      </div>
    </div>
  );
}
