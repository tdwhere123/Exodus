import { SOURCES, KindMark, EmptyResult, SkillState } from "../extensions/ExtensionInventory";
import { InventoryAssignment } from "../extensions/InventoryAssignment";
import {
  ConnectorDirectory,
  McpShelf,
  InstalledConnectorDetail,
} from "../extensions/ConnectorDirectory";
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
import { T, useGT, useMessages } from "gt-react";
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

function useDirectoryHost(environmentId: EnvironmentId | null) {
  const gt = useGT();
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
  const skillSource = (skill: ManagedSkillPackage) =>
    skill.components?.name ??
    (skill.fileCount
      ? gt("Skill folder · {count} files", { count: skill.fileCount })
      : gt("Local SKILL.md"));
  const bots =
    canRead && domain.status === "ready"
      ? Object.values(domain.state.bots).filter(
          (bot) => bot.lifecycle === "active" && !bot.deletionBarrierAt,
        )
      : [];
  return {
    liveEnvironment,
    config,
    canRead,
    canManageMcp,
    providers,
    skillWriter,
    domain,
    skills,
    skillSource,
    bots,
  };
}

function useDirectoryNavigation(initialFilter: Filter) {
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
  const shown = (kind: Kind) => browse.filter === "all" || browse.filter === kind;
  const packageFilter: "view" | "automation" | "all" =
    browse.filter === "view" || browse.filter === "automation" ? browse.filter : "all";
  const showPackages = shown("plugin") || packageFilter !== "all";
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
  function browsePlugins() {
    setFilters((previous) => ({ ...previous, discover: { filter: "plugin", query: "" } }));
    setScope("discover");
    page.current?.parentElement?.scrollTo(0, 0);
    search.current?.focus({ preventScroll: true });
  }
  return {
    scope,
    setScope,
    browse,
    updateBrowse,
    detail,
    setDetail,
    manager,
    setManager,
    art,
    page,
    search,
    botFilter,
    setBotFilter,
    fromAdd,
    setFromAdd,
    category,
    selectCategory,
    open,
    back,
    shown,
    packageFilter,
    showPackages,
    browsePlugins,
  };
}
type Directory = {
  host: ReturnType<typeof useDirectoryHost>;
  nav: ReturnType<typeof useDirectoryNavigation>;
  spaceStore: SpaceStore;
  onMonitoring: WorkspaceCapabilityDirectoryProps["onMonitoring"];
};

function SkillDetail({ host, nav, id }: Directory & { id: string }) {
  const item = host.skills.find((skill) => skill.skillId === id);
  const kind = item?.source === "pi_package" ? "plugin" : "skill";
  const { domain, skillWriter, skillSource } = host;
  const { setManager, setDetail } = nav;
  const gt = useGT();
  const t = useMessages();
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
        ) : (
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
              {item.name === skillSources[0].id && item.source !== "pi_package" && skillWriter && (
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
        )}
      </div>
    </article>
  );
}

function InstalledPane({ directory, mcp }: { directory: Directory; mcp?: ExternalMcpInventory }) {
  const { host, nav } = directory;
  const { liveEnvironment, skills, bots, domain, canRead, config, skillWriter, skillSource } = host;
  const { browse, scope, botFilter, setBotFilter, shown, open, detail } = nav;
  const gt = useGT();
  const t = useMessages();
  if (detail?.type === "mcp") {
    return (
      <InstalledConnectorDetail mcp={mcp} id={detail.id} manage={() => nav.setManager("mcp")} />
    );
  }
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
  const piPlugins = skillRows.some((skill) => skill.source === "pi_package")
    ? "visible"
    : skills.some((skill) => skill.source === "pi_package")
      ? "filtered"
      : domain.status === "ready"
        ? "none"
        : "pending";
  return (
    <section role="tabpanel" aria-label={gt("Installed & connected")} data-extension-inventory="">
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
              manage={() => open({ type: "source", kind: "skill" }, "skill-manage")}
            />
            {shown("mcp") && (
              <McpShelf
                canManageMcp={host.canManageMcp}
                bots={bots}
                mcp={mcp}
                selectedBot={selectedBot}
                matches={(terms) => matches(browse.query, terms)}
                open={(service) =>
                  open(
                    { type: "mcp", id: service.serverId, name: service.name },
                    "mcp:" + service.serverId,
                  )
                }
                manage={() => open({ type: "source", kind: "mcp" }, "mcp-manage")}
              />
            )}
            {nav.showPackages && (
              <DirectoryPackages {...directory} installed={{ selectedBot, piPlugins }} />
            )}
          </>
        )}
        {!selectedBot && <DirectoryViews {...directory} />}
      </InventoryAssignment>
    </section>
  );
}

