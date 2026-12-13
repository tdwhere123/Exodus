import "../gallery.css";
import "./lab.css";

import { GTProvider } from "gt-react";
import { MotionConfig } from "motion/react";
import {
  Activity,
  Fragment,
  Suspense,
  useEffect,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { DesktopWindowControls } from "~/shell/DesktopWindowControls";
import { NAV_COMPACT_WIDTH } from "~/shell/CompactNavigation";
import { useMediaQuery } from "~/ui/hooks/useMediaQuery";
import { ExodusFontPreloads } from "~/ui/ExodusFontPreloads";
import {
  ArrowCounterClockwise,
  CornersIn,
  CornersOut,
  ExodusIconProvider,
  Pause,
  Play,
} from "~/ui/icons";
import {
  DEFAULT_EXODUS_THEME_ID,
  EXODUS_THEME_IDS,
  type ExodusThemeId,
  isExodusThemeId,
  resolveExodusThemeAttributes,
} from "~/ui/theme";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import appZh from "~/i18n/translations/zh.json";

import { GALLERY_ROUTE_PATH } from "../galleryGate";
import { type Bilingual, type SpecimenLocale, pick } from "../specimen/i18n/localizedCopy";
import { useFrameReport } from "./frameReport";
import { LabClock, useLabClockValue } from "./labClock";
import type { LabExperiment, LabRenderContext } from "./labExperiment";
import { LAB_EXPERIMENTS } from "./experiments";
import { useGalleryTheme } from "../useGalleryTheme";
import { useDeskTypography } from "./desk/useDeskTypography";
import { paletteTheme, type Mode } from "~/appearance/deskPalette";
import { useDeskPalettes } from "./desk/useDeskPalettes";

const TRANSLATIONS = { en: {}, zh: appZh };

const SPEEDS = [0.5, 1, 2] as const;

type LabLayout = "single" | "split";

export interface LabUrlState {
  readonly experiment: string;
  readonly variant: string;
  readonly layout: LabLayout;
  readonly theme: ExodusThemeId;
  readonly focus: boolean;
  readonly locale: SpecimenLocale;
  /** Paused playback position; `null` starts playing from zero. */
  readonly timeMs: number | null;
}

const COPY = {
  lab: { zh: "设计实验室", en: "Design lab" },
  gallery: { zh: "组件画廊", en: "Gallery" },
  specimen: { zh: "整页样板", en: "Specimen" },
  experiment: { zh: "实验", en: "Experiment" },
  variant: { zh: "方案", en: "Variant" },
  layout: { zh: "布局", en: "Layout" },
  single: { zh: "单屏切换", en: "Single" },
  split: { zh: "并排", en: "Side by side" },
  theme: { zh: "主题", en: "Theme" },
  locale: { zh: "语言", en: "Locale" },
  question: { zh: "问题", en: "Question" },
  hypothesis: { zh: "假设", en: "Hypothesis" },
  observe: { zh: "观察什么", en: "What to observe" },
  play: { zh: "播放", en: "Play" },
  pause: { zh: "暂停", en: "Pause" },
  restart: { zh: "重新开始", en: "Restart" },
  focus: { zh: "只看画面（F）", en: "Hide lab controls (F)" },
  restore: { zh: "显示实验控制栏（F）", en: "Show lab controls (F)" },
  speed: { zh: "速度", en: "Speed" },
  position: { zh: "播放位置", en: "Playback position" },
  frames: { zh: "帧", en: "frames" },
  slow: { zh: "慢帧", en: "slow" },
  worst: { zh: "最长", en: "worst" },
  loaf: { zh: "长动画帧", en: "LoAF" },
  keys: {
    zh: "F 隐藏控制栏 · 数字键切换方案 · K 播放/暂停 · R 重来 · S 并排",
    en: "F hide controls · Digits switch variants · K play/pause · R restart · S side by side",
  },
} satisfies Record<string, Bilingual>;

const THEME_NAMES: Record<ExodusThemeId, Bilingual> = {
  ember: { zh: "暖纸", en: "Ember" },
  grove: { zh: "林间", en: "Grove" },
  ocean: { zh: "海雾", en: "Ocean" },
  dark: { zh: "暗黑", en: "Dark" },
};

function findExperiment(id: string): LabExperiment {
  return LAB_EXPERIMENTS.find((experiment) => experiment.id === id) ?? LAB_EXPERIMENTS[0]!;
}

function readLabUrlState(search: string): LabUrlState {
  const query = new URLSearchParams(search);
  const experiment = findExperiment(query.get("exp") ?? "");
  const variant =
    experiment.variants.find(({ id }) => id === query.get("variant"))?.id ??
    experiment.variants[0]!.id;
  const theme = query.get("theme") ?? "";
  const time = Number.parseInt(query.get("t") ?? "", 10);
  return {
    experiment: experiment.id,
    variant:
      query.get("variant") === "system" && experiment.variants.some((v) => v.baseTheme)
        ? "system"
        : variant,
    layout: query.get("layout") === "split" ? "split" : "single",
    theme: isExodusThemeId(theme) ? theme : DEFAULT_EXODUS_THEME_ID,
    focus: query.get("focus") !== "0",
    locale: query.get("locale") === "en" ? "en" : "zh",
    timeMs: Number.isFinite(time) && time >= 0 ? time : null,
  };
}

function writeLabUrlState(state: LabUrlState) {
  // The page owns the query string only while it is mounted at its own route.
  if (!window.location.pathname.endsWith("/lab")) return;
  const query = new URLSearchParams({
    exp: state.experiment,
    variant: state.variant,
    layout: state.layout,
    theme: state.theme,
    locale: state.locale,
  });
  if (state.timeMs !== null) query.set("t", String(state.timeMs));
  if (!state.focus) query.set("focus", "0");
  window.history.replaceState(window.history.state, "", `?${query.toString()}`);
}

function PillGroup<T extends string>({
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
    <div role="group" aria-label={label} data-lab-group="">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          data-testid={`lab-option-${option.id}`}
          data-lab-pill=""
          onClick={() => onChange(option.id)}
        >
          {option.name}
        </button>
      ))}
    </div>
  );
}

