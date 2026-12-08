import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
} from "@exodus/contracts/protocol/identity";
import {
  RichActionId,
  RichComponentId,
  RichViewId,
  type RichViewRecord,
} from "@exodus/contracts/content";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Schema from "effect/Schema";

import {
  INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  applyRichViewLocalAction,
  selectActiveArtifactPreview,
  selectComponentLocalState,
  selectRichViewById,
  selectRichViewsForConversation,
  selectTableDisplayRows,
  selectVisibleRichComponents,
  upsertRichViewInLocalState,
} from "../../../src/content/rich/selectors.ts";
import {
  makeChoiceSubmitEnvelope,
  makeCollapseComponentEnvelope,
  makeContinueWithSelectionEnvelope,
  makeFilterTableEnvelope,
  makeFormSubmitEnvelope,
  makeOpenArtifactPreviewEnvelope,
  makeRichViewCommandEnvelope,
  makeSortTableEnvelope,
  makeZoomComponentEnvelope,
  routeRichViewAction,
} from "../../../src/content/rich/envelopes.ts";

const decodeSourceRef = Schema.decodeSync(SourceRevisionRef);

const timestamp = "2026-11-26T00:00:00.000Z";
const viewId = RichViewId.make("view-1");
const tableComponentId = RichComponentId.make("tbl-1");
const previewComponentId = RichComponentId.make("preview-1");
const choiceComponentId = RichComponentId.make("choice-1");
const formComponentId = RichComponentId.make("form-1");
const conversationId = ConversationId.make("conv-main");
const sourceRef = decodeSourceRef({
  sourceId: "src-report",
  revision: 2,
});

const tableComponent = {
  kind: "table" as const,
  componentId: tableComponentId,
  columns: [
    { key: "name", label: "Name", valueType: "text" as const, sortable: true, filterable: true },
    { key: "latency", label: "Latency", valueType: "number" as const, sortable: true },
    { key: "secret", label: "Internal", valueType: "text" as const, filterable: false },
  ],
  rows: [
    { rowId: "r1", cells: { name: "gamma", latency: 120, secret: "token-alpha" } },
    { rowId: "r2", cells: { name: "alpha", latency: 25, secret: "hidden-beta" } },
    { rowId: "r3", cells: { name: "beta", latency: 60, secret: "alpha-skip" } },
  ],
  defaultSort: { columnKey: "latency", direction: "asc" as const },
};

const sampleView: RichViewRecord = {
  viewId,
  author: {
    kind: "bot",
    botId: BotId.make("bot-1"),
    originBindingId: BindingId.make("bind-1"),
  },
  conversationId,
  roomId: null,
  workItemId: null,
  projectId: null,
  sourceVersion: EntityVersion.make(1),
  title: "Metrics Summary",
  components: [
    tableComponent,
    {
      kind: "degraded",
      componentId: RichComponentId.make("bad-1"),
      originalKind: "html_widget",
      reason: "unsupported_kind",
    },
    {
      kind: "artifact_preview",
      componentId: previewComponentId,
      title: "Report",
      sourceRef,
      previewMode: "diff",
      metadata: {
        resourceKind: "document" as const,
        mimeType: "text/markdown",
        byteSize: 1024,
        location: {
          kind: "project_relative" as const,
          projectId: ProjectId.make("proj-1"),
          relativePath: "report.md",
        },
      },
    },
  ],
  referencedSources: [sourceRef],
  status: "active",
  createdAt: timestamp,
  updatedAt: timestamp,
  deletedAt: null,
};

