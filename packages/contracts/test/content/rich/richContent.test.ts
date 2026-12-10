import { expect, it } from "@effect/vitest";
import {
  RICH_UI_COMPONENT_KINDS,
  RICH_UI_CONTAINER_KINDS,
  RICH_UI_VIEW_MAX_BYTES,
  RICH_UI_VIEW_MAX_DEPTH,
  RICH_UI_VIEW_MAX_NODES,
  RichActionId,
  RichComponentId,
  RichContentListSavedRequest,
  RichContentReuseRequest,
  RichContentSaveRequest,
  RichContentSaveResponse,
  RichUiNode,
  RichViewActionCommand,
  RichViewActionEnvelope,
  RichViewId,
  RichViewRecord,
  type RichArtifactNode,
  type RichButtonNode,
  type RichChartNode,
  type RichChoiceNode,
  type RichExcerptNode,
  type RichFieldNode,
  type RichGridNode,
  type RichMetricNode,
  type RichStackNode,
  type RichStepsNode,
  type RichTableNode,
  type RichTabsNode,
} from "@exodus/contracts/content";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  IsoDateTime,
  ProjectId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const cid = (id: string) => RichComponentId.make(id);
const decodeNodeResult = Schema.decodeResult(RichUiNode);
const decodeViewRecordSync = Schema.decodeSync(RichViewRecord);
const decodeActionEnvelopeSync = Schema.decodeSync(RichViewActionEnvelope);
const decodeSaveReqResult = Schema.decodeResult(RichContentSaveRequest);
const decodeListSavedReqResult = Schema.decodeResult(RichContentListSavedRequest);
const decodeReuseReqResult = Schema.decodeResult(RichContentReuseRequest);
const decodeSaveResResult = Schema.decodeResult(RichContentSaveResponse);

const tableNode: RichTableNode = [
  "table",
  {
    id: cid("tbl-1"),
    title: "Latency",
    columns: [
      { key: "service", label: "Service", valueType: "text", sortable: true },
      { key: "p95", label: "p95 (ms)", valueType: "number", align: "right", sortable: true },
    ],
    rows: [
      { rowId: "r-1", cells: { service: "gateway", p95: 42 } },
      { rowId: "r-2", cells: { service: "worker", p95: 18 } },
    ],
    filterKey: "q",
    sortKey: "sortCol",
    sortDirKey: "sortDir",
  },
];

const chartNode: RichChartNode = [
  "chart",
  {
    id: cid("ch-1"),
    chartType: "line",
    labels: ["10:00", "10:05"],
    series: [{ name: "p95", values: [42, 38] }],
    unit: "ms",
  },
];

const metricNode: RichMetricNode = [
  "metric",
  {
    id: cid("m-1"),
    label: "Throughput",
    value: 1200,
    unit: "rps",
    delta: "+12%",
    trend: "up",
    ratio: 0.82,
  },
];

const stepsNode: RichStepsNode = [
  "steps",
  {
    id: cid("st-1"),
    steps: [
      { title: "Build", status: "done" },
      { title: "Deploy", status: "active" },
    ],
  },
];

const excerptNode: RichExcerptNode = [
  "excerpt",
  {
    id: cid("ex-1"),
    sourceRef: { sourceId: SourceId.make("src-1"), revision: Revision.make(1) },
    author: { kind: "user" },
    snippet: "Verify deployment window.",
    range: { startLine: 10, endLine: 14 },
  },
];

const artifactNode: RichArtifactNode = [
  "artifact",
  {
    id: cid("art-1"),
    sourceRef: { sourceId: SourceId.make("src-2"), revision: Revision.make(1) },
    title: "Release notes",
    previewMode: "file",
  },
];

const fieldNode: RichFieldNode = [
  "field",
  {
    id: cid("f-1"),
    name: "notes",
    label: "Notes",
    fieldType: "text",
    bind: "notes",
    required: true,
  },
];

const choiceNode: RichChoiceNode = [
  "choice",
  {
    id: cid("c-1"),
    bind: "target",
    mode: "single",
    layout: "compare",
    options: [
      { optionId: "canary", label: "Canary", recommended: true, points: ["Low risk"] },
      { optionId: "bluegreen", label: "Blue/Green", points: ["Zero downtime"] },
    ],
  },
];

const resetBtnNode: RichButtonNode = [
  "button",
  { id: cid("btn-reset"), label: "Reset", variant: "ghost", action: ["@Reset"] },
];

const submitBtnNode: RichButtonNode = [
  "button",
  {
    id: cid("btn-submit"),
    label: "Apply",
    variant: "primary",
    action: ["@Submit", { include: ["target", "notes"], actionKind: "continue" }],
  },
];