function DirectoryPackages({
  nav,
  host,
  spaceStore,
  installed,
}: Directory & {
  installed?: { selectedBot: BotId | null; piPlugins: "visible" | "filtered" | "none" | "pending" };
}) {
  const { liveEnvironment } = host;
  const { browse, open, packageFilter, category, selectCategory } = nav;
  const t = useMessages();
  const matchesPackage = (terms: readonly string[]) =>
    matches(browse.query, [...terms, t(SOURCES.plugin.category)]);
  if (!liveEnvironment)
    return (
      <EmptyResult>
        <T>Host disconnected</T>
      </EmptyResult>
    );
  return (
    <DocumentExtensions
      key={liveEnvironment}
      environmentId={liveEnvironment}
      capability={packageFilter}
      spaceStore={spaceStore}
      onSelect={(id, name) => open({ type: "package", id, name }, "package:" + id)}
      {...(installed
        ? {
            matchesInstalled: matchesPackage,
            assignedTo: installed.selectedBot,
            piPlugins: installed.piPlugins,
            onBrowse: nav.browsePlugins,
          }
        : {
            matchesCatalog: matchesPackage,
            onBrowse: !category ? () => selectCategory("plugin") : undefined,
          })}
    />
  );
}

function DirectoryViews({ nav, spaceStore }: Directory) {
  const { browse, scope, category, selectCategory, open } = nav;
  return (
    (browse.filter === "all" || browse.filter === "view") && (
      <WorkspaceViewDirectory
        store={spaceStore}
        installed={scope === "installed"}
        compact={scope === "discover" && !category && !browse.query}
        matches={(terms) => matches(browse.query, terms)}
        {...(!category && { onBrowse: () => selectCategory("view") })}
        onOpen={(id, name) => open({ type: "view", id, name }, "view:" + id)}
      />
    )
  );
}

function SourceList({
  sources,
  open,
}: {
  sources: readonly Kind[];
  open: Directory["nav"]["open"];
}) {
  const t = useMessages();
  return (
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
}

function Discover(directory: Directory) {
  const { browse, shown, showPackages, open, category, selectCategory } = directory.nav;
  const gt = useGT();
  const t = useMessages();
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
      shown(kind) &&
      matches(browse.query, [
        t(SOURCES[kind].category),
        t(SOURCES[kind].title),
        t(SOURCES[kind].summary),
        t(SOURCES[kind].source),
        kind === "skill" ? "SKILL.md Markdown" : kind,
      ]),
  );
  return (
    <section role="tabpanel" aria-label={gt("Discover")} data-extension-discover="">
      <DirectoryViews {...directory} />
      <div data-extension-results="">
        {showPackages && <DirectoryPackages {...directory} />}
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
        open={(source) => open({ type: "guide", source, name: source.name }, "guide:" + source.id)}
      />
      {sources.length > 0 && <SourceList sources={sources} open={open} />}
    </section>
  );
}

