import "../gallery.css";
import "./specimen.css";

import { GTProvider } from "gt-react";
import { MotionConfig, motion } from "motion/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { resourcePanes } from "~/space/spaceLayout";
import { ExodusFontPreloads } from "~/ui/ExodusFontPreloads";
import { CaretLeft, ExodusIconProvider, Minus, SlidersHorizontal } from "~/ui/icons";
import {
  DEFAULT_EXODUS_THEME_ID,
  EXODUS_THEME_IDS,
  type ExodusThemeId,
  isExodusThemeId,
  resolveExodusThemeAttributes,
} from "~/ui/theme";
import { TooltipProvider } from "~/ui/overlays/tooltip";

import {
  createCustomModelEntry,
  type EffortLevelId,
  INITIAL_FAVORITE_SLUGS,
  INITIAL_HIDDEN_SLUGS,
  INITIAL_PROVIDER_CONNECTED,
  INITIAL_SPECIMEN_MODELS,
  resolveEffectiveEffort,
  type SpecimenModelEntry,
  type SpecimenModelStore,
  type SubProviderId,
} from "./composer/modelCatalog";
import { GALLERY_ROUTE_PATH } from "../galleryGate";
import { SceneOnboarding } from "./onboarding/SceneOnboarding";
import { SceneEmptyOptionC } from "./SceneEmptyOptionC";
import { SceneNeighborBench } from "./SceneNeighborBench";
import { ScenePrecisionWorkbench } from "./ScenePrecisionWorkbench";
import { SceneSettings } from "./settings/SceneSettings";
import { SpecimenShell } from "./SpecimenShell";
import { useSpecimenDirectory } from "./conversation/useSpecimenDirectory";
import { useConversationActivity } from "./conversation/useConversationActivity";
import { useWorkbenchGit } from "./workbench/useWorkbenchGit";
import appZh from "~/i18n/translations/zh.json";
import zh from "./specimen.zh.json";
import studioZh from "./i18n/studio.zh.json";
import {
  COPY,
  SPECIMEN_FRAMES,
  SPECIMEN_SCENES,
  type SpecimenContext,
  type SpecimenFrame,
  type SpecimenSceneId,
  THEME_NAMES,
} from "./specimenData";
import { type SpecimenLocale, pick } from "./i18n/localizedCopy";

import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { SETTINGS_SECTION_IDS, type SettingsSectionId } from "~/domains/settings/settingsTypes";
import { createSpaceStore } from "~/space/spaceStore";
import { WORKBENCH_RESOURCES } from "./workbench/workbenchData";
import { useSpecimenSettings } from "./settings/useSpecimenSettings";

const TRANSLATIONS = { en: {}, zh: { ...appZh, ...studioZh, ...zh } };

interface SpecimenState {
  readonly scene: SpecimenSceneId;
  readonly theme: ExodusThemeId;
  readonly locale: SpecimenLocale;
  readonly frame: SpecimenFrame;
  readonly pending: boolean;
  readonly queuePaused: boolean;
  readonly studioOpen: boolean;
}

function readInitialState(): SpecimenState {
  const query = new URLSearchParams(window.location.search);
  const scene = SPECIMEN_SCENES.find(({ id }) => id === query.get("scene"))?.id;
  const theme = query.get("theme") ?? "";
  const frame = SPECIMEN_FRAMES.find(({ id }) => id === query.get("frame"))?.id;
  return {
    scene: scene ?? "study-chat",
    theme: isExodusThemeId(theme) ? theme : DEFAULT_EXODUS_THEME_ID,
    locale: query.get("locale") === "en" ? "en" : "zh",
    frame: frame ?? "full",
    pending: query.get("pending") === "1",
    queuePaused: query.get("queue") !== "0",
    studioOpen: query.get("studio") !== "0",
  };
}

function writeQuery(state: SpecimenState) {
  // The page owns the query string only while it is mounted at its own route.
  if (!window.location.pathname.endsWith("/specimen")) return;
  const previous = new URLSearchParams(window.location.search);
  const query = new URLSearchParams({
    scene: state.scene,
    theme: state.theme,
    locale: state.locale,
    frame: state.frame,
  });
  for (const extraKey of ["section", "setup", "more", "ready"] as const) {
    const existing = previous.get(extraKey);
    if (existing) query.set(extraKey, existing);
  }
  if (state.pending) query.set("pending", "1");
  if (!state.queuePaused) query.set("queue", "0");
  if (!state.studioOpen) query.set("studio", "0");
  window.history.replaceState(window.history.state, "", `?${query.toString()}`);
}

