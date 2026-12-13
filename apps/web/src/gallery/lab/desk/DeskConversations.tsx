import { ConversationId } from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";
import { createViewRef, findViewLocation, resourcePanes } from "~/space/spaceLayout";
import type { SpaceStore } from "~/space/spaceStore";
import {
  ConversationContext,
  labTarget,
  type LabTarget,
  target,
  useConversationFixtures,
  useLabConversation,
} from "../LabComposer";
import { LabClock } from "../labClock";
import type { LabRenderContext } from "../labExperiment";
import { WorkContext } from "../streaming/WorkReplay";
import { buildStreamSchedule, STREAMING_SCRIPTS } from "../streaming/streamingScript";

const ren = labTarget("ren", "Ren");
const xi = labTarget("xi", "Xi");
type DeskTitle = (translate: MessageResolver) => string;
function chatView(owner: LabTarget) {
  const title: DeskTitle = () => owner.targetLabel;
  const resource = {
    kind: "conversation",
    conversationId: owner.conversationId,
    presentation: "timeline",
  } as const;
  return {
    owner,
    resource,
    ref: createViewRef(resource),
    title,
  };
}
export const deskChats = [target, ren, xi].map(chatView);
function forkView(
  origin: typeof target,
  id: string,
  cutOrder: number,
  title: DeskTitle,
  source: Record<LabRenderContext["locale"], string>,
) {
  const conversationId = ConversationId.make("lab:fork:" + id);
  return {
    ...chatView({ ...origin, kind: "fork", conversationId, forkConversationId: conversationId }),
    origin,
    cutOrder,
    title,
    source,
  };
}
type DeskFork = ReturnType<typeof forkView>;

export function openDeskFork(store: SpaceStore, branch: DeskFork, translate: MessageResolver) {
  const { effectiveLayout: layout, temporaryStack } = store.getSnapshot();
  if (findViewLocation(layout, branch.ref.identityKey)) return openDeskChat(store, branch);
  const panes = resourcePanes(layout.resources);
  const paneIndex = panes.findIndex(
    (p) =>
      !p.views.some(
        (v) =>
          v.resource.kind === "conversation" &&
          v.resource.conversationId === branch.origin.conversationId,
      ),
  );
  const pane = panes[Math.max(0, paneIndex)];
  if (temporaryStack.length && pane) {
    return store.openViewInPane(branch.resource, { container: "resources", paneId: pane.id });
  }
  return store.openResourceInTemporaryLayer(branch.resource, {
    paneIndex: Math.max(0, paneIndex),
    label: branch.title(translate),
  });
}
type DeskChat = (typeof deskChats)[number];

export function pinDeskProfile(store: SpaceStore, owner: LabTarget) {
  const resource = { kind: "bot-profile", botId: owner.botId } as const;
  const layout = store.getSnapshot().effectiveLayout;
  const existing = findViewLocation(layout, createViewRef(resource).identityKey);
  const panes = resourcePanes(layout.resources);
  const pane = panes.find(
    (p) =>
      !p.views.some(
        (v) =>
          v.resource.kind === "conversation" && v.resource.conversationId === owner.conversationId,
      ),
  );
  const paneId = existing?.container === "resources" ? existing.paneId : (pane ?? panes[0])?.id;
  return paneId !== undefined && store.openViewInPane(resource, { container: "resources", paneId });
}

function peerSample(prompt: string, reply: string) {
  return { history: [], prompt, reply, schedule: buildStreamSchedule(reply, 3) };
}
const peerSamples = {
  zh: {
    ren: peerSample(
      "明早从哪里开始读？",
      "从第二章开始吧。给自己二十分钟，读到想停的地方就停。\n\n合上书，看看哪句话还留在心里。",
    ),
    xi: peerSample("雨停了，去湖边走走吗？", "走吧。带上昨天那封信，到了湖边再读一遍。"),
  },
  en: {
    ren: peerSample(
      "Where should I start tomorrow?",
      "Start with chapter two. Give yourself twenty minutes, and stop when you want.\n\nClose the book and see which line stays with you.",
    ),
    xi: peerSample(
      "The rain stopped. Shall we walk to the lake?",
      "Let's take yesterday’s letter and read it again by the water.",
    ),
  },
};