function Management({ host, nav }: Directory) {
  const { liveEnvironment, canRead, config, domain, providers, canManageMcp, skillWriter } = host;
  const { detail } = nav;
  const manager = nav.manager ?? (detail?.type === "source" ? detail.kind : null);
  const gt = useGT();
  const t = useMessages();
  if (manager === "plugin")
    return (
      <section data-extension-management="">
        <h2 tabIndex={-1} data-extension-detail-heading="">
          {t(SOURCES.plugin.title)}
        </h2>
        {liveEnvironment ? (
          <DocumentExtensions key={liveEnvironment} environmentId={liveEnvironment} importOnly />
        ) : (
          <T>Host disconnected</T>
        )}
      </section>
    );
  if (
    detail?.type === "source" &&
    !nav.manager &&
    (manager === "mcp"
      ? !liveEnvironment || !canManageMcp
      : !skillWriter || !config?.managedSkillsSupported)
  ) {
    const source = SOURCES[detail.kind];
    return (
      <article data-extension-detail="" data-kind={detail.kind}>
        <KindMark kind={detail.kind} />
        <div>
          <h2 tabIndex={-1} data-extension-detail-heading="">
            {t(source.title)}
          </h2>
          <p>{t(source.details)}</p>
          <p>
            {!liveEnvironment
              ? gt("Connect a host to manage its skills and MCP services.")
              : manager === "mcp"
                ? gt("Managing MCP services requires host settings access.")
                : !canRead
                  ? gt("Reading skills requires workspace read access.")
                  : config?.managedSkillsSupported === false
                    ? gt("This host cannot load local Markdown skills.")
                    : !config?.managedSkillsSupported
                      ? gt("Waiting for host capability information…")
                      : gt("You can view these skills but cannot change them.")}
          </p>
          {manager === "skill" && liveEnvironment && canRead && config?.managedSkillsSupported && (
            <Button size="sm" onClick={() => nav.setManager("skill")}>
              {gt("Open Skills manager")}
            </Button>
          )}
        </div>
      </article>
    );
  }
  return manager === "mcp" ? (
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
  ) : (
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
  );
}

function DirectoryContent(directory: Directory) {
  const { nav, host, spaceStore, onMonitoring } = directory;
  const { detail, manager, scope, shown, setManager } = nav;
  const { liveEnvironment, canManageMcp, domain, skills, bots, config, skillWriter } = host;
  if (manager || detail?.type === "source") return <Management {...directory} />;
  if (detail?.type === "skill") return <SkillDetail {...directory} id={detail.id} />;
  return detail?.type === "guide" ? (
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
    <WorkspaceViewDirectory store={spaceStore} selected={detail.id} onMonitoring={onMonitoring} />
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
      <SourceList sources={DISCOVERY_ORDER} open={nav.open} />
      <aside data-extension-side="">
        {liveEnvironment && skillWriter && (
          <RequestPackage
            key={liveEnvironment}
            environmentId={liveEnvironment}
            bots={domain.status === "ready" ? bots : null}
          />
        )}
      </aside>
    </div>
  ) : scope === "installed" ? (
    liveEnvironment !== null && canManageMcp && shown("mcp") ? (
      <ExternalMcpHost
        key={liveEnvironment}
        environmentId={liveEnvironment}
        renderInventory={(mcp) => <InstalledPane directory={directory} mcp={mcp} />}
      />
    ) : (
      <InstalledPane directory={directory} />
    )
  ) : (
    <Discover {...directory} />
  );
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
  const host = useDirectoryHost(environmentId);
  const nav = useDirectoryNavigation(initialFilter);
  const { detail, category, art, page, back } = nav;
  const filterNames: Record<Filter, string> = {
    all: gt("All extensions"),
    view: gt("Views"),
    plugin: t(SOURCES.plugin.category),
    skill: t(SOURCES.skill.category),
    mcp: t(SOURCES.mcp.category),
    automation: gt("Automations"),
  };
  const detailLabel =
    detail?.type === "add"
      ? gt("Add")
      : detail?.type === "source"
        ? t(SOURCES[detail.kind].title)
        : (detail?.name ?? null);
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
          scope={nav.scope}
          setScope={nav.setScope}
          search={nav.search}
          browse={nav.browse}
          updateBrowse={nav.updateBrowse}
          selectCategory={nav.selectCategory}
          filterNames={filterNames}
          detailLabel={detailLabel}
          fromAdd={nav.fromAdd}
          manager={!!nav.manager}
          back={back}
          goTo={(target) => {
            nav.setManager(null);
            nav.setFromAdd(false);
            if (target === "add") {
              nav.open({ type: "add" }, "add");
              return;
            }
            nav.setDetail(null);
            if (target === "root") nav.selectCategory("all");
          }}
          hostLabel={host.config?.environment.label}
          connected={host.liveEnvironment !== null}
          onClose={onClose}
        />
        <DirectoryContent
          host={host}
          nav={nav}
          spaceStore={spaceStore}
          onMonitoring={onMonitoring}
        />
      </div>
    </div>
  );
}
