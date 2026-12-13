import { useGalleryTheme } from "./useGalleryTheme";
import "../space/space.css";
import "../shell/shell.css";
import "./gallery.css";

import { GTProvider, T, useGT, useMessages } from "gt-react";
import { MotionConfig } from "motion/react";
import { useState } from "react";

import { ExodusFontPreloads } from "~/ui/ExodusFontPreloads";
import { ExodusIconProvider } from "~/ui/icons";
import {
  DEFAULT_EXODUS_THEME_ID,
  EXODUS_THEME_IDS,
  type ExodusThemeId,
  resolveExodusThemeAttributes,
} from "~/ui/theme";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "~/ui/layout/tabs";
import { DOMAIN_CRATES_ID, FOUNDATION_EXHIBITS } from "./FoundationExhibits";
import { GALLERY_ROUTE_PATH } from "./galleryGate";
import zh from "./gallery.zh.json";
import {
  type ExhibitState,
  GALLERY_STATES,
  type GalleryExhibit,
  type GalleryLocale,
  type GalleryRegistry,
  type GalleryViewport,
  defaultGalleryRegistry,
} from "./galleryRegistry";

export interface GalleryPageProps {
  readonly registry?: GalleryRegistry;
  readonly initialTheme?: ExodusThemeId;
  readonly initialState?: ExhibitState;
  readonly initialLocale?: GalleryLocale;
  readonly initialViewport?: GalleryViewport;
}

const GALLERY_TRANSLATIONS = {
  en: {},
  zh,
};

