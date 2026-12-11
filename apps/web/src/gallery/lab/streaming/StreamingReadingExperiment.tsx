import { useReducedMotion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { useSmoothedStreamText } from "~/domains/conversation/timeline/live/StreamTextSmoother";
import { observeResize } from "~/ui/dom/observeResize";
import { ArrowDown } from "~/ui/icons";
import { ActivityShimmer, ThinkingDots } from "~/ui/motion/ActivityShimmer";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { pick } from "../../specimen/i18n/localizedCopy";
import { useLabClockValue } from "../labClock";
import type { LabExperiment, LabRenderContext } from "../labExperiment";
import { STREAM_SCHEDULES, STREAMING_SCRIPTS, revealedLength } from "./streamingScript";

/** How the viewport relates to a reply that grows while the reader watches. */
type ScrollPolicy = "follow" | "glide" | "anchor";

/** Space the floating composer occupies over the bottom of the timeline. */
const COMPOSER_RESERVE_PX = 132;
/** Where the sent message settles in the anchored variant, measured from the viewport top. */
const ANCHOR_OFFSET_PX = 28;
/** Time constant of the glide variant's critically damped catch-up. */
const GLIDE_TAU_MS = 110;
const AT_END_SLOP_PX = 4;

const COPY = {
  thinking: { zh: "思考中", en: "Thinking" },
  latest: { zh: "回到最新", en: "Back to latest" },
  continues: { zh: "仍在写，下方继续", en: "Still writing below" },
  placeholder: { zh: "回复林间…", en: "Reply to Lin…" },
} as const;

function StreamingConversation({
  context,
  policy,
}: {
  readonly context: LabRenderContext;
  readonly policy: ScrollPolicy;
}) {
  const { clock, locale, appearance } = context;
  const script = STREAMING_SCRIPTS[locale];
  const schedule = STREAM_SCHEDULES[locale];
  const revealed = useLabClockValue(clock, (s) => revealedLength(schedule, s.timeMs));
  const playing = useLabClockValue(clock, (s) => s.playing);
  const streaming = revealed < script.reply.length;
  // Production smoothing applies only while the clock runs; a paused or seeked frame shows the
  // exact scripted text so screenshots at a given time are reproducible.
  const text = useSmoothedStreamText(script.reply.slice(0, revealed), streaming && playing);
  const reducedMotion = useReducedMotion() === true;

  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLDivElement>(null);
  const replyRef = useRef<HTMLDivElement>(null);
  const following = useRef(policy !== "anchor");
  const [detached, setDetached] = useState(false);
  const [replyBelowFold, setReplyBelowFold] = useState(false);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- places the sent message once per run before paint; the anchored variant never scrolls again on its own
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const prompt = promptRef.current;
    if (!viewport || !prompt) return;
    viewport.style.setProperty("--lab-viewport-height", `${viewport.clientHeight}px`);
    viewport.scrollTop =
      policy === "anchor" ? prompt.offsetTop - ANCHOR_OFFSET_PX : viewport.scrollHeight;
  }, [policy]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to content growth and reader scrolling for the selected scroll policy
  useEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;
    let glideFrame: number | null = null;
    let lastGlide: number | null = null;

    const atEnd = () =>
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= AT_END_SLOP_PX;

    const measureFold = () => {
      const reply = replyRef.current;
      if (!reply) return;
      const visibleBottom =
        viewport.getBoundingClientRect().bottom - COMPOSER_RESERVE_PX + AT_END_SLOP_PX;
      setReplyBelowFold(reply.getBoundingClientRect().bottom > visibleBottom);
    };

    const glide = (timestamp: number) => {
      glideFrame = null;
      const target = viewport.scrollHeight - viewport.clientHeight;
      const distance = target - viewport.scrollTop;
      const elapsed = lastGlide === null ? 16 : Math.min(timestamp - lastGlide, 48);
      lastGlide = timestamp;
      if (!following.current || Math.abs(distance) < 0.5) {
        lastGlide = null;
        return;
      }
      viewport.scrollTop += distance * (1 - Math.exp(-elapsed / GLIDE_TAU_MS));
      glideFrame = requestAnimationFrame(glide);
    };

    const stopFollowing = observeResize(content, () => {
      viewport.style.setProperty("--lab-viewport-height", `${viewport.clientHeight}px`);
      measureFold();
      if (!following.current) return;
      if (policy === "glide" && !reducedMotion) {
        if (glideFrame === null) glideFrame = requestAnimationFrame(glide);
      } else {
        viewport.scrollTop = viewport.scrollHeight;
      }
    });

    // Upward wheel or keyboard intent detaches; reaching the end again re-attaches.
    const onWheel = (event: WheelEvent) => {
      if (policy === "anchor" || event.deltaY >= 0) return;
      following.current = false;
      setDetached(true);
    };
    const onKey = (event: KeyboardEvent) => {
      if (policy === "anchor" || !["ArrowUp", "PageUp", "Home"].includes(event.key)) return;
      following.current = false;
      setDetached(true);
    };
    const onScroll = () => {
      measureFold();
      if (policy !== "anchor" && !following.current && atEnd()) {
        following.current = true;
        setDetached(false);
      }
    };
    viewport.addEventListener("wheel", onWheel, { passive: true });
    viewport.addEventListener("keydown", onKey);
    viewport.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      stopFollowing();
      if (glideFrame !== null) cancelAnimationFrame(glideFrame);
      viewport.removeEventListener("wheel", onWheel);
      viewport.removeEventListener("keydown", onKey);
      viewport.removeEventListener("scroll", onScroll);
    };
  }, [policy, reducedMotion]);

  const returnToLatest = () => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    following.current = true;
    setDetached(false);
    viewport.scrollTo({
      top: viewport.scrollHeight,
      behavior: reducedMotion ? "auto" : "smooth",
    });
  };

  return (
    <div data-lab-chat="" data-policy={policy}>
      <div
        ref={viewportRef}
        data-lab-chat-viewport=""
        // oxlint-disable-next-line exodus/no-untranslated-copy -- fixture landmark name, read only by lab tooling
        aria-label="lab timeline"
        tabIndex={0}
      >
        <div ref={contentRef} data-lab-chat-column="">
          {script.history.map((turn) => (
            <div key={turn.id} data-lab-turn={turn.role}>
              <ChatMarkdown text={turn.body} cwd={undefined} theme={appearance} />
            </div>
          ))}
          <div data-lab-live-turn="">
            <div ref={promptRef} data-lab-turn="user">
              <ChatMarkdown text={script.prompt} cwd={undefined} theme={appearance} />
            </div>
            <div ref={replyRef} data-lab-turn="bot" data-streaming={streaming ? "true" : "false"}>
              {text.length === 0 ? (
                <span data-lab-thinking="">
                  <ThinkingDots />
                  <ActivityShimmer active={playing}>{pick(COPY.thinking, locale)}</ActivityShimmer>
                </span>
              ) : (
                <ChatMarkdown
                  text={text}
                  cwd={undefined}
                  theme={appearance}
                  isStreaming={streaming}
                />
              )}
            </div>
          </div>
        </div>
      </div>
      <div aria-hidden data-lab-top-fade="" />
      <div data-lab-chat-dock="">
        <ComposerSurface.Veil data-lab-veil="" />
        {detached && (
          <button type="button" data-lab-chip="" onClick={returnToLatest}>
            <ArrowDown size={13} />
            {pick(COPY.latest, locale)}
          </button>
        )}
        {policy === "anchor" && streaming && replyBelowFold && (
          <span data-lab-chip="" data-quiet="true">
            <ActivityShimmer active={playing}>{pick(COPY.continues, locale)}</ActivityShimmer>
            <ArrowDown size={13} />
          </span>
        )}
        <div data-lab-composer="" data-ex-glass="surface">
          {pick(COPY.placeholder, locale)}
        </div>
      </div>
    </div>
  );
}

