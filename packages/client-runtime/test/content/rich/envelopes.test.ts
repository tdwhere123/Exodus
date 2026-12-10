import {
  INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  deriveInitialViewPrimitiveState,
  findArtifactPreviewLocation,
  hasVerifiedExcerptNode,
  makeJumpSourceEnvelope,
  makeOpenArtifactEnvelope,
  makeResetStateEnvelope,
  makeRichViewCommandEnvelope,
  makeSetStateEnvelope,
  makeSubmitActionEnvelope,
  makeToggleStateEnvelope,
  routeRichViewAction,
  selectActiveArtifactPreview,
  selectRichViewById,
  selectRichViewStateValues,
  selectRichViewsForConversation,
  selectSubmitPayloadValues,
  selectTableDisplayRows,
  selectVisibleRichNodes,
  upsertRichViewInLocalState,
  type RichAnyView,
} from "@exodus/client-runtime/content";
import {
  RichActionId,
  RichComponentId,
  RichViewActionCommand,
  RichViewId,
  type RichButtonProps,
  type RichTableProps,
} from "@exodus/contracts/content";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { ProjectRelativePath } from "@exodus/contracts/source";
import { expect, it } from "vite-plus/test";

const cid = (id: string) => RichComponentId.make(id);

function makeSampleView(conversationId: string, viewId: string): RichAnyView {
  const tableProps: RichTableProps = {
    id: cid("table-1"),
    columns: [
      { key: "service", label: "Service", valueType: "text", sortable: true },
      { key: "latency", label: "Latency (ms)", valueType: "number", sortable: true },
    ],
    rows: [
      { rowId: "r-api", cells: { service: "api", latency: 42 } },
      { rowId: "r-worker", cells: { service: "worker", latency: 12 } },
      { rowId: "r-auth", cells: { service: "auth", latency: 19 } },
    ],
    filterKey: "tableFilter",
    sortKey: "tableSortCol",
    sortDirKey: "tableSortDir",
    defaultSort: { columnKey: "latency", direction: "desc" },
  };
  return {
    viewId: RichViewId.make(viewId),
    author: {
      kind: "bot",
      botId: BotId.make("bot-1"),
      originBindingId: BindingId.make("bind-1"),
    },
    conversationId: ConversationId.make(conversationId),
    roomId: null,
    workItemId: null,
    projectId: ProjectId.make("proj-1"),
    sourceVersion: EntityVersion.make(2),
    title: "Service Matrix",
    state: { tableFilter: "", tags: ["api"], notes: "initial" },
    nodes: [
      [
        "tabs",
        {
          id: cid("tabs-1"),
          bind: "activeTab",
          defaultTab: "overview",
          items: [
            { id: "overview", label: "Overview" },
            { id: "sources", label: "Sources" },
          ],
        },
        ["table", tableProps],
        [
          "stack",
          { id: cid("src-stack") },
          [
            "excerpt",
            {
              id: cid("ex-1"),
              sourceRef: { sourceId: SourceId.make("src-1"), revision: Revision.make(1) },
              author: { kind: "user" },
              snippet: "Latency regression observed.",
            },
          ],
          [
            "artifact",
            {
              id: cid("art-1"),
              sourceRef: { sourceId: SourceId.make("src-2"), revision: Revision.make(1) },
              previewMode: "diff",
              metadata: {
                resourceKind: "text",
                mimeType: "text/plain",
                byteSize: NonNegativeInt.make(42),
                location: {
                  kind: "project_relative",
                  projectId: ProjectId.make("proj-1"),
                  relativePath: ProjectRelativePath.make("README.md"),
                },
              },
            },
          ],
        ],
      ],
      [
        "field",
        { id: cid("f-notes"), name: "notes", label: "Notes", fieldType: "text", bind: "notes" },
      ],
      [
        "choice",
        {
          id: cid("ch-tags"),
          bind: "tags",
          mode: "multiple",
          options: [
            { optionId: "api", label: "API" },
            { optionId: "db", label: "DB" },
          ],
        },
      ],
      [
        "button",
        {
          id: cid("btn-save"),
          label: "Submit",
          action: ["@Submit", { include: ["tags", "notes"], actionKind: "submit" }],
        },
      ],
    ],
    referencedSources: [{ sourceId: SourceId.make("src-1"), revision: Revision.make(1) }],
    savedName: "Service Matrix Template",
    pinned: true,
    reusable: true,
    savedAt: IsoDateTime.make("2026-12-10T00:00:00.000Z"),
    status: "active",
    createdAt: IsoDateTime.make("2026-12-10T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-10T00:00:00.000Z"),
    deletedAt: null,
  };
}