it("supports the 16-primitive Tuple-JSON AST and persisted view records with state & saved metadata", () => {
  expect(RICH_UI_COMPONENT_KINDS).toHaveLength(16);
  expect(RICH_UI_CONTAINER_KINDS).toEqual(["stack", "grid", "card", "tabs"]);
  expect(RICH_UI_VIEW_MAX_BYTES).toBe(262_144);
  expect(RICH_UI_VIEW_MAX_NODES).toBe(128);
  expect(RICH_UI_VIEW_MAX_DEPTH).toBe(10);

  const grid: RichGridNode = [
    "grid",
    { id: cid("g-1"), cols: 2, gap: "sm" },
    metricNode,
    ["badge", { id: cid("b-1"), label: "Healthy", tone: "success" }],
  ];
  const tabs: RichTabsNode = [
    "tabs",
    {
      id: cid("tabs-1"),
      bind: "activeTab",
      defaultTab: "metrics",
      items: [
        { id: "metrics", label: "Metrics" },
        { id: "sources", label: "Sources" },
      ],
    },
    tableNode,
    ["card", { id: cid("card-1") }, excerptNode, artifactNode],
  ];
  const root: RichStackNode = [
    "stack",
    { id: cid("root"), dir: "v", gap: "md" },
    ["text", { id: cid("txt-1"), text: "Deployment readiness", variant: "title" }],
    ["divider", { id: cid("div-1"), label: "Telemetry" }],
    grid,
    chartNode,
    stepsNode,
    tabs,
    choiceNode,
    fieldNode,
    ["stack", { id: cid("actions"), dir: "h" }, resetBtnNode, submitBtnNode],
  ];

  expect(Result.isSuccess(decodeNodeResult(root))).toBe(true);

  const view = decodeViewRecordSync({
    viewId: RichViewId.make("view-1"),
    author: {
      kind: "bot",
      botId: BotId.make("bot-1"),
      originBindingId: BindingId.make("bind-1"),
    },
    conversationId: ConversationId.make("conv-1"),
    roomId: null,
    workItemId: null,
    projectId: ProjectId.make("proj-1"),
    sourceVersion: EntityVersion.make(1),
    title: "Readiness",
    state: { activeTab: "metrics", q: "", target: "canary", notes: "Ready" },
    nodes: [root],
    referencedSources: [
      { sourceId: SourceId.make("src-1"), revision: Revision.make(1) },
      { sourceId: SourceId.make("src-2"), revision: Revision.make(1) },
    ],
    savedName: "Release Checklist",
    pinned: true,
    reusable: true,
    savedAt: IsoDateTime.make("2026-12-10T00:00:00.000Z"),
    status: "active",
    createdAt: IsoDateTime.make("2026-12-10T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-10T00:00:00.000Z"),
    deletedAt: null,
  });
  expect(view.pinned).toBe(true);
  expect(view.reusable).toBe(true);
  expect(view.savedName).toBe("Release Checklist");
});

it("decodes local, server action, and saved/pin/reuse wire contracts strictly", () => {
  const localSet = decodeActionEnvelopeSync({
    channel: "local",
    actionKind: "@Set",
    viewId: RichViewId.make("view-1"),
    componentId: cid("tbl-1"),
    key: "sortCol",
    value: "p95",
  });
  expect(localSet.channel).toBe("local");

  const localOpen = decodeActionEnvelopeSync({
    channel: "local",
    actionKind: "@OpenArtifact",
    viewId: RichViewId.make("view-1"),
    componentId: cid("art-1"),
    sourceRef: { sourceId: SourceId.make("src-2"), revision: Revision.make(1) },
    previewMode: "diff",
  });
  expect(localOpen.channel).toBe("local");

  const serverSubmit = decodeActionEnvelopeSync({
    channel: "server",
    actionId: RichActionId.make("act-1"),
    viewId: RichViewId.make("view-1"),
    sourceVersion: EntityVersion.make(1),
    componentId: cid("btn-submit"),
    actionKind: "continue",
    payload: {
      values: { target: "canary", notes: "Ship it" },
      include: ["target", "notes"],
    },
    conversationId: ConversationId.make("conv-2"),
  });
  expect(serverSubmit.channel).toBe("server");
  expect(RichViewActionCommand).toBe("rich_view.action");

  expect(
    Result.isSuccess(
      decodeSaveReqResult({
        viewId: RichViewId.make("view-1"),
        savedName: "Checklist",
        pinned: true,
        reusable: true,
      }),
    ),
  ).toBe(true);
  expect(
    Result.isSuccess(
      decodeListSavedReqResult({
        conversationId: ConversationId.make("conv-2"),
        scope: "reusable",
        pinnedOnly: false,
      }),
    ),
  ).toBe(true);
  expect(
    Result.isSuccess(
      decodeReuseReqResult({
        sourceViewId: RichViewId.make("view-1"),
        conversationId: ConversationId.make("conv-2"),
      }),
    ),
  ).toBe(true);
  expect(
    Result.isSuccess(
      decodeSaveResResult({
        kind: "rejected",
        viewId: RichViewId.make("view-1"),
        reason: "cross_conversation_denied",
      }),
    ),
  ).toBe(true);
});
