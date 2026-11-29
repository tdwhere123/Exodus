import { pick } from "../i18n/localizedCopy";
import type { SpecimenLocale } from "../i18n/localizedCopy";
import type { Turn } from "./useConversationActivity";

export const forkTitle = {
  zh: "方案 B：按工作副本分拆状态树",
  en: "Plan B: split state by workspace copy",
};
type Row = [id: string, role: Turn["role"], zh: string, en: string];
const histories: Record<string, Row[]> = {
  mira: [
    [
      "morning",
      "user",
      "昨晚在平板上补了几条《田野笔记》的摘录，今天回到桌面端先帮我理一下同步顺序。",
      "I added a few Field Notes clippings on my tablet last night. Can you help me sort out the sync order before we touch code?",
    ],
    [
      "morning-reply",
      "assistant",
      "已经把两台设备的批注时间戳对齐了。同一段落出现离线分歧时，我会把两份原文并排保留，不自动覆盖你的旧标注。",
      "I aligned the annotation timestamps across both devices. When the same paragraph diverges offline, I’ll keep both drafts side by side instead of silently overwriting your older note.",
    ],
    [
      "reading-check",
      "user",
      "好，先把同步设计笔记留在右侧文档里。顺便还有个日常小问题。",
      "Sounds good, keep the sync design notes in the right-hand document. While we’re here, I also ran into a small daily snag.",
    ],
    [
      "reading-check-reply",
      "assistant",
      "笔记已经打开在 `docs/sync-notes.md`，我随时可以继续补细节。你说的小问题是哪一块？",
      "The notes are open in `docs/sync-notes.md`, ready whenever you want to refine them. What’s the snag you ran into?",
    ],
    [
      "scope",
      "user",
      "联系人一多，置顶的邻居有时会被挤到下面。能查一下吗？",
      "Once my contact list grows, pinned neighbors sometimes slip down. Can you check?",
    ],
    [
      "criteria",
      "assistant",
      "我会保留置顶顺序。同名联系人也应保持原来的相对位置。",
      "I’ll preserve pin order. Contacts with the same name should keep their relative positions, too.",
    ],
    [
      "review",
      "user",
      "在 Exodus 里改。把排序修复和笔记分开，我想分别看。",
      "Make the change in Exodus. Keep the sorting fix and the notes separate so I can review each.",
    ],
    [
      "coding",
      "assistant",
      "复查了排序函数、联系人列表和回归用例。两个助手分别在独立副本里修复排序和整理笔记。",
      "I checked the comparator, contact list, and regression cases. Two workers are fixing the sort order and organizing the notes in separate workspace copies.",
    ],
  ],
  ren: [
    [
      "design",
      "user",
      "两个工作副本同时打开时，怎么避免暂存区串到一起？",
      "How do we keep staging separate when two workspace copies are open?",
    ],
    [
      "boundary",
      "assistant",
      "先确定每条记录属于哪个副本。我们可以沿着一个备选方案，把提交和暂存的边界画出来。",
      "Give each record an owning copy. We can sketch an alternative that makes the commit and staging boundaries explicit.",
    ],
  ],
  xi: [
    [
      "letter",
      "user",
      "《山茶文具店》里，那些替别人写的信为什么读起来这么慢？",
      "Why do the letters in The Camellia Stationery Store feel so unhurried?",
    ],
    [
      "paper",
      "assistant",
      "她先选纸，再试笔。落笔前的这些小事，让我们也跟着想一会儿：收信人拆开信时会是什么心情？",
      "She chooses the paper, then tests the pen. Before she writes, we have time to picture the person opening the envelope.",
    ],
    [
      "rain",
      "user",
      "我把那段折了一个角。窗外也刚好下雨。",
      "I folded down that page. It just started raining outside.",
    ],
    ["again", "assistant", "雨停以后，再读一遍这封信。", "Read the letter again after the rain."],
  ],
  ellis: [
    [
      "sources",
      "user",
      "上次提到的两本田野笔记，是同一个译本吗？",
      "Are the two field journals we discussed from the same translation?",
    ],
    [
      "lookup",
      "assistant",
      "我在核对扉页上的译者和出版年份，稍后把两条书目放在一起。",
      "I’m checking the translators and dates on the title pages. I’ll put the two records side by side.",
    ],
  ],
};
export function botHistory(id: string, locale: SpecimenLocale): Turn[] {
  const rows = histories[id] ?? [];
  const main = rows.map(([key, role, zh, en], index) => ({
    id: key,
    role,
    text: locale === "zh" ? zh : en,
    branchId: "main",
    parentId: rows[index - 1]?.[0] ?? null,
  }));
  if (id !== "ren") return main;
  return [
    ...main,
    {
      id: "copy-question",
      role: "user",
      text: pick({ zh: "如果按副本分开呢？", en: "What if each copy owned its state?" }, locale),
      branchId: "copies",
      parentId: "boundary",
    },
    {
      id: "copy-answer",
      role: "assistant",
      text: pick(
        {
          zh: "用工作副本 ID 索引暂存区和提交记录；切换只更改当前选择。",
          en: "Index staged files and commits by copy ID. Switching copies changes only the selection.",
        },
        locale,
      ),
      branchId: "copies",
      parentId: "copy-question",
    },
  ];
}
