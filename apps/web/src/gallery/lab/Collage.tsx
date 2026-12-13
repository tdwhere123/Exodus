import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { createContext, use, useState, type ReactNode } from "react";
import { createViewRef } from "~/space/spaceLayout";
import type { SpaceStore } from "~/space/spaceStore";
import { BookOpen, CalendarBlank, FileText } from "~/ui/icons";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Textarea } from "~/ui/primitives/textarea";
import { pick, type SpecimenLocale } from "../specimen/i18n/localizedCopy";
import { target } from "./LabComposer";
import "./collage.css";

import { deskChats } from "./desk/DeskConversations";

const documents = [
  { path: "notes", title: msg("Reading notes"), icon: BookOpen },
  { path: "week", title: msg("Weekly plan"), icon: CalendarBlank },
  { path: "books", title: msg("Books"), icon: FileText },
] as const;

export function readingDocumentTitle(path: string, translate: MessageResolver) {
  const document = documents.find((candidate) => candidate.path === path);
  return document ? translate(document.title) : path;
}

export function readingDocuments(translate: MessageResolver) {
  return documents.map(({ path, title, icon }) => ({
    icon,
    label: translate(title),
    ref: createViewRef({ kind: "file", projectId: target.projectId, path }),
  }));
}

export function arrangeReadingDesk(
  store: SpaceStore,
  translate: MessageResolver,
  collapsed: boolean,
) {
  const conversation = deskChats[0]!.ref;
  const [note, plan] = readingDocuments(translate).map(({ ref }) => ref);
  store.updateSavedLayout((layout) => ({
    ...layout,
    activity: {
      ...layout.activity,
      extras: { views: [conversation], activeKey: conversation.identityKey },
    },
    resources: {
      ...layout.resources,
      collapsed,
      root: {
        kind: "split",
        id: "desk",
        orientation: "vertical",
        ratio: 0.53,
        first: { kind: "pane", id: "notes", views: [note!], activeKey: note!.identityKey },
        second: { kind: "pane", id: "week", views: [plan!], activeKey: plan!.identityKey },
      },
    },
  }));
}

const readings = [
  { zh: "瓦尔登湖", en: "Walden" },
  { zh: "夜晚的潜水艇", en: "The Submarine at Night" },
  { zh: "设计中的设计", en: "Designing Design" },
];
const tasks = [
  {
    day: { zh: "周二", en: "Tue" },
    title: { zh: "导出 Kindle 标注", en: "Export Kindle highlights" },
  },
  {
    day: { zh: "周二", en: "Tue" },
    title: { zh: "合并重复的段落", en: "Merge duplicate passages" },
  },
  {
    day: { zh: "周五", en: "Fri" },
    title: { zh: "选出三段想重读的话", en: "Choose three passages to revisit" },
  },
  {
    day: { zh: "周日", en: "Sun" },
    title: { zh: "把笔记串成一页", en: "Connect ideas on one page" },
  },
];

function useReadingDraft(locale: SpecimenLocale) {
  const [done, setDone] = useState(() => tasks.map((_, index) => index === 0));
  const [editedNote, setNote] = useState<string>();
  const note =
    editedNote ??
    (locale === "zh"
      ? "今天去湖边，只带了一本书。\n\n想试着把每天的第一小时留白，不看消息，读几页，再写下还记得的东西。"
      : "I took just one book to the lake today.\n\nLeave the first hour open. Read a few pages before checking messages, then write down what stayed with me.");
  return { done, setDone, note, setNote, locale };
}
const ReadingContext = createContext<ReturnType<typeof useReadingDraft> | null>(null);

// Drafts belong to the desk so closing or moving a tab never discards an edit.
export function ReadingDesk({ locale, children }: { locale: SpecimenLocale; children: ReactNode }) {
  return <ReadingContext value={useReadingDraft(locale)}>{children}</ReadingContext>;
}

export function ReadingDocument({ path }: { path: string }) {
  const { done, setDone, note, setNote, locale } = use(ReadingContext)!;
  if (path === "notes")
    return (
      <article data-reading-sheet="note">
        <small>{pick({ zh: "瓦尔登湖　·　第二章", en: "Walden　·　Chapter 2" }, locale)}</small>
        <h2>{pick({ zh: "湖畔的清晨", en: "Morning at the pond" }, locale)}</h2>
        <Textarea
          unstyled
          aria-label={pick({ zh: "笔记正文", en: "Note text" }, locale)}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </article>
    );
  if (path === "week")
    return (
      <article data-reading-sheet="plan">
        <small>
          {pick({ zh: "第一周", en: "Week 1" }, locale)}{" "}
          <span>
            {done.filter(Boolean).length} / {tasks.length}
          </span>
        </small>
        <h2>{pick({ zh: "简朴与专注", en: "Simplicity and focus" }, locale)}</h2>
        {tasks.map(({ day, title }, index) => (
          <label key={title.en}>
            <Checkbox
              checked={done[index]!}
              onCheckedChange={(checked) =>
                setDone((current) => current.map((item, i) => (i === index ? checked : item)))
              }
            />
            <span>{title[locale]}</span>
            <small>{day[locale]}</small>
          </label>
        ))}
      </article>
    );
  return (
    <article data-reading-sheet="books">
      <h2>{pick({ zh: "最近读完", en: "Recently finished" }, locale)}</h2>
      {readings.map((book) => (
        <p key={book.en}>{book[locale]}</p>
      ))}
    </article>
  );
}
