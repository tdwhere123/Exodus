import type { SpecimenLocale } from "../../specimen/i18n/localizedCopy";

interface ScriptTurn {
  readonly id: string;
  readonly role: "user" | "bot";
  readonly body: string;
}

interface StreamingScript {
  readonly history: readonly ScriptTurn[];
  readonly prompt: string;
  readonly reply: string;
}

interface StreamSchedule {
  /** Arrival time of each chunk, ascending. */
  readonly times: readonly number[];
  /** Revealed reply length after each chunk, ascending. */
  readonly ends: readonly number[];
  readonly durationMs: number;
}

const FENCE = "```";

const ZH_REPLY = `好的。下面是一个四周的节奏，每周只花两个晚上，每次不超过四十分钟。

## 每周节奏

1. **周二晚上：收集。** 导出这一周新增的标注，只做去重，不做判断。
2. **周五晚上：提炼。** 每条标注问自己一句：*三个月后我还会想读到它吗？* 留下的那些，用一句自己的话写在下面。
3. **周日早上（可选）：连接。** 把提炼后的句子按主题放在一起，看看不同的书在哪里说了同一件事。

## 前四周的主题

| 周次 | 主题 | 主要来源 |
| --- | --- | --- |
| 第 1 周 | 简朴与专注 | 《瓦尔登湖》 |
| 第 2 周 | 想象力从哪里来 | 《夜晚的潜水艇》 |
| 第 3 周 | 让日常重新陌生 | 《设计中的设计》 |
| 第 4 周 | 三本书的交汇处 | 全部 |

> 我们需要荒野来滋养。

梭罗这句话适合放在第一周的开头：整理不是为了存档，而是为了重新看见。

## 把导出文件转成 Markdown

Kindle 导出的 \`My Clippings.txt\` 用一行 \`==========\` 分隔每条标注。下面这段 Python 按书名分组，写成一个 Markdown 文件：

${FENCE}python title="highlights.py"
from collections import defaultdict
from pathlib import Path

raw = Path("My Clippings.txt").read_text(encoding="utf-8-sig")
books = defaultdict(list)

for entry in raw.split("=========="):
    lines = [line.strip() for line in entry.splitlines() if line.strip()]
    if len(lines) >= 3:
        books[lines[0]].append(lines[-1])

with open("highlights.md", "w", encoding="utf-8") as out:
    for title, quotes in books.items():
        out.write(f"## {title}\\n\\n")
        out.writelines(f"- {quote}\\n" for quote in quotes)
${FENCE}

跑完之后会得到 \`highlights.md\`，直接拖进书房就能读。第一次整理时有两件事值得留意：

- 同一段话标注过两次，Kindle 会保留两条。脚本没有去重，周二那一步正好顺手处理。
- 书名里带作者括号时，同一本书可能被分成两组，必要时手动合并。

如果你愿意，周二晚上我提醒你开始第一轮，到时把导出的文件直接发给我就好。`;

const EN_REPLY = `Sure. Here is a four-week rhythm: two evenings a week, never more than forty minutes each.

## Weekly rhythm

1. **Tuesday evening: collect.** Export the highlights added this week. Remove duplicates, make no judgments yet.
2. **Friday evening: distill.** Ask one question of each highlight: *will I still want to read this in three months?* For the ones you keep, write one sentence in your own words underneath.
3. **Sunday morning (optional): connect.** Group the distilled sentences by theme and notice where different books say the same thing.

## Themes for the first four weeks

| Week | Theme | Main source |
| --- | --- | --- |
| 1 | Simplicity and attention | *Walden* |
| 2 | Where imagination comes from | *The Submarine at Night* |
| 3 | Making the everyday unfamiliar | *Designing Design* |
| 4 | Where the three books meet | All |

> We need the tonic of wildness.

Thoreau's line is a good opening for week one: the point of sorting is not to archive, it is to see again.

## Turning the export into Markdown

Kindle's \`My Clippings.txt\` separates highlights with a line of \`==========\`. This Python groups them by book title and writes one Markdown file:

${FENCE}python title="highlights.py"
from collections import defaultdict
from pathlib import Path

raw = Path("My Clippings.txt").read_text(encoding="utf-8-sig")
books = defaultdict(list)

for entry in raw.split("=========="):
    lines = [line.strip() for line in entry.splitlines() if line.strip()]
    if len(lines) >= 3:
        books[lines[0]].append(lines[-1])

with open("highlights.md", "w", encoding="utf-8") as out:
    for title, quotes in books.items():
        out.write(f"## {title}\\n\\n")
        out.writelines(f"- {quote}\\n" for quote in quotes)
${FENCE}

You will end up with \`highlights.md\`, ready to drop into the study. Two things to watch the first time:

- A passage highlighted twice is kept twice. The script does not deduplicate, which Tuesday's step already covers.
- When a title includes the author in parentheses, one book can land in two groups. Merge them by hand if needed.

If you like, I can remind you on Tuesday evening to start the first round. Just send me the export then.`;