function StudioGroup<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  readonly label: string;
  readonly options: readonly { readonly id: T; readonly name: string }[];
  readonly value: T;
  readonly onChange: (next: T) => void;
}) {
  return (
    <div role="group" aria-label={label} data-sp="studio-group">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          data-testid={`specimen-option-${option.id}`}
          data-sp="studio-pill"
          onClick={() => onChange(option.id)}
        >
          {option.name}
        </button>
      ))}
    </div>
  );
}

function StudioBar({
  state,
  update,
}: {
  readonly state: SpecimenState;
  readonly update: (patch: Partial<SpecimenState>) => void;
}) {
  const { locale } = state;
  if (!state.studioOpen) {
    return (
      <button
        type="button"
        data-sp="studio-pill-collapsed"
        data-ex-glass="dropdown"
        aria-label={pick(COPY.studioOpen, locale)}
        onClick={() => update({ studioOpen: true })}
      >
        <SlidersHorizontal aria-hidden size={14} />
        <span>{pick(COPY.studio, locale)}</span>
      </button>
    );
  }
  return (
    <div data-sp="studio" role="toolbar" aria-label={pick(COPY.studio, locale)}>
      <a
        data-sp="studio-icon"
        href={GALLERY_ROUTE_PATH}
        aria-label={pick(COPY.backToGallery, locale)}
      >
        <CaretLeft aria-hidden size={14} />
      </a>
      <StudioGroup
        label={pick(COPY.scene, locale)}
        options={SPECIMEN_SCENES.map(({ id, name }) => ({ id, name: pick(name, locale) }))}
        value={state.scene}
        onChange={(scene) => update({ scene })}
      />
      <StudioGroup
        label={pick(COPY.theme, locale)}
        options={EXODUS_THEME_IDS.map((id) => ({ id, name: pick(THEME_NAMES[id], locale) }))}
        value={state.theme}
        onChange={(theme) => update({ theme })}
      />
      <StudioGroup
        label={pick(COPY.locale, locale)}
        options={[
          { id: "zh", name: "中文" },
          { id: "en", name: "EN" },
        ]}
        value={state.locale}
        onChange={(next) => update({ locale: next })}
      />
      <StudioGroup
        label={pick(COPY.frame, locale)}
        options={SPECIMEN_FRAMES.map(({ id, name }) => ({ id, name: pick(name, locale) }))}
        value={state.frame}
        onChange={(frame) => update({ frame })}
      />
      <div data-sp="studio-group">
        <button
          type="button"
          data-sp="studio-pill"
          aria-pressed={state.pending}
          onClick={() => update({ pending: !state.pending })}
        >
          {pick(COPY.pendingDemo, locale)}
        </button>
        <button
          type="button"
          data-sp="studio-pill"
          aria-pressed={state.queuePaused}
          onClick={() => update({ queuePaused: !state.queuePaused })}
        >
          {pick(COPY.queueDemo, locale)}
        </button>
      </div>
      <button
        type="button"
        data-sp="studio-icon"
        aria-label={pick(COPY.studioCollapse, locale)}
        onClick={() => update({ studioOpen: false })}
      >
        <Minus aria-hidden size={14} />
      </button>
    </div>
  );
}

function SceneOutlet({ context }: { readonly context: SpecimenContext }) {
  switch (context.scene) {
    case "empty-option-c":
      return <SceneEmptyOptionC context={context} />;
    case "precision-workbench":
      return <ScenePrecisionWorkbench context={context} />;
    case "settings":
      return <SceneSettings context={context} />;
    case "neighbor-bench":
      return <SceneNeighborBench context={context} />;
    default:
      return <ScenePrecisionWorkbench context={context} />;
  }
}

function readInitialSettingsSection(): SettingsSectionId {
  const raw = new URLSearchParams(window.location.search).get("section");
  return SETTINGS_SECTION_IDS.find((id) => id === raw) ?? "profile";
}