describe("Client runtime rich content local browsing and action envelopes", () => {
  it("keeps authored table rows without making a copy when nothing needs to be sorted or filtered", () => {
    const { defaultSort: _defaultSort, ...authored } = tableComponent;
    const table = { ...authored, rows: Object.freeze([...authored.rows]) };
    expect(selectTableDisplayRows(table)).toBe(table.rows);
    expect(selectTableDisplayRows(tableComponent).map((row) => row.rowId)).toEqual([
      "r2",
      "r3",
      "r1",
    ]);
    expect(tableComponent.rows.map((row) => row.rowId)).toEqual(["r1", "r2", "r3"]);
  });

  it("handles sort, filter, collapse, zoom, and artifact preview purely locally with 0 RPC or LLM calls", () => {
    let state = upsertRichViewInLocalState(INITIAL_RICH_CONTENT_LOCAL_UI_STATE, sampleView);
    expect(selectRichViewById(state, viewId)).toEqual(sampleView);
    expect(selectRichViewsForConversation(state, conversationId)).toEqual([sampleView]);
    expect(selectVisibleRichComponents(sampleView).map((c) => c.kind)).toEqual([
      "table",
      "degraded",
      "artifact_preview",
    ]);

    expect(selectTableDisplayRows(tableComponent).map((row) => row.rowId)).toEqual([
      "r2",
      "r3",
      "r1",
    ]);

    const sortAction = makeSortTableEnvelope({
      viewId,
      componentId: tableComponentId,
      columnKey: "latency",
      direction: "desc",
    });
    const directSorted = applyRichViewLocalAction(state, sortAction);
    const sortRoute = routeRichViewAction(state, sortAction);
    expect(sortRoute.channel).toBe("local");
    expect(sortRoute.rpcEnvelope).toBeNull();
    expect(sortRoute.nextState).toEqual(directSorted);
    state = sortRoute.nextState;

    const filterRoute = routeRichViewAction(
      state,
      makeFilterTableEnvelope({ viewId, componentId: tableComponentId, query: "alpha" }),
    );
    expect(filterRoute.channel).toBe("local");
    expect(filterRoute.rpcEnvelope).toBeNull();
    state = filterRoute.nextState;

    expect(
      selectTableDisplayRows(
        tableComponent,
        selectComponentLocalState(state, viewId, tableComponentId),
      ).map((row) => row.rowId),
    ).toEqual(["r2"]);

    const composerCwd = "/workspace/user-project";
    state = routeRichViewAction(
      state,
      makeCollapseComponentEnvelope({ viewId, componentId: tableComponentId, collapsed: true }),
    ).nextState;
    state = routeRichViewAction(
      state,
      makeZoomComponentEnvelope({ viewId, componentId: tableComponentId, zoomLevel: 1.5 }),
    ).nextState;
    const previewRoute = routeRichViewAction(
      state,
      makeOpenArtifactPreviewEnvelope({
        viewId,
        componentId: previewComponentId,
        sourceRef,
        previewMode: "diff",
      }),
    );
    expect(previewRoute.channel).toBe("local");
    expect(previewRoute.rpcEnvelope).toBeNull();
    state = previewRoute.nextState;

    expect(selectComponentLocalState(state, viewId, tableComponentId)).toMatchObject({
      collapsed: true,
      zoomLevel: 1.5,
    });
    expect(selectActiveArtifactPreview(state)).toEqual({
      viewId,
      componentId: previewComponentId,
      sourceRef,
      previewMode: "diff",
    });
    expect(composerCwd).toBe("/workspace/user-project");
  });

  it("constructs and routes server envelopes carrying actionId and sourceVersion without mutating local UI state", () => {
    const baseState = upsertRichViewInLocalState(INITIAL_RICH_CONTENT_LOCAL_UI_STATE, sampleView);

    const choiceEnv = makeChoiceSubmitEnvelope({
      actionId: RichActionId.make("act-choice-1"),
      viewId,
      sourceVersion: EntityVersion.make(1),
      componentId: choiceComponentId,
      selectedOptionIds: ["opt-a"],
    });
    const choiceRoute = routeRichViewAction(baseState, choiceEnv);
    expect(choiceRoute.channel).toBe("server");
    expect(choiceRoute.nextState).toBe(baseState);
    expect(choiceRoute.rpcEnvelope).toEqual(choiceEnv);

    const continueEnv = makeContinueWithSelectionEnvelope({
      actionId: RichActionId.make("act-continue-1"),
      viewId,
      sourceVersion: EntityVersion.make(1),
      componentId: choiceComponentId,
      selectedOptionIds: ["opt-a"],
      note: "proceed with staged rollout",
    });
    expect(continueEnv.actionKind).toBe("continue_with_selection");
    if (continueEnv.actionKind === "continue_with_selection") {
      expect(continueEnv.payload.note).toBe("proceed with staged rollout");
    }

    const formEnv = makeFormSubmitEnvelope({
      actionId: RichActionId.make("act-form-1"),
      viewId,
      sourceVersion: EntityVersion.make(1),
      componentId: formComponentId,
      values: { workers: 4, strict: true, branchName: "main" },
    });
    expect(routeRichViewAction(baseState, formEnv)).toEqual({
      channel: "server",
      nextState: baseState,
      rpcEnvelope: formEnv,
    });

    const commandEnvelope = routeRichViewAction(baseState, choiceEnv);
    expect(commandEnvelope.rpcEnvelope).not.toBeNull();
    if (commandEnvelope.rpcEnvelope !== null) {
      const wrapped = makeRichViewCommandEnvelope({
        requestId: "req-rich-view-1",
        envelope: commandEnvelope.rpcEnvelope,
      });
      expect(wrapped.command).toBe("rich_view.action");
      expect("expectedVersion" in wrapped).toBe(false);
      expect(wrapped.payload.envelope.sourceVersion).toBe(1);
    }

    const withInitialSort = routeRichViewAction(
      baseState,
      makeSortTableEnvelope({
        viewId,
        componentId: tableComponentId,
        columnKey: "name",
        direction: "asc",
      }),
    ).nextState;
    const afterInvalidLocal = applyRichViewLocalAction(withInitialSort, {
      channel: "local",
      actionKind: "zoom",
      viewId,
      componentId: tableComponentId,
      zoomLevel: 99,
    } as never);
    expect(afterInvalidLocal).toBe(withInitialSort);
  });
});
