import "../gallery.css";
import "./specimen.css";
import "./composer/composer.css";
import "./workbench/workbench.css";
import "./settings/settings.css";

import { GTProvider } from "gt-react";
import { MotionConfig, motion } from "motion/react";
import { useEffect, useState } from "react";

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
  type EffortDisplayMode,
  type EffortLevelId,
  inferSubProviderFromSlug,
  INITIAL_FAVORITE_SLUGS,
  INITIAL_HIDDEN_SLUGS,
  INITIAL_SPECIMEN_MODELS,
  type SpecimenModelEntry,
  type SpecimenModelStore,
} from "./composer/modelCatalog";
import { GALLERY_ROUTE_PATH } from "../galleryGate";
import { SceneCompanionCard } from "./SceneCompanionCard";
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
  type SpecimenLocale,
  type SpecimenSceneId,
  pick,
  THEME_NAMES,
} from "./specimenData";

const TRANSLATIONS = { en: {}, zh };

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
  const query = new URLSearchParams({
    scene: state.scene,
    theme: state.theme,
    locale: state.locale,
    frame: state.frame,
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
    case "companion-card":
      return <SceneCompanionCard context={context} />;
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
  const [settingsSection, setSettingsSection] = useState<string>("general");
  const [catalog, setCatalog] = useState<readonly SpecimenModelEntry[]>(INITIAL_SPECIMEN_MODELS);
  const [favoriteSlugs, setFavoriteSlugs] = useState<readonly string[]>(INITIAL_FAVORITE_SLUGS);
  const [hiddenSlugs, setHiddenSlugs] = useState<readonly string[]>(INITIAL_HIDDEN_SLUGS);
  const [activeSlug, setActiveSlug] = useState<string>(INITIAL_SPECIMEN_MODELS[0]!.slug);
  const [effortId, setEffortId] = useState<EffortLevelId>("medium");
  const [fastMode, setFastMode] = useState(false);
  const [effortDisplay, setEffortDisplay] = useState<EffortDisplayMode>("label");
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);

  const update = (patch: Partial<SpecimenState>) => {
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
    activeSlug,
    effortId,
    fastMode,
    effortDisplay,
    activeProjectId,
    onSelectModel: (slug) => {
      setActiveSlug(slug);
      const chosen = catalog.find((entry) => entry.slug === slug);
      if (chosen && !chosen.supportsFastMode) setFastMode(false);
    },
    onSelectEffort: (next) => setEffortId(next),
    onFastModeChange: (next) => setFastMode(next),
    onToggleFavorite: (slug) =>
      setFavoriteSlugs((prev) =>
        prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug],
      ),
    onToggleHidden: (slug) =>
      setHiddenSlugs((prev) =>
        prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug],
      ),
    onBulkToggleHidden: () => {
      const builtIn = catalog.filter((entry) => !entry.isCustom).map((entry) => entry.slug);
      const allHidden = builtIn.every((slug) => hiddenSlugs.includes(slug));
      setHiddenSlugs(allHidden ? [] : builtIn);
    },
    onMoveModel: (slug, direction) =>
      setCatalog((prev) => {
        const index = prev.findIndex((entry) => entry.slug === slug);
        const target = index + direction;
        if (index < 0 || target < 0 || target >= prev.length) return prev;
        const copy = [...prev];
        [copy[index], copy[target]] = [copy[target]!, copy[index]!];
        return copy;
      }),
    onAddCustomModel: (rawSlug) => {
      const slug = rawSlug.trim();
      if (!slug || catalog.some((entry) => entry.slug === slug)) return;
      const tail = slug.includes("/") ? slug.slice(slug.indexOf("/") + 1) : slug;
      const entry: SpecimenModelEntry = {
        slug,
        name: tail,
        shortName: tail,
        subProvider: inferSubProviderFromSlug(slug),
        contextWindow: "Custom",
        effortLevels: [],
        supportsFastMode: false,
        isCustom: true,
      };
      setCatalog((prev) => [...prev, entry]);
      setFavoriteSlugs((prev) => (prev.includes(slug) ? prev : [...prev, slug]));
    },
    onRemoveCustomModel: (slug) => {
      setCatalog((prev) => prev.filter((entry) => entry.slug !== slug));
      setFavoriteSlugs((prev) => prev.filter((item) => item !== slug));
      setHiddenSlugs((prev) => prev.filter((item) => item !== slug));
      if (activeSlug === slug) setActiveSlug(INITIAL_SPECIMEN_MODELS[0]!.slug);
    },
    onEffortDisplayChange: (next) => setEffortDisplay(next),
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
    pendingCount: state.pending ? 2 : 0,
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
      <MotionConfig reducedMotion="user">
        <ExodusIconProvider>
          <TooltipProvider>
            <div
              {...resolveExodusThemeAttributes(state.theme)}
              data-ex-specimen-root=""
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