export function SpecimenPage() {
  const companionAnchorRef = useRef<HTMLButtonElement>(null);
  const [effortDisplay, setEffortDisplay] = useState<SpecimenModelStore["effortDisplay"]>();
  const [state, setState] = useState(readInitialState);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>(
    readInitialSettingsSection,
  );
  const [catalog, setCatalog] = useState<readonly SpecimenModelEntry[]>(INITIAL_SPECIMEN_MODELS);
  const [favoriteSlugs, setFavoriteSlugs] = useState<readonly string[]>(INITIAL_FAVORITE_SLUGS);
  const [hiddenSlugs, setHiddenSlugs] = useState<readonly string[]>(INITIAL_HIDDEN_SLUGS);
  const [providerConnected, setProviderConnected] = useState<
    Readonly<Record<SubProviderId, boolean>>
  >(INITIAL_PROVIDER_CONNECTED);
  const directory = useSpecimenDirectory(state.locale);
  const activity = useConversationActivity();
  const appearance = state.theme === "dark" ? "dark" : "light";
  const git = useWorkbenchGit(state.locale, appearance);
  const profile = directory.profiles[directory.activeId];
  const activeSlug = profile?.modelId ?? catalog[0]!.slug;
  const [roomModels, setRoomModels] = useState<Record<string, string>>({});
  const branch = activity.branches[directory.activeId] ?? "main";
  const draftKey = directory.activeId + "/" + branch;
  const [effortId, setEffortId] = useState<EffortLevelId>("medium");
  const [fastMode, setFastMode] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | null>("exodus");

  const [spaceStore] = useState(() => {
    const store = createSpaceStore({ storage: null });
    for (const resource of WORKBENCH_RESOURCES) store.addViewToResources(resource);
    const pane = resourcePanes(store.getSnapshot().effectiveLayout.resources)[0];
    const firstView = pane?.views[0];
    if (firstView) store.activateView("resources", firstView.identityKey);
    store.setResourcesCollapsed(state.scene !== "precision-workbench");
    return store;
  });
  const spaceSnapshot = useSyncExternalStore(spaceStore.subscribe, spaceStore.getSnapshot);
  const [slot, setSlot] = useState<RightDockSlot>(
    state.scene === "companion-card" ? "companion" : null,
  );
  const returnSlot = useRef<RightDockSlot>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const fixtures = useSpecimenSettings(
    state.locale,
    state.pending,
    git.workspaceCopies.flatMap((copy) =>
      copy.workerId && !activity.approval[copy.workerId]
        ? [
            {
              id: copy.workerId,
              botId: "mira",
              title: copy.label!,
              sourceLabel: directory.profiles.mira?.name ?? copy.responsibleBotName!,
              elapsedLabel: copy.id === "sort" ? "2m" : "48s",
            },
          ]
        : [],
    ),
  );
  const update = (patch: Partial<SpecimenState>) => {
    if (patch.scene && patch.scene !== state.scene) {
      if (patch.scene === "precision-workbench" || patch.scene === "companion-card")
        directory.selectContact("mira");
      if (
        patch.scene === "precision-workbench" ||
        patch.scene === "study-chat" ||
        patch.scene === "companion-card"
      )
        spaceStore.setResourcesCollapsed(patch.scene !== "precision-workbench");
      activity.setWorker(null);
      setSlot(patch.scene === "companion-card" ? "companion" : null);
      returnSlot.current = null;
    }
    if (patch.pending) fixtures.resetPending();
    const next = { ...state, ...patch };
    setState(next);
    writeQuery(next);
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors the theme onto <html> so portaled menus, tooltips and popovers resolve the same tokens
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-exodus-shell", "");
    root.setAttribute("data-exodus-theme", state.theme);
    return () => {
      root.removeAttribute("data-exodus-shell");
      root.removeAttribute("data-exodus-theme");
    };
  }, [state.theme]);

  const models: SpecimenModelStore = {
    catalog,
    favoriteSlugs,
    hiddenSlugs,
    providerConnected,
    activeSlug:
      branch === "copies"
        ? activity.forkModel
        : profile
          ? activeSlug
          : (roomModels[directory.activeId] ?? activeSlug),
    effortId:
      branch === "main" && profile
        ? ((profile.effortId as EffortLevelId | null) ?? "medium")
        : effortId,
    fastMode,
    effortDisplay: effortDisplay ?? (state.frame === "narrow" ? "dots" : "label"),
    activeProjectId,
    onSelectModel: (slug) => {
      const chosen = catalog.find((entry) => entry.slug === slug);
      const currentEffortId =
        branch === "main" && profile
          ? ((profile.effortId as EffortLevelId | null) ?? "medium")
          : effortId;
      const resolvedEffort = chosen ? resolveEffectiveEffort(chosen, currentEffortId) : null;
      if (branch === "copies") {
        activity.setForkModel(slug);
        if (resolvedEffort) setEffortId(resolvedEffort.id);
      } else if (profile) {
        directory.patch(directory.activeId, {
          modelId: slug,
          ...(resolvedEffort ? { effortId: resolvedEffort.id } : {}),
        });
      } else {
        setRoomModels((prev) => ({ ...prev, [directory.activeId]: slug }));
        if (resolvedEffort) setEffortId(resolvedEffort.id);
      }
      if (chosen && !chosen.supportsFastMode) setFastMode(false);
    },
    onSelectEffort: (next) => {
      if (branch === "main" && profile) directory.patch(directory.activeId, { effortId: next });
      else setEffortId(next);
    },
    onFastModeChange: (next) => setFastMode(next),
    onToggleFavorite: (slug) =>
      setFavoriteSlugs((prev) =>
        prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug],
      ),
    onToggleHidden: (slug, visible) =>
      setHiddenSlugs((prev) =>
        visible
          ? prev.filter((item) => item !== slug)
          : prev.includes(slug)
            ? prev
            : [...prev, slug],
      ),
    onAddCustomModel: (providerId, rawSlug) => {
      const entry = createCustomModelEntry(providerId, rawSlug);
      if (!entry) return;
      setCatalog((prev) =>
        prev.some((item) => item.slug === entry.slug) ? prev : [...prev, entry],
      );
      setHiddenSlugs((prev) => prev.filter((item) => item !== entry.slug));
    },
    onToggleProviderConnection: (providerId) =>
      setProviderConnected((prev) => ({ ...prev, [providerId]: !prev[providerId] })),
    onActiveProjectChange: (next) => setActiveProjectId(next),
  };

  const projectId =
    directory.room?.projectId ??
    (directory.bot?.id === "mira" && profile?.grants.exodus ? "exodus" : null);
  const context: SpecimenContext = {
    companionAnchorRef,
    conversationProject: fixtures.projects.find((project) => project.id === projectId) ?? null,
    onEffortDisplayChange: setEffortDisplay,
    directory,
    activity,
    git: {
      ...git,
      workspaceCopies: git.workspaceCopies.map((copy) =>
        copy.workerId
          ? {
              ...copy,
              workerRunning: !activity.approval[copy.workerId],
              responsibleBotName: directory.profiles.mira?.name ?? "Mira",
              responsibleBotPortraitSrc: directory.profiles.mira?.portraitSrc ?? "",
            }
          : copy,
      ),
    },
    draftKey,
    selectConversation: (id) => {
      if (
        state.scene === "settings" ||
        state.scene === "empty-option-c" ||
        state.scene === "onboarding"
      )
        update({ scene: "study-chat" });
      activity.setWorker(null);
      directory.selectContact(id);
      setSlot(null);
    },
    openWorker: (id) => {
      activity.setWorker(id);
      setSlot(null);
    },
    openCopy: (id, tab) => {
      if (!git.workspaceCopies.some((copy) => copy.id === id)) return;
      git.onSelectWorkspaceCopy(id);
      activity.setWorker(null);
      setSlot(null);
      spaceStore.addViewToResources(WORKBENCH_RESOURCES[tab === "git" ? 1 : 0], 0);
      spaceStore.setResourcesCollapsed(false);
    },
    scene: state.scene,
    locale: state.locale,
    onLocaleChange: (locale) => update({ locale }),
    onSceneChange: (scene) => update({ scene }),
    appearance: state.theme === "dark" ? "dark" : "light",
    theme: state.theme,
    onThemeChange: (theme) => update({ theme }),
    pendingCount: fixtures.pendingItems.length,
    spaceStore,
    spaceSnapshot,
    slot,
    setSlot,
    drafts,
    setDraft: (recipient, text) => setDrafts((current) => ({ ...current, [recipient]: text })),
    fixtures,
    toggleInbox: () => {
      if (slot === "inbox") setSlot(returnSlot.current);
      else {
        returnSlot.current = slot;
        setSlot("inbox");
      }
    },
    queuePaused: state.queuePaused,
    onQueuePausedChange: (queuePaused) => update({ queuePaused }),
    models,
    initialSettingsSection: settingsSection,
    onOpenSettingsSection: (sectionId) => {
      setSettingsSection(sectionId);
      update({ scene: "settings" });
    },
  };

  return (
    <GTProvider locale={state.locale} translations={TRANSLATIONS}>
      <ExodusFontPreloads />
      <MotionConfig reducedMotion={fixtures.reduced ? "always" : "user"}>
        <ExodusIconProvider>
          <TooltipProvider>
            <div
              {...resolveExodusThemeAttributes(state.theme)}
              data-ex-specimen-root=""
              data-text-scale={fixtures.scale}
              data-testid="specimen-root"
              lang={state.locale === "zh" ? "zh-CN" : "en"}
            >
              {state.studioOpen ? <StudioBar state={state} update={update} /> : null}
              <div data-sp="stage" data-frame={state.frame}>
                <motion.div
                  key={state.scene}
                  data-sp="frame"
                  data-scene={state.scene}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.18, ease: [0.32, 0.72, 0, 1] }}
                >
                  {state.scene === "neighbor-bench" ? (
                    <SceneNeighborBench context={context} />
                  ) : state.scene === "onboarding" ? (
                    <SceneOnboarding context={context} />
                  ) : (
                    <SpecimenShell context={context}>
                      <SceneOutlet context={context} />
                    </SpecimenShell>
                  )}
                </motion.div>
              </div>
              {state.studioOpen ? null : <StudioBar state={state} update={update} />}
            </div>
          </TooltipProvider>
        </ExodusIconProvider>
      </MotionConfig>
    </GTProvider>
  );
}