function FrameHud({ locale }: { readonly locale: SpecimenLocale }) {
  const report = useFrameReport();
  return (
    <output data-lab-hud="" data-testid="lab-frame-report" data-slow-frames={report.slowFrames}>
      <span data-ex-tabular="">
        {report.frames} {pick(COPY.frames, locale)}
      </span>
      <span data-ex-tabular="" data-alert={report.slowFrames > 0 ? "true" : undefined}>
        {report.slowFrames} {pick(COPY.slow, locale)}
      </span>
      <span data-ex-tabular="">
        {pick(COPY.worst, locale)} {report.worstFrameMs}ms
      </span>
      {report.longAnimationFrames !== null && (
        <span data-ex-tabular="">
          {report.longAnimationFrames} {pick(COPY.loaf, locale)} · {report.blockingMs}ms
        </span>
      )}
    </output>
  );
}

function Transport({
  clock,
  locale,
}: {
  readonly clock: LabClock;
  readonly locale: SpecimenLocale;
}) {
  const playing = useLabClockValue(clock, (s) => s.playing);
  const speed = useLabClockValue(clock, (s) => s.speed);
  const position = useLabClockValue(clock, (s) => Math.round(s.timeMs / 50) * 50);
  const runId = useLabClockValue(clock, (s) => s.runId);
  return (
    <footer data-lab-transport="">
      <button
        type="button"
        data-lab-icon-button=""
        data-testid="lab-play"
        aria-label={pick(playing ? COPY.pause : COPY.play, locale)}
        onClick={() => clock.toggle()}
      >
        {playing ? <Pause size={15} weight="fill" /> : <Play size={15} weight="fill" />}
      </button>
      <button
        type="button"
        data-lab-icon-button=""
        aria-label={pick(COPY.restart, locale)}
        onClick={() => clock.restart()}
      >
        <ArrowCounterClockwise size={15} />
      </button>
      <input
        type="range"
        data-lab-scrubber=""
        aria-label={pick(COPY.position, locale)}
        min={0}
        max={clock.duration}
        step={50}
        value={position}
        onChange={(event) => clock.seek(Number(event.currentTarget.value))}
      />
      <span data-lab-time="" data-ex-tabular="" data-testid="lab-time">
        {(position / 1000).toFixed(2)}s / {(clock.duration / 1000).toFixed(1)}s
      </span>
      <PillGroup
        label={pick(COPY.speed, locale)}
        options={SPEEDS.map((value) => ({ id: String(value), name: `${value}×` }))}
        value={String(speed)}
        onChange={(next) => clock.setSpeed(Number(next))}
      />
      <FrameHud key={runId} locale={locale} />
    </footer>
  );
}