function peer(
  subject: LabTarget | DeskFork,
  script: ReturnType<typeof peerSample>,
  introduction?: { portraitSrc: string; modelId: string },
) {
  const { schedule } = script;
  const clock = new LabClock({ durationMs: schedule.durationMs, timeMs: schedule.durationMs });
  const fork = "origin" in subject ? subject : undefined;
  const owner = "origin" in subject ? subject.owner : subject;
  return { owner, fork, playback: { clock, script, ...(introduction && { introduction }) } };
}

const highlights = forkView(
  target,
  "highlights",
  3,
  (translate) => translate(msg("Organizing highlights")),
  { zh: STREAMING_SCRIPTS.zh.history[3]!.body, en: STREAMING_SCRIPTS.en.history[3]!.body },
);
const morning = forkView(ren, "morning", 1, (translate) => translate(msg("Morning reading")), {
  zh: peerSamples.zh.ren.reply,
  en: peerSamples.en.ren.reply,
});
const letter = forkView(xi, "letter", 1, (translate) => translate(msg("A letter by the lake")), {
  zh: peerSamples.zh.xi.reply,
  en: peerSamples.en.xi.reply,
});
const deskForks = [highlights, morning, letter];

interface DeskPeers {
  chats: DeskChat[];
  views: DeskChat[];
  forks: DeskFork[];
  branch?: (origin: typeof target, order: number, text: string) => DeskFork;
  reveal?: ForkNavigation | undefined;
  setReveal?: (request: ForkNavigation | undefined) => void;
  sessions: ReturnType<typeof useConversationFixtures>;
  add?: (owner: LabTarget, portraitSrc: string, modelId: string) => DeskChat;
  title: (id: string) => string | undefined;
}
type ForkNavigation = { destination: "origin" | "branch"; fork: DeskFork };
const Peers = createContext<DeskPeers>({
  chats: deskChats,
  views: [...deskChats, ...deskForks],
  forks: deskForks,
  sessions: [],
  title: () => undefined,
});
export function useDeskPeers() {
  return use(Peers);
}

function examplePeers(locale: LabRenderContext["locale"]) {
  const entries = [
    peer(ren, peerSamples[locale].ren),
    peer(xi, peerSamples[locale].xi),
    peer(
      highlights,
      locale === "zh"
        ? peerSample(
            "如果不按书名分，第一类叫什么？",
            "我会叫它「留白」。把梭罗写的清晨，和原研哉谈的空白放在一起读。",
          )
        : peerSample(
            "What would you call the first group?",
            "Room to breathe. Put Thoreau’s quiet mornings next to Hara’s thoughts on empty space.",
          ),
    ),
    peer(
      morning,
      locale === "zh"
        ? peerSample("读完要记笔记吗？", "挑一句想留住的话就好。")
        : peerSample("Should I take notes?", "Just keep a line you want to remember."),
    ),
    peer(
      letter,
      locale === "zh"
        ? peerSample("第一句写什么？", "雨停了，湖边的长椅还湿着。")
        : peerSample(
            "How should I start?",
            "The rain has stopped, but the bench by the lake is still wet.",
          ),
    ),
  ];
  return { locale, entries };
}