function GalleryToolbar({
  theme,
  onThemeChange,
  locale,
  onLocaleChange,
  viewport,
  onViewportChange,
  state,
  onStateChange,
}: {
  readonly theme: ExodusThemeId;
  readonly onThemeChange: (next: ExodusThemeId) => void;
  readonly locale: GalleryLocale;
  readonly onLocaleChange: (next: GalleryLocale) => void;
  readonly viewport: GalleryViewport;
  readonly onViewportChange: (next: GalleryViewport) => void;
  readonly state: ExhibitState;
  readonly onStateChange: (next: ExhibitState) => void;
}) {
  const gt = useGT();

  const themeLabels: Record<ExodusThemeId, string> = {
    ember: gt("Ember"),
    grove: gt("Grove"),
    ocean: gt("Ocean"),
    dark: gt("Dark"),
  };

  const viewportLabels: Record<GalleryViewport, string> = {
    wide: gt("Wide 1440px"),
    narrow: gt("Narrow 760px"),
    full: gt("Full"),
  };

  const stateLabels: Record<ExhibitState, string> = {
    normal: gt("Normal"),
    loading: gt("Loading"),
    empty: gt("Empty"),
    error: gt("Error"),
    interactive: gt("Interactive"),
  };

  return (
    <header data-ex-gallery-toolbar="">
      <div data-ex-gallery-title-group="">
        <h1 data-ex-gallery-title="">
          <T>Exodus Component Gallery</T>
        </h1>
        <a data-ex-gallery-pill="" data-ex-gallery-link="" href={`${GALLERY_ROUTE_PATH}/specimen`}>
          <T>Visual north star specimen</T>
        </a>
        <a data-ex-gallery-pill="" data-ex-gallery-link="" href={`${GALLERY_ROUTE_PATH}/lab`}>
          <T>Design lab</T>
        </a>
      </div>

      <div data-ex-gallery-controls="">
        <div data-ex-gallery-group="" role="group" aria-label={gt("Theme")}>
          {EXODUS_THEME_IDS.map((themeId) => (
            <button
              key={themeId}
              type="button"
              data-ex-gallery-pill=""
              data-active={theme === themeId ? "true" : "false"}
              data-testid={`gallery-theme-${themeId}`}
              onClick={() => onThemeChange(themeId)}
            >
              {themeLabels[themeId]}
            </button>
          ))}
        </div>

        <div data-ex-gallery-group="" role="group" aria-label={gt("Locale")}>
          {(["zh", "en"] as const).map((localeOption) => (
            <button
              key={localeOption}
              type="button"
              data-ex-gallery-pill=""
              data-active={locale === localeOption ? "true" : "false"}
              data-testid={`gallery-locale-${localeOption}`}
              onClick={() => onLocaleChange(localeOption)}
            >
              {localeOption.toUpperCase()}
            </button>
          ))}
        </div>

        <div data-ex-gallery-group="" role="group" aria-label={gt("Viewport")}>
          {(["wide", "narrow", "full"] as const).map((viewportOption) => (
            <button
              key={viewportOption}
              type="button"
              data-ex-gallery-pill=""
              data-active={viewport === viewportOption ? "true" : "false"}
              data-testid={`gallery-viewport-${viewportOption}`}
              onClick={() => onViewportChange(viewportOption)}
            >
              {viewportLabels[viewportOption]}
            </button>
          ))}
        </div>

        <div data-ex-gallery-group="" role="group" aria-label={gt("State")}>
          {GALLERY_STATES.map((stateOption) => (
            <button
              key={stateOption}
              type="button"
              data-ex-gallery-pill=""
              data-active={state === stateOption ? "true" : "false"}
              data-testid={`gallery-state-${stateOption}`}
              onClick={() => onStateChange(stateOption)}
            >
              {stateLabels[stateOption]}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

function ExhibitCard({
  exhibit,
  context,
}: {
  readonly exhibit: GalleryExhibit;
  readonly context: {
    readonly state: ExhibitState;
    readonly theme: ExodusThemeId;
    readonly locale: GalleryLocale;
    readonly viewport: GalleryViewport;
  };
}) {
  const translate = useMessages();
  return (
    <article data-ex-gallery-card="" data-testid={`gallery-exhibit-${exhibit.id}`}>
      <div data-ex-gallery-card-head="">
        <div>
          <h2 data-ex-gallery-card-title="">{translate(exhibit.title)}</h2>
          <p data-ex-gallery-card-desc="">{translate(exhibit.description)}</p>
        </div>
        <span data-ex-space-badge="">{translate(exhibit.domain)}</span>
      </div>
      <div data-ex-gallery-card-body="">{exhibit.render(context)}</div>
    </article>
  );
}

function ExhibitSwitcher({
  exhibits,
  context,
}: {
  readonly exhibits: readonly GalleryExhibit[];
  readonly context: Parameters<GalleryExhibit["render"]>[0];
}) {
  const gt = useGT();
  const translate = useMessages();
  const domainCrates = exhibits.find(({ id }) => id === DOMAIN_CRATES_ID);
  const foundationCards = exhibits
    .filter(({ id }) => id !== DOMAIN_CRATES_ID)
    .map((exhibit) => <ExhibitCard key={exhibit.id} exhibit={exhibit} context={context} />);
  if (!domainCrates) return foundationCards;
  return (
    <Tabs defaultValue="foundations">
      <TabsList variant="pill" aria-label={gt("Gallery exhibits")}>
        <TabsTab value="foundations">
          <T>Foundations</T>
        </TabsTab>
        <TabsTab value={DOMAIN_CRATES_ID}>{translate(domainCrates.title)}</TabsTab>
        <TabsIndicator data-ex-gallery-tab-indicator="" />
      </TabsList>
      <TabsPanel value="foundations">
        <div data-ex-gallery-cards="">{foundationCards}</div>
      </TabsPanel>
      <TabsPanel value={DOMAIN_CRATES_ID}>
        <ExhibitCard exhibit={domainCrates} context={context} />
      </TabsPanel>
    </Tabs>
  );
}

export function GalleryPage({
  registry,
  initialTheme = DEFAULT_EXODUS_THEME_ID,
  initialState = "normal",
  initialLocale = "en",
  initialViewport = "wide",
}: GalleryPageProps) {
  const [builtinRegistry] = useState(() => {
    for (const exhibit of FOUNDATION_EXHIBITS) {
      if (!defaultGalleryRegistry.get(exhibit.id)) {
        defaultGalleryRegistry.register(exhibit);
      }
    }
    return defaultGalleryRegistry;
  });
  const activeRegistry = registry ?? builtinRegistry;
  const [theme, setTheme] = useState<ExodusThemeId>(initialTheme);
  const [state, setState] = useState<ExhibitState>(initialState);
  const [locale, setLocale] = useState<GalleryLocale>(initialLocale);
  const [viewport, setViewport] = useState<GalleryViewport>(initialViewport);

  const exhibits = activeRegistry.list();
  const themeAttributes = resolveExodusThemeAttributes(theme);
  useGalleryTheme(theme);

  return (
    <GTProvider locale={locale} translations={GALLERY_TRANSLATIONS}>
      <ExodusFontPreloads />
      <MotionConfig reducedMotion="user">
        <ExodusIconProvider>
          <div {...themeAttributes} data-ex-gallery-root="" lang={locale}>
            <GalleryToolbar
              theme={theme}
              onThemeChange={setTheme}
              locale={locale}
              onLocaleChange={setLocale}
              viewport={viewport}
              onViewportChange={setViewport}
              state={state}
              onStateChange={setState}
            />
            <div data-ex-gallery-scroll="">
              <div data-ex-gallery-frame="" data-viewport={viewport}>
                <ExhibitSwitcher exhibits={exhibits} context={{ state, theme, locale, viewport }} />
              </div>
            </div>
          </div>
        </ExodusIconProvider>
      </MotionConfig>
    </GTProvider>
  );
}
