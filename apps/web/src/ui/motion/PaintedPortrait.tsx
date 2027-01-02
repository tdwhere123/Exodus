import { useEffect, useRef, useState, type CSSProperties } from "react";
import { PaintedMotion } from "./PaintedMotion";
import { paintPortrait } from "~/assets/avatars/painted/paintPortrait";
import type { PaintedPortraitPack } from "~/assets/avatars/painted/portraitFramePack";

export function PaintedPortrait({
  pack,
  alt,
  size,
  activity,
  motion,
}: {
  pack: PaintedPortraitPack;
  alt: string;
  size: number;
  activity: string;
  motion?: "full" | "micro" | undefined;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [receipt, setReceipt] = useState<{ key: string; state: "ready" | "failed" }>();
  const ready = receipt?.key === pack.key && receipt.state === "ready";
  const failed = receipt?.key === pack.key && receipt.state === "failed";
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- A visible portrait owns the result of asynchronous image decoding.
  useEffect(() => {
    const target = canvas.current;
    if (!target || !pack.customized) return;
    let active = true,
      started = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting || started) return;
      started = true;
      observer.disconnect();
      const scratch = document.createElement("canvas");
      scratch.width = scratch.height = target.width;
      void paintPortrait(pack, scratch).then(
        () => {
          if (!active) return;
          const ctx = target.getContext("2d");
          if (!ctx) {
            setReceipt({ key: pack.key, state: "failed" });
            return;
          }
          ctx.clearRect(0, 0, target.width, target.height);
          ctx.drawImage(scratch, 0, 0);
          setReceipt({ key: pack.key, state: "ready" });
        },
        () => {
          if (active) setReceipt({ key: pack.key, state: "failed" });
        },
      );
    });
    observer.observe(target);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [pack]);
  const style: CSSProperties = {
    backgroundImage: `url("${pack.artSrc}")`,
    backgroundRepeat: "no-repeat",
    backgroundSize: `500% ${pack.hairCount * 100}%`,
    backgroundPosition: `${pack.pose.outfit * 25}% ${(pack.pose.hair * 100) / (pack.hairCount - 1)}%`,
  };
  return (
    <span
      style={{ width: size, height: size }}
      data-slot="painted-portrait"
      data-paint-state={
        failed ? "failed" : ready ? "ready" : pack.customized ? "loading" : "static"
      }
      role={alt ? "img" : undefined}
      aria-label={alt || undefined}
      aria-hidden={alt ? undefined : true}
    >
      {pack.defaultPose ? (
        <img
          src={pack.poster}
          decoding="async"
          draggable={false}
          alt=""
          aria-hidden="true"
          data-slot="painted-portrait-poster"
          style={{ opacity: ready ? 0 : 1 }}
        />
      ) : (
        <span
          aria-hidden="true"
          data-slot="painted-portrait-tile"
          style={{ ...style, opacity: ready ? 0 : 1 }}
        />
      )}
      {pack.defaultPose && size >= 80 && (
        <span
          aria-hidden="true"
          data-slot="painted-portrait-tile"
          data-high-density=""
          style={{ ...style, opacity: ready ? 0 : 1 }}
        />
      )}
      {pack.customized && (
        <canvas
          ref={canvas}
          width={512}
          height={512}
          data-slot="painted-portrait-canvas"
          data-ready={ready ? "" : undefined}
          aria-hidden="true"
          style={{ opacity: ready ? 1 : 0 }}
        />
      )}
      {motion && (!pack.customized || ready) && (
        <PaintedMotion
          key={pack.key + ":" + activity + ":" + motion}
          pack={pack}
          activity={activity}
          mode={motion}
        />
      )}
    </span>
  );
}