const modeVariant = { light: "celadon", dark: "nightfall", system: "system" } as const;
export function LabPage({ initial }: { readonly initial?: Partial<LabUrlState> } = {}) {
  const [state, setState] = useState<LabUrlState>(() => ({
    ...readLabUrlState(window.location.search),
    ...initial,
  }));
  return <LabSession key={state.experiment} state={state} setState={setState} />;
}

function LabSession({
  state,
  setState,
}: {
  readonly state: LabUrlState;
  readonly setState: Dispatch<SetStateAction<LabUrlState>>;
}) {
  const experiment = findExperiment(state.experiment);
  const desk = experiment.id === "collage" || experiment.id === "work-log";
  const { choices: palettes, pick: pickPalette, ...paletteActions } = useDeskPalettes(desk);
  const prefersDark = useMediaQuery("(prefers-color-scheme: dark)");
  const selectedVariant =
    state.variant === "system" ? modeVariant[prefersDark ? "dark" : "light"] : state.variant;
  const activeVariant =
    experiment.variants.find(({ id }) => id === selectedVariant) ?? experiment.variants[0]!;
  const reference = experiment.variants.find(({ id }) => id === experiment.referenceId);
  const themeFor = (variant: typeof activeVariant) =>
    variant.baseTheme === "grove"
      ? paletteTheme("light", palettes.light)
      : (variant.baseTheme ?? state.theme);
  const theme = themeFor(activeVariant);
  useGalleryTheme(theme);
  const Scope = experiment.Scope ?? Fragment;
  const [clock] = useState(
    () =>
      new LabClock({
        durationMs: experiment.durationMs(state.locale),
        timeMs: state.timeMs ?? 0,
        playing: state.timeMs === null,
      }),
  );
  const pausedAt = useLabClockValue(clock, (s) => (s.playing ? -1 : Math.round(s.timeMs)));
  const update = (patch: Partial<LabUrlState>) => setState((current) => ({ ...current, ...patch }));

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors view state into the URL so a paused frame can be shared and reproduced
  useEffect(() => {
    writeLabUrlState({ ...state, timeMs: pausedAt < 0 ? null : pausedAt });
  }, [state, pausedAt]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the scripted timeline length depends on the experiment and its locale
  useEffect(() => {
    const durationMs = findExperiment(state.experiment).durationMs(state.locale);
    if (durationMs !== clock.duration) clock.setDuration(durationMs);
  }, [clock, state.experiment, state.locale]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the clock's rAF loop runs only while the page is mounted, including StrictMode remounts
  useEffect(() => {
    clock.resume();
    return () => clock.suspend();
  }, [clock]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds lab keyboard shortcuts for the page lifetime
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (
        target?.closest("input, textarea, [contenteditable='true'], [role='dialog'], [role='menu']")
      )
        return;
      const variants = findExperiment(state.experiment).variants;
      const digit = Number.parseInt(event.key, 10);
      if (digit >= 1 && digit <= variants.length) {
        const variant = variants[digit - 1]!.id;
        setState((current) => ({ ...current, variant }));
      } else if (event.key === "f" && !event.repeat) {
        setState((current) => ({ ...current, focus: !current.focus }));
      } else if (event.key === "k") {
        clock.toggle();
      } else if (event.key === "r") {
        clock.restart();
      } else if (event.key === "s") {
        setState((current) => ({
          ...current,
          layout: current.layout === "split" ? "single" : "split",
        }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clock, setState, state.experiment]);

  const { locale } = state;
  // Window actions affect the preview only. Keep its live drafts and layout for reopening.
  const compact = useMediaQuery({ max: NAV_COMPACT_WIDTH });
  const [parked, setParked] = useState<"minimized" | "closed" | null>(null);
  const typography = useDeskTypography(desk);
  const desktop = state.layout === "single" && desk;
  const selectMode = (mode: Mode) => update({ variant: modeVariant[mode] });
  const hidden = desktop && parked !== null;
  const renderContext: Omit<LabRenderContext, "theme"> = {
    clock,
    locale,
    comparing: state.layout === "split",
    typography,
    deskPalette: desk
      ? {
          choices: palettes,
          ...paletteActions,
          mode:
            state.variant === "system"
              ? "system"
              : activeVariant.baseTheme === "dark"
                ? "dark"
                : "light",
          onModeChange: desktop ? selectMode : undefined,
          onPick: (scheme, palette) => {
            pickPalette(scheme, palette);
            if (desktop && state.variant !== "system") selectMode(scheme);
          },
        }
      : undefined,
    windowControlsSlot: desktop && !compact && (
      <DesktopWindowControls
        maximized={state.focus}
        onToggleMaximize={() => update({ focus: !state.focus })}
        onMinimize={() => setParked("minimized")}
        onClose={() => setParked("closed")}
      />
    ),
    onThemeChange: (theme) => update({ theme, variant: reference?.id ?? activeVariant.id }),
    onLocaleChange: (locale) => update({ locale }),
  };
  const shownVariants =
    state.layout === "single"
      ? [activeVariant]
      : reference
        ? [
            reference,
            activeVariant === reference
              ? experiment.variants.find((v) => v !== reference)!
              : activeVariant,
          ]
        : experiment.variants;

  return (
    <GTProvider locale={locale} translations={TRANSLATIONS}>
      <ExodusFontPreloads />
      <MotionConfig reducedMotion="user">
        <ExodusIconProvider>
          <TooltipProvider>
            <div
              {...resolveExodusThemeAttributes(theme)}
              data-lab-root=""
              data-lab-focus={state.focus || undefined}
              data-testid="lab-root"
              lang={locale === "zh" ? "zh-CN" : "en"}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      data-lab-icon-button=""
                      data-lab-focus-toggle=""
                      aria-label={pick(state.focus ? COPY.restore : COPY.focus, locale)}
                      onClick={() => update({ focus: !state.focus })}
                    />
                  }
                >
                  {state.focus ? <CornersIn size={16} /> : <CornersOut size={16} />}
                </TooltipTrigger>
                <TooltipPopup>{pick(state.focus ? COPY.restore : COPY.focus, locale)}</TooltipPopup>
              </Tooltip>
              <header data-lab-bar="">
                <nav data-lab-group="" aria-label={pick(COPY.lab, locale)}>
                  <strong data-lab-title="">{pick(COPY.lab, locale)}</strong>
                  <a data-lab-link="" href={GALLERY_ROUTE_PATH}>
                    {pick(COPY.gallery, locale)}
                  </a>
                  <a data-lab-link="" href={`${GALLERY_ROUTE_PATH}/specimen`}>
                    {pick(COPY.specimen, locale)}
                  </a>
                </nav>
                {LAB_EXPERIMENTS.length > 1 && (
                  <PillGroup
                    label={pick(COPY.experiment, locale)}
                    options={LAB_EXPERIMENTS.map(({ id, title }) => ({
                      id,
                      name: pick(title, locale),
                    }))}
                    value={experiment.id}
                    onChange={(id) =>
                      update({
                        experiment: id,
                        variant: findExperiment(id).variants[0]!.id,
                        timeMs: null,
                      })
                    }
                  />
                )}
                <PillGroup
                  label={pick(COPY.variant, locale)}
                  options={experiment.variants.map(({ id, name }, index) => ({
                    id,
                    name: `${index + 1} ${pick(name, locale)}`,
                  }))}
                  value={activeVariant.id}
                  onChange={(variant) => update({ variant })}
                />
                <PillGroup
                  label={pick(COPY.layout, locale)}
                  options={[
                    { id: "single", name: pick(COPY.single, locale) },
                    { id: "split", name: pick(COPY.split, locale) },
                  ]}
                  value={state.layout}
                  onChange={(layout) => update({ layout })}
                />
                {!activeVariant.baseTheme && (
                  <PillGroup
                    label={pick(COPY.theme, locale)}
                    options={EXODUS_THEME_IDS.map((id) => ({
                      id,
                      name: pick(THEME_NAMES[id], locale),
                    }))}
                    value={state.theme}
                    onChange={(theme) => update({ theme })}
                  />
                )}
                <PillGroup
                  label={pick(COPY.locale, locale)}
                  options={[
                    { id: "zh", name: "中文" },
                    { id: "en", name: "EN" },
                  ]}
                  value={locale}
                  onChange={(next) => update({ locale: next })}
                />
              </header>
              <section data-lab-brief="">
                <p>
                  <strong>{pick(COPY.question, locale)}</strong> {pick(experiment.question, locale)}
                </p>
                {state.layout === "single" && (
                  <p data-testid="lab-hypothesis">
                    <strong>{pick(COPY.hypothesis, locale)}</strong>{" "}
                    {pick(activeVariant.hypothesis, locale)}
                  </p>
                )}
                <details>
                  <summary>{pick(COPY.observe, locale)}</summary>
                  <ul>
                    {experiment.observe.map((item) => (
                      <li key={item.en}>{pick(item, locale)}</li>
                    ))}
                  </ul>
                  <p data-lab-keys="">{pick(COPY.keys, locale)}</p>
                </details>
              </section>
              <main data-lab-stage="" data-layout={state.layout}>
                <Scope>
                  {shownVariants.map((variant) => (
                    <section
                      key={
                        desk ? (variant === activeVariant ? "primary" : "comparison") : variant.id
                      }
                      data-lab-frame={experiment.id}
                      data-lab-desk={desk ? "" : undefined}
                      data-variant={variant.id}
                      data-desk-palette={
                        variant.baseTheme &&
                        palettes[variant.baseTheme === "dark" ? "dark" : "light"]
                      }
                      data-testid={`lab-frame-${variant.id}`}
                      aria-label={pick(variant.name, locale)}
                    >
                      {state.layout === "split" && (
                        <span data-lab-frame-label="">{pick(variant.name, locale)}</span>
                      )}
                      {hidden && (
                        <button
                          type="button"
                          data-lab-pill=""
                          data-lab-restore-window=""
                          onClick={() => setParked(null)}
                        >
                          {pick(
                            parked === "closed"
                              ? { zh: "重新打开预览", en: "Reopen preview" }
                              : { zh: "还原预览", en: "Restore preview" },
                            locale,
                          )}
                        </button>
                      )}
                      <Activity mode={hidden ? "hidden" : "visible"}>
                        <Suspense fallback={null}>
                          {variant.render({
                            ...renderContext,
                            isReference: variant.id === experiment.referenceId,
                            theme: themeFor(variant),
                          })}
                        </Suspense>
                      </Activity>
                    </section>
                  ))}
                </Scope>
              </main>
              {!state.focus && <Transport clock={clock} locale={locale} />}
            </div>
          </TooltipProvider>
        </ExodusIconProvider>
      </MotionConfig>
    </GTProvider>
  );
}