function StreamingRun({
  context,
  policy,
}: {
  readonly context: LabRenderContext;
  readonly policy: ScrollPolicy;
}) {
  const runId = useLabClockValue(context.clock, (s) => s.runId);
  return <StreamingConversation key={runId} context={context} policy={policy} />;
}

export const STREAMING_READING_EXPERIMENT: LabExperiment = {
  id: "streaming-reading",
  title: { zh: "流式回复的阅读节奏", en: "Reading a streaming reply" },
  question: {
    zh: "回复边生成边超过一屏时，视口应该追着新文字走，还是让读者从头读起？",
    en: "When a reply grows past one screen while it streams, should the viewport chase the new text or let the reader start from the top?",
  },
  observe: [
    {
      zh: "视线是否被迫追着底部跑；新文字出现的位置是否稳定",
      en: "Whether your eyes must chase the bottom edge, and whether new text appears in a stable place",
    },
    {
      zh: "回复超过一屏后，能否从第一段开始安静地读",
      en: "Whether you can read calmly from the first paragraph once the reply passes one screen",
    },
    {
      zh: "表格和代码块挂载时有没有跳动",
      en: "Whether tables and code blocks jump when they mount",
    },
    {
      zh: "向上滚动重读时，界面是否尊重你的意图",
      en: "Whether scrolling up to re-read is respected",
    },
    {
      zh: "慢帧与长动画帧计数（右上角）",
      en: "Slow frame and long animation frame counts (top right)",
    },
  ],
  durationMs: (locale) => STREAM_SCHEDULES[locale].durationMs,
  variants: [
    {
      id: "follow",
      name: { zh: "当前：贴底跟随", en: "Current: pin to bottom" },
      hypothesis: {
        zh: "生产基线。每次内容增长都把视口贴到底部，读者总能看到最新文字。",
        en: "Production baseline. Every growth step pins the viewport to the bottom so the newest text is always visible.",
      },
      render: (context) => <StreamingRun context={context} policy="follow" />,
    },
    {
      id: "glide",
      name: { zh: "滑行跟随", en: "Glide follow" },
      hypothesis: {
        zh: "同样跟随，但以临界阻尼追赶目标位置。逐帧小跳变成连续滑动，眼睛更容易锁定正在读的行。",
        en: "Still follows, but catches up with critical damping. Per-frame jumps become one continuous glide that the eye can track.",
      },
      render: (context) => <StreamingRun context={context} policy="glide" />,
    },
    {
      id: "anchor",
      name: { zh: "锚定提问", en: "Anchor the prompt" },
      hypothesis: {
        zh: "发送后把提问停在视口顶部，回复在下方生长，视口不再自动移动。读者按自己的速度往下读。",
        en: "After sending, the prompt rests at the top and the reply grows below it without moving the viewport. The reader scrolls at their own pace.",
      },
      render: (context) => <StreamingRun context={context} policy="anchor" />,
    },
  ],
};
