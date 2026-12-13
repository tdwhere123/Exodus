import { lazy } from "react";
import { LabConversation } from "./LabConversation";
import { LabComposerScope } from "./LabComposer";
import { ReadingDesk } from "./Collage";
import { DeskConversations } from "./desk/DeskConversations";
import { WorkReplay, readingSamples } from "./streaming/WorkReplay";
import type { LabExperiment, LabRenderContext } from "./labExperiment";
import { STREAM_SCHEDULES } from "./streaming/streamingScript";

const LabWorkspace = lazy(() => import("./LabWorkspace"));

function collage(context: LabRenderContext) {
  return (
    <LabComposerScope>
      <ReadingDesk locale={context.locale}>
        <DeskConversations locale={context.locale}>
          <LabWorkspace placement="collage" context={context} />
        </DeskConversations>
      </ReadingDesk>
    </LabComposerScope>
  );
}

const replay = {
  durationMs: (locale) => STREAM_SCHEDULES[locale].durationMs,
  observe: [
    {
      zh: "试发消息会在本地重放示例回复，不会发送到模型。",
      en: "Sending replays a local sample. No model is contacted.",
    },
  ],
} satisfies Pick<LabExperiment, "durationMs" | "observe">;

// These variants present the same conversation. Independent desks also create
// their own neighbors and rooms, whose local conversation IDs can coincide.
const sharedReplay = { ...replay, Scope: LabComposerScope };

export const LAB_EXPERIMENTS: readonly LabExperiment[] = [
  {
    ...sharedReplay,
    id: "streaming-reading",
    title: { zh: "流式回复", en: "Streaming" },
    question: {
      zh: "向上翻阅时暂停跟随，回到最新后继续滑行。",
      en: "Scroll up to pause following. Return to latest to resume.",
    },
    variants: [
      {
        id: "glide",
        name: { zh: "滑行跟随", en: "Glide" },
        hypothesis: {
          zh: "单独查看正式时间线。",
          en: "Inspect the production timeline on its own.",
        },
        render: (context) => <LabConversation context={context} />,
      },
      {
        id: "workspace",
        name: { zh: "工作区预览", en: "Workspace preview" },
        hypothesis: {
          zh: "用正式工作区组件和本地示例数据，检查侧栏、设置与阅读体验。",
          en: "Check navigation, settings and reading with production components and local sample data.",
        },
        render: (context) => <LabWorkspace placement="glide" context={context} />,
      },
    ],
  },
  {
    ...sharedReplay,
    id: "reading-desk",
    title: { zh: "对话构图", en: "Conversation layout" },
    question: {
      zh: "只改变人物和笔记入口的位置，对照阅读时的视线。",
      en: "Compare placement of the companion and notes controls.",
    },
    variants: [
      {
        id: "corner",
        name: { zh: "角落", en: "Corner" },
        hypothesis: { zh: "人物靠左。", en: "Left-aligned identity." },
        render: (context) => <LabWorkspace placement="corner" context={context} />,
      },
      {
        id: "page",
        name: { zh: "书页", en: "Page" },
        hypothesis: {
          zh: "人物与阅读列居中。",
          en: "Center the companion over the reading column.",
        },
        render: (context) => <LabWorkspace placement="page" context={context} />,
      },
    ],
  },
  {
    ...sharedReplay,
    id: "composable-space",
    title: { zh: "待处理入口", en: "Pending items" },
    question: {
      zh: "待处理事项放在左栏还是顶栏？",
      en: "Should pending items appear in the rail or the top bar?",
    },
    variants: [
      {
        id: "rail",
        name: { zh: "左栏", en: "Rail" },
        hypothesis: { zh: "仅在有待处理时出现。", en: "Visible while an action is pending." },
        render: (context) => <LabWorkspace placement="rail" context={context} />,
      },
      {
        id: "topbar",
        name: { zh: "顶栏", en: "Top bar" },
        hypothesis: { zh: "顶栏常驻入口。", en: "Keep the inbox in the top bar." },
        render: (context) => <LabWorkspace placement="topbar" context={context} />,
      },
    ],
  },
  {
    ...replay,
    id: "collage",
    referenceId: "original",
    title: { zh: "自由拼贴", en: "Free layout" },
    question: {
      zh: "对话和文档都能拖动。拖到标签栏合并，拖到右栏边缘分栏，拖到正文悬浮。每个分区都能单独添加和关闭。",
      en: "Drag a chat or document to a tab bar to merge, a side pane edge to split, or a page to float. Add or close views in each pane.",
    },
    variants: deskVariants(collage),
  },
  {
    ...replay,
    id: "work-log",
    title: { zh: "思考与工具", en: "Thinking & tools" },
    durationMs: (locale) => readingSamples[locale].schedule.durationMs,
    question: {
      zh: "左侧看工具和任务，右侧看进度。点 Worker 查看任务，点消息查看往来内容。",
      en: "Tools and tasks sit on the left, progress on the right. Open a worker for its task or a message for the exchange.",
    },
    variants: deskVariants((context) => (
      <WorkReplay context={context}>{collage(context)}</WorkReplay>
    )).filter((palette) => palette.baseTheme),
  },
];

function deskVariants(render: typeof collage): LabExperiment["variants"] {
  return [
    {
      id: "celadon",
      baseTheme: "grove",
      name: { zh: "青瓷", en: "Celadon" },
      hypothesis: {
        zh: "青灰色留给外框，正文接近白纸。界面使用 MiSans 字体。",
        en: "A pale jade frame around white paper. Set in MiSans.",
      },
      render,
    },
    {
      id: "nightfall",
      baseTheme: "dark",
      name: { zh: "夜航", en: "Nightfall" },
      hypothesis: {
        zh: "深蓝灰分隔面板，降低夜间对比。界面使用 MiSans 字体。",
        en: "Slate layers for reading at night. Set in MiSans.",
      },
      render,
    },
    {
      id: "original",
      name: { zh: "正式配色", en: "Original" },
      hypothesis: { zh: "用正式主题对照。", en: "Compare with the shipping themes." },
      render,
    },
  ];
}
