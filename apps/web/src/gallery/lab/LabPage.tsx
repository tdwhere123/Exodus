import "../gallery.css";
import "./lab.css";

import { GTProvider } from "gt-react";
import { MotionConfig } from "motion/react";
import { useEffect, useState } from "react";

import { ExodusFontPreloads } from "~/ui/ExodusFontPreloads";
import { ArrowCounterClockwise, ExodusIconProvider, Pause, Play } from "~/ui/icons";
import {
  DEFAULT_EXODUS_THEME_ID,
  EXODUS_THEME_IDS,
  type ExodusThemeId,
  isExodusThemeId,
  resolveExodusAppearance,
  resolveExodusThemeAttributes,
} from "~/ui/theme";
import { TooltipProvider } from "~/ui/overlays/tooltip";
import appZh from "~/i18n/translations/zh.json";

import { GALLERY_ROUTE_PATH } from "../galleryGate";
import { type Bilingual, type SpecimenLocale, pick } from "../specimen/i18n/localizedCopy";
import { useFrameReport } from "./frameReport";
import { LabClock, useLabClockValue } from "./labClock";
import type { LabExperiment, LabRenderContext } from "./labExperiment";
import { STREAMING_READING_EXPERIMENT } from "./streaming/StreamingReadingExperiment";

const TRANSLATIONS = { en: {}, zh: appZh };

/** Every live experiment. Remove an entry once its decision ships. */
const LAB_EXPERIMENTS: readonly LabExperiment[] = [STREAMING_READING_EXPERIMENT];
const SPEEDS = [0.5, 1, 2] as const;

type LabLayout = "single" | "split";

export interface LabUrlState {
  readonly experiment: string;
  readonly variant: string;
  readonly layout: LabLayout;
  readonly theme: ExodusThemeId;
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
  speed: { zh: "速度", en: "Speed" },
  position: { zh: "播放位置", en: "Playback position" },
  frames: { zh: "帧", en: "frames" },
  slow: { zh: "慢帧", en: "slow" },
  worst: { zh: "最长", en: "worst" },
  loaf: { zh: "长动画帧", en: "LoAF" },
  keys: {
    zh: "数字键切换方案 · K 播放/暂停 · R 重来 · S 并排",
    en: "Digits switch variants · K play/pause · R restart · S side by side",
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
    variant,
    layout: query.get("layout") === "split" ? "split" : "single",
    theme: isExodusThemeId(theme) ? theme : DEFAULT_EXODUS_THEME_ID,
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

export function LabPage({ initial }: { readonly initial?: Partial<LabUrlState> } = {}) {
  const [state, setState] = useState<LabUrlState>(() => ({
    ...readLabUrlState(window.location.search),
    ...initial,
  }));
  const experiment = findExperiment(state.experiment);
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

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the clock owns a rAF loop that must stop with the page
  useEffect(() => () => clock.dispose(), [clock]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds lab keyboard shortcuts for the page lifetime
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      const variants = findExperiment(state.experiment).variants;
      const digit = Number.parseInt(event.key, 10);
      if (digit >= 1 && digit <= variants.length) {
        const variant = variants[digit - 1]!.id;
        setState((current) => ({ ...current, variant }));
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
  }, [clock, state.experiment]);

  const { locale } = state;
  const activeVariant =
    experiment.variants.find(({ id }) => id === state.variant) ?? experiment.variants[0]!;
  const renderContext: LabRenderContext = {
    clock,
    locale,
    appearance: resolveExodusAppearance(state.theme),
  };
  const shownVariants = state.layout === "split" ? experiment.variants : [activeVariant];

  return (
    <GTProvider locale={locale} translations={TRANSLATIONS}>
      <ExodusFontPreloads />
      <MotionConfig reducedMotion="user">
        <ExodusIconProvider>
          <TooltipProvider>
            <div
              {...resolveExodusThemeAttributes(state.theme)}
              data-lab-root=""
              data-testid="lab-root"
              lang={locale === "zh" ? "zh-CN" : "en"}
            >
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
                      update({ experiment: id, variant: findExperiment(id).variants[0]!.id })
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
                <PillGroup
                  label={pick(COPY.theme, locale)}
                  options={EXODUS_THEME_IDS.map((id) => ({
                    id,
                    name: pick(THEME_NAMES[id], locale),
                  }))}
                  value={state.theme}
                  onChange={(theme) => update({ theme })}
                />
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
                {shownVariants.map((variant) => (
                  <section
                    key={`${experiment.id}:${variant.id}:${locale}`}
                    data-lab-frame=""
                    data-variant={variant.id}
                    data-testid={`lab-frame-${variant.id}`}
                    aria-label={pick(variant.name, locale)}
                  >
                    {state.layout === "split" && (
                      <span data-lab-frame-label="">{pick(variant.name, locale)}</span>
                    )}
                    {variant.render(renderContext)}
                  </section>
                ))}
              </main>
              <Transport clock={clock} locale={locale} />
            </div>
          </TooltipProvider>
        </ExodusIconProvider>
      </MotionConfig>
    </GTProvider>
  );
}