export const STREAMING_SCRIPTS: Record<SpecimenLocale, StreamingScript> = {
  zh: {
    history: [
      {
        id: "turn-1",
        role: "user",
        body: "这周想把 Kindle 里的标注整理一下，零零散散快两千条了。",
      },
      {
        id: "turn-2",
        role: "bot",
        body: "可以。先别急着全部整理，从最近三个月读完的书开始，标注和记忆都还新鲜。最近读完的是哪几本？",
      },
      {
        id: "turn-3",
        role: "user",
        body: "《瓦尔登湖》《夜晚的潜水艇》，还有一本《设计中的设计》。",
      },
      {
        id: "turn-4",
        role: "bot",
        body: "三本风格差别挺大，正好可以试试按**主题**而不是按书来归档。等你准备好，我给你排一个每周的节奏。",
      },
    ],
    prompt: "好，给我一个具体的安排吧。最好能顺手把导出的标注转成 Markdown。",
    reply: ZH_REPLY,
  },
  en: {
    history: [
      {
        id: "turn-1",
        role: "user",
        body: "I want to sort out my Kindle highlights this week. There are almost two thousand of them.",
      },
      {
        id: "turn-2",
        role: "bot",
        body: "Good idea. Don't try to sort everything at once: start with books you finished in the last three months, while the highlights are still fresh. Which ones were they?",
      },
      {
        id: "turn-3",
        role: "user",
        body: "*Walden*, *The Submarine at Night*, and *Designing Design*.",
      },
      {
        id: "turn-4",
        role: "bot",
        body: "Three very different books, which makes them a good test for filing by **theme** instead of by book. When you're ready, I'll set up a weekly rhythm.",
      },
    ],
    prompt: "OK, give me a concrete plan. Ideally also turn the exported highlights into Markdown.",
    reply: EN_REPLY,
  },
};

/** One CJK ideograph, one Latin word with its trailing spaces, or one whitespace run. */
const STREAM_UNIT = /[\u3400-\u9fff\uf900-\ufaff]|[^\s\u3400-\u9fff\uf900-\ufaff]+\s*|\s+/gu;

/** Deterministic PRNG (mulberry32) so every run and every variant sees the same arrivals. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bursty arrival schedule that resembles model streaming: a time-to-first-token wait, chunks of
 * one to five units every 20–70 ms, and occasional pauses at paragraph boundaries.
 */
export function buildStreamSchedule(
  text: string,
  seed: number,
  firstTokenMs = 900,
): StreamSchedule {
  const random = seededRandom(seed);
  const boundaries = Array.from(
    text.matchAll(STREAM_UNIT),
    (match) => match.index + match[0].length,
  );
  const times: number[] = [];
  const ends: number[] = [];
  let time = firstTokenMs;
  let unit = 0;
  while (unit < boundaries.length) {
    const start = unit === 0 ? 0 : boundaries[unit - 1]!;
    unit = Math.min(boundaries.length, unit + 1 + Math.floor(random() * 5));
    const end = boundaries[unit - 1]!;
    times.push(Math.round(time));
    ends.push(end);
    time += 20 + random() * 50;
    if (text.slice(start, end).includes("\n\n") && random() < 0.5) time += 250 + random() * 450;
  }
  return { times, ends, durationMs: Math.round(time) + 800 };
}

/** Reply length revealed at `timeMs`; `0` before the first chunk arrives. */
export function revealedLength(schedule: StreamSchedule, timeMs: number): number {
  let low = 0;
  let high = schedule.times.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (schedule.times[middle]! <= timeMs) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found < 0 ? 0 : schedule.ends[found]!;
}

export const STREAM_SCHEDULES: Record<SpecimenLocale, StreamSchedule> = {
  zh: buildStreamSchedule(ZH_REPLY, 7),
  en: buildStreamSchedule(EN_REPLY, 7),
};