it("routes @Set/@Toggle/@Reset locally with zero server roundtrips and drives table filtering/sorting", () => {
  const view = makeSampleView("conv-1", "view-1");
  let state = upsertRichViewInLocalState(INITIAL_RICH_CONTENT_LOCAL_UI_STATE, view);

  expect(selectRichViewById(state, view.viewId)?.viewId).toBe(view.viewId);
  expect(selectRichViewsForConversation(state, "conv-1")).toHaveLength(1);
  expect(selectVisibleRichNodes(view)).toHaveLength(4);
  expect(deriveInitialViewPrimitiveState(view).activeTab).toBe("overview");

  const tableNode = (view.nodes[0]![2] as ["table", RichTableProps])[1];
  // Default sort: latency desc -> api (42), auth (19), worker (12)
  expect(
    selectTableDisplayRows(tableNode, selectRichViewStateValues(state, view.viewId)).map(
      (r) => r.rowId,
    ),
  ).toEqual(["r-api", "r-auth", "r-worker"]);

  const setFilter = routeRichViewAction(
    state,
    makeSetStateEnvelope({
      viewId: view.viewId,
      componentId: cid("table-1"),
      key: "tableFilter",
      value: "work",
    }),
  );
  expect(setFilter.channel).toBe("local");
  expect(setFilter.rpcEnvelope).toBeNull();
  state = setFilter.nextState;
  expect(
    selectTableDisplayRows(tableNode, selectRichViewStateValues(state, view.viewId)).map(
      (r) => r.rowId,
    ),
  ).toEqual(["r-worker"]);

  const toggleTag = routeRichViewAction(
    state,
    makeToggleStateEnvelope({
      viewId: view.viewId,
      componentId: cid("ch-tags"),
      key: "tags",
      item: "db",
    }),
  );
  expect(toggleTag.channel).toBe("local");
  state = toggleTag.nextState;
  expect(selectRichViewStateValues(state, view.viewId).tags).toEqual(["api", "db"]);

  const resetAll = routeRichViewAction(
    state,
    makeResetStateEnvelope({ viewId: view.viewId, componentId: cid("btn-save") }),
  );
  expect(resetAll.channel).toBe("local");
  state = resetAll.nextState;
  expect(selectRichViewStateValues(state, view.viewId).tags).toEqual(["api"]);
  expect(selectRichViewStateValues(state, view.viewId).tableFilter).toBe("");
});

it("resolves artifact locations, excerpt verification, and wraps @Submit actions in command envelopes", () => {
  const view = makeSampleView("conv-1", "view-1");
  let state = upsertRichViewInLocalState(INITIAL_RICH_CONTENT_LOCAL_UI_STATE, view);

  const openRoute = routeRichViewAction(
    state,
    makeOpenArtifactEnvelope({
      viewId: view.viewId,
      componentId: cid("art-1"),
      sourceRef: { sourceId: SourceId.make("src-2"), revision: Revision.make(1) },
      previewMode: "diff",
    }),
  );
  expect(openRoute.channel).toBe("local");
  state = openRoute.nextState;
  const selection = selectActiveArtifactPreview(state)!;
  expect(findArtifactPreviewLocation(selection, view)).toEqual({
    projectId: ProjectId.make("proj-1"),
    relativePath: "README.md",
    previewMode: "diff",
  });
  expect(
    hasVerifiedExcerptNode(view, cid("ex-1"), {
      sourceId: SourceId.make("src-1"),
      revision: Revision.make(1),
    }),
  ).toBe(true);
  expect(
    routeRichViewAction(
      state,
      makeJumpSourceEnvelope({
        viewId: view.viewId,
        componentId: cid("ex-1"),
        sourceRef: { sourceId: SourceId.make("src-1"), revision: Revision.make(1) },
      }),
    ).channel,
  ).toBe("local");

  const btnProps = view.nodes[3]![1] as RichButtonProps;
  const submitValues = selectSubmitPayloadValues(
    view,
    btnProps,
    selectRichViewStateValues(state, view.viewId),
  );
  expect(submitValues).toEqual({ tags: ["api"], notes: "initial" });

  const serverEnvelope = makeSubmitActionEnvelope({
    actionId: RichActionId.make("act-1"),
    viewId: view.viewId,
    sourceVersion: view.sourceVersion,
    componentId: btnProps.id,
    actionKind: "submit",
    values: submitValues,
    include: ["tags", "notes"],
    conversationId: ConversationId.make("conv-2"),
  });
  const routed = routeRichViewAction(state, serverEnvelope);
  expect(routed.channel).toBe("server");
  const cmd = makeRichViewCommandEnvelope({ requestId: "req-1", envelope: serverEnvelope });
  expect(cmd.command).toBe(RichViewActionCommand);
  expect(cmd.payload.envelope.conversationId).toBe("conv-2");
});
