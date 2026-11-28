import "../gallery.css";
import "./specimen.css";
import "./composer/composer.css";
import "./workbench/workbench.css";
import "./composer/modelPicker.css";

import { GTProvider } from "gt-react";
import { MotionConfig, motion } from "motion/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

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
  type EffortLevelId,
  INITIAL_FAVORITE_SLUGS,
  INITIAL_HIDDEN_SLUGS,
  INITIAL_SPECIMEN_MODELS,
  type SpecimenModelStore,
} from "./composer/modelCatalog";
import { GALLERY_ROUTE_PATH } from "../galleryGate";
import { SceneEmptyOptionC } from "./SceneEmptyOptionC";
import { SceneNeighborBench } from "./SceneNeighborBench";
import { ScenePrecisionWorkbench } from "./ScenePrecisionWorkbench";
import { SceneSettings } from "./SceneSettings";
import { SceneStudyChat } from "./SceneStudyChat";
import zh from "./specimen.zh.json";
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

import { EXODUS_WORDMARK_VARIANTS, type ExodusWordmarkVariant } from "~/ui/brand/ExodusWordmark";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import type { SettingsSectionId } from "~/domains/settings/settingsTypes";
import { createSpaceStore } from "~/space/spaceStore";
import { WORKBENCH_RESOURCES } from "./workbench/workbenchData";
import { useSpecimenSettings } from "./settings/useSpecimenSettings";

const TRANSLATIONS = { en: {}, zh };

interface SpecimenState {
  readonly scene: SpecimenSceneId;
  readonly theme: ExodusThemeId;
  readonly locale: SpecimenLocale;
  readonly frame: SpecimenFrame;
  readonly pending: boolean;
  readonly queuePaused: boolean;
  readonly wordmark: ExodusWordmarkVariant;
  readonly studioOpen: boolean;
}

function readInitialState(): SpecimenState {
  const query = new URLSearchParams(window.location.search);
  const scene = SPECIMEN_SCENES.find(({ id }) => id === query.get("scene"))?.id;
  const theme = query.get("theme") ?? "";
  const frame = SPECIMEN_FRAMES.find(({ id }) => id === query.get("frame"))?.id;
  return {
    wordmark: EXODUS_WORDMARK_VARIANTS.find((id) => id === query.get("wordmark")) ?? "a1",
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
  const query = new URLSearchParams({
    scene: state.scene,
    theme: state.theme,
    locale: state.locale,
    frame: state.frame,
    wordmark: state.wordmark,
  });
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
        label={pick({ zh: "字标", en: "Wordmark" }, locale)}
        value={state.wordmark}
        options={EXODUS_WORDMARK_VARIANTS.map((id) => ({ id, name: id.toUpperCase() }))}
        onChange={(wordmark) => update({ wordmark })}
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
      return <SceneStudyChat context={context} />;
  }
}

export function SpecimenPage() {
  const [state, setState] = useState(readInitialState);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>("profile");
  const [favoriteSlugs, setFavoriteSlugs] = useState<readonly string[]>(INITIAL_FAVORITE_SLUGS);
  const [activeSlug, setActiveSlug] = useState<string>(INITIAL_SPECIMEN_MODELS[0]!.slug);
  const [effortId, setEffortId] = useState<EffortLevelId>("medium");
  const [fastMode, setFastMode] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | null>("reader");

  const [spaceStore] = useState(() => {
    const store = createSpaceStore({ storage: null });
    for (const resource of WORKBENCH_RESOURCES) store.addViewToResources(resource);
    const pane = store.getSnapshot().effectiveLayout.resources.panes[0];
    store.activateView("resources", pane.views[0]!.identityKey);
    return store;
  });
  const spaceSnapshot = useSyncExternalStore(spaceStore.subscribe, spaceStore.getSnapshot);
  const [slot, setSlot] = useState<RightDockSlot>(
    state.scene === "companion-card" ? "companion" : null,
  );
  const returnSlot = useRef<RightDockSlot>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const fixtures = useSpecimenSettings(state.locale, state.pending);
  const update = (patch: Partial<SpecimenState>) => {
    if (patch.scene && patch.scene !== state.scene) {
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
    catalog: INITIAL_SPECIMEN_MODELS,
    favoriteSlugs,
    hiddenSlugs: INITIAL_HIDDEN_SLUGS,
    activeSlug,
    effortId,
    fastMode,
    effortDisplay: state.frame === "narrow" ? "dots" : "label",
    activeProjectId,
    onSelectModel: (slug) => {
      setActiveSlug(slug);
      const chosen = INITIAL_SPECIMEN_MODELS.find((entry) => entry.slug === slug);
      if (chosen && !chosen.supportsFastMode) setFastMode(false);
    },
    onSelectEffort: (next) => setEffortId(next),
    onFastModeChange: (next) => setFastMode(next),
    onToggleFavorite: (slug) =>
      setFavoriteSlugs((prev) =>
        prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug],
      ),
    onActiveProjectChange: (next) => setActiveProjectId(next),
  };

  const context: SpecimenContext = {
    scene: state.scene,
    locale: state.locale,
    onLocaleChange: (locale) => update({ locale }),
    onSceneChange: (scene) => update({ scene }),
    appearance: state.theme === "dark" ? "dark" : "light",
    theme: state.theme,
    onThemeChange: (theme) => update({ theme }),
    pendingCount: fixtures.pendingItems.length,
    wordmarkVariant: state.wordmark,
    onWordmarkChange: (wordmark) => update({ wordmark }),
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
                  <SceneOutlet context={context} />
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
