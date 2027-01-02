import { WORDMARK_GEOMETRY } from "~/ui/brand/wordmarkPaths";
import { resolvePortraitFallbackInitial } from "~/ui/motion/PortraitStage";
import { buildHeatmapWeeks, type ActivityHeatmapDay } from "../settingsTypes";

interface Metric {
  label: string;
  value: string;
}

// A positive list of fields visible in the PNG. The renderer never receives account data.
interface Card {
  title: string;
  name: string;
  portrait: HTMLImageElement | null;
  days: readonly ActivityHeatmapDay[];
  total: string;
  totalLabel: string;
  metrics: readonly Metric[];
  companion:
    | (Metric & {
        detail: string;
        portrait: HTMLCanvasElement | HTMLImageElement | null;
      })
    | null;
}

export function drawProfileCard(
  canvas: HTMLCanvasElement,
  lake: HTMLImageElement | null,
  card: Card,
) {
  const width = 540;
  const rows = card.metrics.length > 3 ? 2 : Number(card.metrics.length > 0);
  const ctx = canvas.getContext("2d")!;
  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue("--ex-" + name).trim();
  const paper = token("celadon-selection");
  const ink = token("celadon-ink");
  const quiet = token("celadon-secondary");
  const green = token("celadon-accent");
  const gold = token("matter-sun");
  const sans = token("font-sans-default");
  const reading = token("font-reading");
  ctx.font = "600 25px " + reading;
  const lines = [card.title];
  if (ctx.measureText(card.title).width > 475) {
    let best = Infinity;
    const segments = new Intl.Segmenter().segment(card.title);
    for (const { index } of segments) {
      if (!index) continue;
      const left = card.title.slice(0, index).trimEnd();
      const right = card.title.slice(index).trimStart();
      const splitWord = /^[a-z0-9]{2}$/i.test(card.title.slice(index - 1, index + 1));
      const score =
        Math.max(ctx.measureText(left).width, ctx.measureText(right).width) + (splitWord ? 60 : 0);
      if (score < best) {
        best = score;
        lines.splice(0, 2, left, right);
      }
    }
  }
  const extra = lines.length > 1 ? 40 : 0;
  const gridTop = card.days.length ? 470 : 278;
  const bottom = gridTop + rows * 106;
  const height = bottom + (card.companion ? 108 : 0) + 20 + extra;
  canvas.width = width * 2;
  canvas.height = height * 2;
  ctx.scale(2, 2);

  function block(x: number, y: number, w: number, h: number, r: number, fill: string) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }
  function text(
    value: string,
    x: number,
    y: number,
    size: number,
    room: number,
    color = ink,
    font = sans,
    weight = "500",
  ) {
    ctx.font = weight + " " + size + "px " + font;
    while (size > 15 && ctx.measureText(value).width > room) {
      ctx.font = weight + " " + --size + "px " + font;
    }
    if (ctx.measureText(value).width > room) {
      const chars = Array.from(value);
      while (chars.length && ctx.measureText(chars.join("") + "…").width > room) chars.pop();
      value = chars.join("") + "…";
    }
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  }

  block(0, 0, width, height, 0, paper);
  if (lake) {
    const w = (250 * lake.naturalWidth) / lake.naturalHeight;
    ctx.drawImage(lake, (width - w) / 2, 0, w, 250);
    const haze = ctx.createLinearGradient(0, 0, 0, 250);
    haze.addColorStop(0, paper);
    const clear = token("celadon-selection-clear");
    haze.addColorStop(0.42, clear);
    haze.addColorStop(0.55, clear);
    haze.addColorStop(1, paper);
    ctx.fillStyle = haze;
    ctx.fillRect(0, 0, width, 280);
  }
  const mark = WORDMARK_GEOMETRY.l2;
  ctx.save();
  ctx.translate(31, 20);
  ctx.scale(24 / mark.height, 24 / mark.height);
  ctx.fillStyle = ink;
  // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- Canvas path, not Array.fill.
  ctx.fill(new Path2D(mark.d));
  ctx.restore();
  const weeks = buildHeatmapWeeks(card.days);
  const first = weeks.at(0);
  const last = weeks.at(-1);
  if (first && last) {
    ctx.textAlign = "right";
    text(first.startDate + "   –   " + last.endDate, 508, 43, 15, 300);
    ctx.textAlign = "left";
  }
  if (card.portrait || card.name) {
    const x = card.portrait ? 82 : 46;
    ctx.font = "600 17px " + sans;
    block(
      29,
      152,
      x - 29 + Math.min(ctx.measureText(card.name).width, 315) + (card.name ? 17 : -3),
      50,
      25,
      paper,
    );
    if (card.portrait) {
      const image = card.portrait;
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      ctx.save();
      ctx.beginPath();
      ctx.arc(54, 177, 21, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(
        image,
        (image.naturalWidth - side) / 2,
        (image.naturalHeight - side) / 2,
        side,
        side,
        33,
        156,
        42,
        42,
      );
      ctx.restore();
    }
    text(card.name, x, 183, 17, 315, ink, sans, "600");
  }
  let titleSize = 34;
  ctx.font = "600 34px " + reading;
  while (titleSize > 15 && lines.some((line) => ctx.measureText(line).width > 475)) {
    ctx.font = "600 " + --titleSize + "px " + reading;
  }
  lines.forEach((line, index) => {
    ctx.save();
    ctx.translate(29, 241 + index * 40);
    ctx.rotate(-0.022);
    ctx.globalAlpha = 0.64;
    block(0, 0, Math.min(ctx.measureText(line).width + 9, 480), 13, 4, gold);
    ctx.restore();
    text(line, 33, 248 + index * 40, titleSize, 475, ink, reading, "600");
  });
  ctx.translate(0, extra);

  if (first && last) {
    text(card.total, 28, 354, 92, 308, green, sans, "750");
    ctx.textAlign = "right";
    text(card.totalLabel, 505, 347, 19, 152, quiet);
    ctx.textAlign = "left";
    const colors = [
      token("moss-mid"),
      token("matter-moss"),
      token("matter-teal"),
      green,
      ink,
    ] as const;
    const pitch = Math.min(12, 476 / (last.index + 1));
    for (const week of weeks) {
      for (const day of week.days) {
        block(
          33 + week.index * pitch,
          383 + new Date(day.date).getUTCDay() * pitch,
          pitch * 0.8,
          pitch * 0.8,
          1.7,
          colors[day.level],
        );
      }
    }
  }
  const columns = rows > 1 ? 2 : card.metrics.length;
  card.metrics.forEach(({ label, value }, i) => {
    const w = 488 / columns;
    const x = 30 + (i % columns) * w;
    const y = gridTop + Math.floor(i / columns) * 106;
    block(x, y, w - 8, 98, 18, token(i === 0 ? "moss-mid" : "celadon-bubble"));
    text(label, x + 16, y + 29, 16, w - 35, quiet);
    text(value, x + 15, y + 75, 37, w - 38, ink, sans, "650");
  });
  if (card.companion) {
    block(30, bottom, 480, 100, 18, green);
    const { portrait: image, value } = card.companion;
    if (image instanceof HTMLCanvasElement) {
      // The authored transparent portrait has a full-resolution silhouette.
      ctx.drawImage(image, 30, bottom + 2, 96, 96);
    } else {
      block(46, bottom + 18, 64, 64, 32, paper);
      if (image && image.naturalWidth && image.naturalHeight) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(78, bottom + 50, 32, 0, Math.PI * 2);
        ctx.clip();
        const side = Math.min(image.naturalWidth, image.naturalHeight);
        ctx.drawImage(
          image,
          (image.naturalWidth - side) / 2,
          (image.naturalHeight - side) / 2,
          side,
          side,
          46,
          bottom + 18,
          64,
          64,
        );
        ctx.restore();
      } else {
        ctx.textAlign = "center";
        text(resolvePortraitFallbackInitial(value) ?? "·", 78, bottom + 60, 30, 48, green);
        ctx.textAlign = "left";
      }
    }
    text(card.companion.label, 126, bottom + 36, 16, 360, paper);
    text(value, 125, bottom + 76, 32, 173, paper, reading, "600");
    ctx.textAlign = "right";
    text(card.companion.detail, 489, bottom + 74, 17, 180, paper);
  }
}
