import type { BotLook } from "@exodus/contracts/bot";
import { useEffect, useRef, useState } from "react";

import {
  loadActivities,
  type ActivitySheet,
  separateHead,
  usesActivity,
} from "~/assets/avatars/portraitActions";
import { hasPastime } from "~/assets/avatars/portraitDetails";
import { portraitMedia } from "~/assets/avatars/portraitMedia";
import { paintPortrait } from "~/assets/avatars/portraitPaint";

export function PortraitTurn({
  look,
  headshot,
  diameter,
  animate,
  interactive,
}: {
  look: BotLook;
  headshot: boolean;
  diameter: number;
  animate: boolean;
  interactive: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const refresh = useRef<(() => void) | null>(null);
  const { id } = look;
  const appearance = useRef(look);
  const [sheet, setSheet] = useState<ActivitySheet | null>();
  const daily = hasPastime(look);
  // Downsample in the painter before the browser composites tiny circles.
  // The archived painter uses a fixed, pixel-registered head crop.
  const pixels = daily ? Math.min(244, Math.max(32, Math.round(diameter * 2))) : 244;
  const alternate = usesActivity(look);
  const solo = separateHead(id) && alternate && sheet !== null;
  const { still: poster, motion } = portraitMedia(look, solo);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Decode the shared action tracks only for portraits that use them.
  useEffect(() => {
    if (!alternate || sheet !== undefined) return;
    let active = true;
    void loadActivities().then(
      (data) => {
        if (active) setSheet(data);
      },
      () => {
        if (active) setSheet(null);
      },
    );
    return () => {
      active = false;
    };
  }, [alternate, sheet]);
  const activity = useRef(sheet);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Repaint the existing canvas at its current pose when a swatch changes.
  useEffect(() => {
    const canvas = ref.current;
    if (headshot && canvas && canvas.width !== pixels) {
      canvas.width = pixels;
      canvas.height = pixels;
    }
    appearance.current = look;
    activity.current = sheet;
    refresh.current?.();
  }, [look, sheet, pixels, headshot]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Own the video decoder, visibility subscriptions and frame callbacks for this portrait.
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const stage = canvas.closest<HTMLElement>("button, [role=button], a") ?? canvas.parentElement!;
    delete canvas.dataset.ready;
    // Enter on the face as the camera or binoculars come down.
    const start = daily && headshot ? (id === "finn" ? 23 : id === "hugo" ? 18 : 0) / 24 : 0;
    const still = new Image();
    const video = animate ? document.createElement("video") : null;
    let visible = false;
    let started = false;
    let requested = !interactive;
    let active = true;
    let frame = 0;
    let ticket = 0;

    function draw(source: HTMLImageElement | HTMLVideoElement, pose: number) {
      const latest = appearance.current;
      // An outfit can switch from the isolated head pass to the original
      // pose. Never paint a torso using a stale head-only frame.
      if (daily !== hasPastime(latest)) return;
      if (usesActivity(latest) && activity.current === undefined) return;
      if (solo !== (separateHead(latest.id) && usesActivity(latest) && activity.current !== null))
        return;
      if (canvas && latest.id === id)
        paintPortrait(canvas, source, latest, pose, activity.current ?? undefined);
    }

    function redraw() {
      if (!active || !visible || document.hidden) return;
      if (video && frame && video.readyState >= 2) draw(video, frame);
      // Image dimensions can arrive before the pixels. Keep the poster visible
      // until drawing can replace the previous person's shared material pass.
      else if (still.complete && still.naturalWidth) draw(still, 60);
    }
    refresh.current = redraw;
    still.onload = redraw;
    function nextFrame(time: number, metadata?: VideoFrameCallbackMetadata) {
      if (!video || !active) return;
      ticket = 0;
      const current = Math.min(
        daily ? 96 : 120,
        1 + (metadata ? Math.round(metadata.mediaTime * 24) : Math.floor(video.currentTime * 24)),
      );
      if (frame !== current && video.readyState >= 2) {
        frame = current;
        redraw();
      }
      if (!video.paused && !video.ended) schedule();
    }
    function schedule() {
      if (!active || !video || ticket) return;
      ticket =
        typeof video.requestVideoFrameCallback === "function"
          ? video.requestVideoFrameCallback(nextFrame)
          : requestAnimationFrame(nextFrame);
    }
    function play() {
      if (!requested || !video || !visible || document.hidden) return;
      if (!video.hasAttribute("src")) {
        video.muted = true;
        video.playsInline = true;
        video.src = motion;
      }
      if (start && (video.currentTime < start || video.ended)) video.currentTime = start;
      void video.play().then(schedule, redraw);
    }
    function replay(event: Event) {
      if (event instanceof PointerEvent && event.pointerType === "touch") return;
      if (!requested || video?.ended) {
        requested = true;
        play();
      }
    }
    function syncVisibility() {
      if (!visible || document.hidden) {
        video?.pause();
        return;
      }
      if (!started) {
        started = true;
        still.src = poster;
      }
      redraw();
      if (!video?.ended) play();
    }

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      syncVisibility();
    });
    observer.observe(canvas);
    document.addEventListener("visibilitychange", syncVisibility);
    if (video) {
      stage.addEventListener("pointerenter", replay);
      stage.addEventListener("focus", replay);
      stage.addEventListener("click", replay);
    }
    return () => {
      active = false;
      observer.disconnect();
      refresh.current = null;
      still.onload = null;
      document.removeEventListener("visibilitychange", syncVisibility);
      if (video) {
        stage.removeEventListener("pointerenter", replay);
        stage.removeEventListener("focus", replay);
        stage.removeEventListener("click", replay);
        if (ticket) {
          if (typeof video.cancelVideoFrameCallback === "function")
            video.cancelVideoFrameCallback(ticket);
          else cancelAnimationFrame(ticket);
        }
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
    };
  }, [id, animate, headshot, interactive, solo, daily, poster, motion]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      data-slot="portrait-turn"
      width={headshot ? 244 : 320}
      height={headshot ? 244 : 400}
    />
  );
}
