import { useEffect, useRef } from "react";
import { loadPortraitImage, paintPortrait } from "~/assets/avatars/painted/paintPortrait";
import type { PaintedPortraitPack } from "~/assets/avatars/painted/portraitFramePack";
import {
  motionClipUrl,
  motionManifest,
  paintedMotionState,
  resolveMotionClip,
  resolveMotionMicro,
  type MotionClip,
  type PaintedMotionState,
} from "~/assets/avatars/painted/portraitMotion";

/** An imperative canvas playback resource has exactly one component owner.
 * Keeping its timer and cancellation state outside React leaves the component
 * responsible only for mounting and disposing that resource. */
function mountPaintedMotion(
  target: HTMLCanvasElement,
  pack: PaintedPortraitPack,
  activity: string,
  mode: "full" | "micro",
) {
  const stage = target.parentElement;
  const ctx = target.getContext("2d");
  if (!stage || !ctx) return;
  let visible = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settle: (() => void) | undefined;
  let iteration = 0;
  let restingAt = Date.now() + 75_000;
  let lastInteraction = 0;
  let blink: HTMLCanvasElement | undefined;
  const allowed = () => visible && document.visibilityState === "visible";

  const hide = () => {
    delete target.dataset.motionActive;
    delete target.dataset.motionClip;
    ctx.clearRect(0, 0, target.width, target.height);
  };
  const cancel = () => {
    generation++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    settle?.();
    settle = undefined;
    hide();
  };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      settle = resolve;
      timer = setTimeout(() => {
        timer = undefined;
        settle = undefined;
        resolve();
      }, ms);
    });
  const valid = (token: number) => generation === token && allowed();
  const play = async (clip: MotionClip, token: number) => {
    const url = motionClipUrl(clip);
    if (!url) return false;
    const atlas = await loadPortraitImage(url);
    if (!valid(token)) return false;
    const { columns, tileSize } = motionManifest;
    for (const [index, duration] of clip.times.entries()) {
      if (!valid(token)) return false;
      ctx.clearRect(0, 0, target.width, target.height);
      ctx.drawImage(
        atlas,
        (index % columns) * tileSize,
        Math.floor(index / columns) * tileSize,
        tileSize,
        tileSize,
        0,
        0,
        target.width,
        target.height,
      );
      target.dataset.motionClip = clip.file;
      target.dataset.motionActive = "";
      await sleep(duration);
    }
    if (valid(token)) hide();
    return valid(token);
  };
  const playBlink = async (token: number) => {
    if (!blink) {
      const scratch = document.createElement("canvas");
      scratch.width = scratch.height = target.width;
      await paintPortrait(pack, scratch, false, "blink");
      if (!valid(token)) return;
      blink = scratch;
    }
    if (!valid(token)) return;
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(blink, 0, 0);
    target.dataset.motionClip = "blink";
    target.dataset.motionActive = "";
    await sleep(170);
    if (valid(token)) hide();
  };
  const run = async (token: number, interaction: boolean) => {
    // An idle ornament may doze after inactivity; actual runtime activity always wins.
    const base = paintedMotionState(activity);
    await sleep(interaction || base !== "idle" ? 80 : 1_600);
    while (valid(token)) {
      const state: PaintedMotionState =
        interaction && base === "idle"
          ? "attention"
          : base === "idle" && Date.now() >= restingAt
            ? "resting"
            : base;
      interaction = false;
      try {
        const clip = mode === "full" ? resolveMotionClip(pack, state, iteration++) : undefined;
        if (clip && (await play(clip, token))) await sleep(350);
        if (!valid(token)) return;
        const micro = mode === "full" ? resolveMotionMicro(pack) : undefined;
        if (micro) await play(micro, token);
        else await playBlink(token);
      } catch {
        // Failed decode keeps the exact static portrait; no cross-look replacement or busy retry.
        if (valid(token)) hide();
      }
      if (!valid(token)) return;
      await sleep(mode === "micro" ? 7_000 : state === "resting" ? 18_000 : 9_000);
    }
  };
  const restart = (interaction = false) => {
    cancel();
    if (allowed()) void run(generation, interaction);
  };
  const interact = () => {
    restingAt = Date.now() + 75_000;
    if (Date.now() - lastInteraction < 3_500) return;
    lastInteraction = Date.now();
    restart(true);
  };
  const observer = new IntersectionObserver(([entry]) => {
    visible = Boolean(entry?.isIntersecting);
    restart();
  });
  observer.observe(stage);
  const onVisibility = () => restart();
  document.addEventListener("visibilitychange", onVisibility);
  stage.addEventListener("pointerenter", interact);
  stage.addEventListener("click", interact);
  return () => {
    cancel();
    observer.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    stage.removeEventListener("pointerenter", interact);
    stage.removeEventListener("click", interact);
  };
}

export function PaintedMotion({
  pack,
  activity,
  mode,
}: {
  pack: PaintedPortraitPack;
  activity: string;
  mode: "full" | "micro";
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Keep the visible canvas, timers and DOM visibility listeners in step with the selected portrait.
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    return mountPaintedMotion(target, pack, activity, mode);
  }, [pack, activity, mode]);
  return (
    <canvas
      ref={canvas}
      width={512}
      height={512}
      data-slot="painted-portrait-motion"
      aria-hidden="true"
    />
  );
}