export function DeskConversations({
  locale,
  children,
}: {
  locale: LabRenderContext["locale"];
  children: ReactNode;
}) {
  const { store, models, setEffortDisplay } = useLabConversation();
  const [reveal, setReveal] = useState<ForkNavigation>();
  const [examples, setExamples] = useState(() => examplePeers(locale));
  if (examples.locale !== locale) setExamples(examplePeers(locale));
  const [created, setPeers] = useState<ReturnType<typeof peer>[]>([]);
  const peers = [...examples.entries, ...created];
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- suspend the independent animation frames whenever the desk unmounts
  useEffect(() => {
    const entries = [...examples.entries, ...created];
    for (const entry of entries) entry.playback.clock.resume();
    return () => {
      for (const entry of entries) entry.playback.clock.suspend();
    };
  }, [examples, created]);
  const sessions = useConversationFixtures(
    store,
    peers,
    models,
    models.effortDisplay,
    setEffortDisplay,
  );
  const forks = peers.flatMap(({ fork }) => (fork ? [fork] : []));
  const chats = [
    deskChats[0]!,
    ...peers.filter(({ owner }) => owner.kind === "main").map(({ owner }) => chatView(owner)),
  ];
  // Space manifests outlive a render and may request a title during the open command.
  const titles = useRef(new Map<string, string>());
  const title = (id: string) => titles.current.get(id);
  function branch(origin: typeof target, order: number, text: string) {
    const existing = forks.find(
      (f) => f.origin.conversationId === origin.conversationId && f.cutOrder === order,
    );
    if (existing) return existing;
    const excerpt =
      text
        .replaceAll("**", "")
        .split(/[。！？，,\n]/u)
        .map((part) => part.trim())
        .find((part) => part.length >= 4) ?? text.trim();
    const label = Array.from(excerpt)
      .slice(0, locale === "zh" ? 12 : 32)
      .join("");
    const fork = forkView(origin, origin.conversationId + ":" + order, order, () => label, {
      zh: text,
      en: text,
    });
    const script = peerSample(
      "",
      locale === "zh"
        ? "可以先挑一句你还记得的原文，写下它让你想到的事。等攒到两三条，再看看它们之间有没有联系。"
        : "Start with a line you remember and write down what it brings to mind. With two or three notes, look for connections.",
    );
    const entry = peer(fork, script);
    titles.current.set(fork.owner.conversationId, label);
    setPeers((current) => [...current, entry]);
    return fork;
  }
  function add(owner: LabTarget, portraitSrc: string, modelId: string) {
    const script = peerSample(
      "",
      locale === "zh"
        ? "你好，很高兴认识你。今天想从哪里聊起？"
        : "Hello, it’s good to meet you. Where would you like to start?",
    );
    const entry = peer(owner, script, { portraitSrc, modelId });
    titles.current.set(owner.botId, owner.targetLabel);
    titles.current.set(owner.conversationId, owner.targetLabel);
    setPeers((current) => [...current, entry]);
    return chatView(owner);
  }
  return (
    <Peers
      value={{
        chats,
        views: [...chats, ...forks],
        forks,
        branch,
        reveal,
        setReveal,
        sessions,
        add,
        title,
      }}
    >
      {children}
    </Peers>
  );
}

export function useConversationClock(fallback: LabClock) {
  return useLabConversation().playback?.clock ?? fallback;
}

export function ConversationScope({
  conversationId,
  children,
}: {
  conversationId: string;
  children: ReactNode;
}) {
  const peer = useDeskPeers().sessions.find((p) => p.target.conversationId === conversationId);
  if (!peer) return conversationId === target.conversationId ? children : null;
  return (
    <ConversationContext value={peer}>
      <WorkContext value={null}>{children}</WorkContext>
    </ConversationContext>
  );
}

export function openDeskChat(store: SpaceStore, chat: Pick<DeskChat, "ref" | "resource">) {
  const { effectiveLayout: layout, viewConversationId } = store.getSnapshot();
  const { ref, resource } = chat;
  const location = findViewLocation(layout, ref.identityKey);
  if (location?.container === "floating" || location?.container === "resources") {
    return store.openViewInPane(resource, {
      container: "resources",
      alongsideIdentityKey: ref.identityKey,
    });
  }
  if (location?.container === "activity")
    return store.openViewInPane(resource, { container: "activity" });
  const activity = layout.activity.extras;
  const anchor =
    viewConversationId &&
    findViewLocation(
      layout,
      createViewRef({
        kind: "conversation",
        conversationId: viewConversationId,
        presentation: "timeline",
      }).identityKey,
    );
  if (anchor?.container === "resources")
    return store.openViewInPane(resource, { container: "resources", paneId: anchor.paneId });
  if (
    anchor?.container === "activity" ||
    !activity.views.length ||
    activity.views.some((v) => v.resource.kind === "conversation")
  )
    return store.openViewInPane(resource, { container: "activity" });
  const panes = resourcePanes(layout.resources);
  const pane =
    panes.find((p) => p.views.some((v) => v.resource.kind === "conversation")) ?? panes[0]!;
  return store.openViewInPane(resource, { container: "resources", paneId: pane.id });
}
