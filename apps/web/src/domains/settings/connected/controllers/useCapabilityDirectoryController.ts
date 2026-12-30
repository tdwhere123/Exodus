import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type { ManagedSkillPackage } from "@exodus/contracts/bot";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import { useEnvironmentScope } from "~/environments/access";
import { useEnvironmentPresentation, useEnvironmentProviders } from "~/environments/environments";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";
import type { ConnectorPreset } from "../../extensions/connectorCatalog";
import type { Browse, Filter, Kind, Scope } from "../../extensions/ExtensionDirectoryHeader";
import type { SkillSource } from "../../extensions/SkillSources";

function nextArtwork(current: number | null) {
  const draw = Math.floor(Math.random() * (current === null ? 4 : 3));
  return current !== null && draw >= current ? draw + 1 : draw;
}

export type CapabilityDirectoryDetail =
  | { type: "guide"; source: SkillSource; name: string }
  | { readonly type: "connector"; readonly preset: ConnectorPreset; readonly name: string }
  | { readonly type: "view" | "package"; readonly id: string; readonly name: string }
  | { readonly type: "add" }
  | { readonly type: "source"; readonly kind: Kind }
  | { readonly type: "skill" | "mcp"; readonly id: string; readonly name: string };

const EMPTY_BROWSE: Browse = { filter: "all", query: "" };

const CAPABILITY_DIRECTORY_DOMAIN_FIELDS = ["bots", "managedSkills", "skillConfigs"] as const;

export function useDirectoryHost(environmentId: EnvironmentId | null) {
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
  const domain = useExodusDomainProjection(
    canRead ? liveEnvironment : null,
    CAPABILITY_DIRECTORY_DOMAIN_FIELDS,
  );
  const piPackagesSupported = config?.managedPiPackagesSupported === true;
  const skills =
    liveEnvironment !== null && canRead && domain.status === "ready"
      ? Object.values(domain.state.managedSkills).map((skill) => {
          const supported =
            skill.source === "pi_package" ? piPackagesSupported : config?.managedSkillsSupported;
          return supported ? skill : { ...skill, supported: false };
        })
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
    piPackagesSupported,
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

export function useDirectoryNavigation(initialFilter: Filter) {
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
  const [detail, setDetail] = useState<CapabilityDirectoryDetail | null>(null);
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
  const open = (next: CapabilityDirectoryDetail, id: string) => {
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
