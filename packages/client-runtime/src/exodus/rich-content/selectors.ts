import type {
  RichArtifactPreviewMode,
  RichComponentId,
  RichReplayedView,
  RichTableColumn,
  RichTableComponent,
  RichTableRow,
  RichUiComponent,
  RichViewId,
  RichViewLocalActionEnvelope,
  RichViewRecord,
  SourceRevisionRef,
} from "@exodus/contracts/exodus";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export type RichAnyView = RichViewRecord | RichReplayedView;

export interface RichTableLocalState {
  readonly sortColumnKey: string | null;
  readonly sortDirection: "asc" | "desc" | "none";
  readonly filterQuery: string;
  readonly filterColumnKey: string | null;
}

export interface RichComponentLocalState {
  readonly collapsed: boolean;
  readonly zoomLevel: number;
  readonly table: RichTableLocalState | null;
}

export interface RichViewLocalState {
  readonly byComponentId: Readonly<Record<string, RichComponentLocalState>>;
}

export interface RichArtifactPreviewSelection {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly sourceRef: SourceRevisionRef;
  readonly previewMode: RichArtifactPreviewMode;
}

export interface RichContentLocalUiState {
  readonly viewsById: Readonly<Record<string, RichAnyView>>;
  readonly viewUiById: Readonly<Record<string, RichViewLocalState>>;
  readonly activeArtifactPreview: RichArtifactPreviewSelection | null;
}

const decodeLocalEnvelopeResult = Schema.decodeUnknownResult(
  Schema.Union([
    Schema.Struct({
      channel: Schema.Literal("local"),
      actionKind: Schema.Literal("sort"),
      viewId: Schema.String,
      componentId: Schema.String,
      columnKey: Schema.String,
      direction: Schema.Literals(["asc", "desc", "none"]),
    }),
    Schema.Struct({
      channel: Schema.Literal("local"),
      actionKind: Schema.Literal("filter"),
      viewId: Schema.String,
      componentId: Schema.String,
      query: Schema.String,
      columnKey: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({
      channel: Schema.Literal("local"),
      actionKind: Schema.Literal("collapse"),
      viewId: Schema.String,
      componentId: Schema.String,
      collapsed: Schema.Boolean,
    }),
    Schema.Struct({
      channel: Schema.Literal("local"),
      actionKind: Schema.Literal("zoom"),
      viewId: Schema.String,
      componentId: Schema.String,
      zoomLevel: Schema.Finite,
    }),
    Schema.Struct({
      channel: Schema.Literal("local"),
      actionKind: Schema.Literal("open_artifact_preview"),
      viewId: Schema.String,
      componentId: Schema.String,
      sourceRef: Schema.Struct({
        sourceId: Schema.String,
        revision: Schema.Number,
      }),
      previewMode: Schema.Literals(["file", "diff", "table"]),
    }),
  ]),
);

const DEFAULT_COMPONENT_UI_STATE: RichComponentLocalState = {
  collapsed: false,
  zoomLevel: 1,
  table: null,
};

const DEFAULT_TABLE_UI_STATE: RichTableLocalState = {
  sortColumnKey: null,
  sortDirection: "none",
  filterQuery: "",
  filterColumnKey: null,
};

export const INITIAL_RICH_CONTENT_LOCAL_UI_STATE: RichContentLocalUiState = {
  viewsById: {},
  viewUiById: {},
  activeArtifactPreview: null,
};

export function upsertRichViewInLocalState(
  state: RichContentLocalUiState,
  view: RichAnyView,
): RichContentLocalUiState {
  return {
    ...state,
    viewsById: {
      ...state.viewsById,
      [view.viewId]: view,
    },
  };
}

export function selectRichViewById(
  state: RichContentLocalUiState,
  viewId: RichViewId,
): RichAnyView | null {
  return state.viewsById[viewId] ?? null;
}

export function selectRichViewsForConversation(
  state: RichContentLocalUiState,
  conversationId: string,
): ReadonlyArray<RichAnyView> {
  return Object.values(state.viewsById)
    .filter((view) => view.conversationId === conversationId && view.status !== "deleted")
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.viewId.localeCompare(right.viewId),
    );
}

export function selectVisibleRichComponents(view: RichAnyView): ReadonlyArray<RichUiComponent> {
  return view.components;
}

export function selectComponentLocalState(
  state: RichContentLocalUiState,
  viewId: RichViewId,
  componentId: RichComponentId,
): RichComponentLocalState {
  return state.viewUiById[viewId]?.byComponentId[componentId] ?? DEFAULT_COMPONENT_UI_STATE;
}

export function selectActiveArtifactPreview(
  state: RichContentLocalUiState,
): RichArtifactPreviewSelection | null {
  return state.activeArtifactPreview;
}

function updateComponentLocalState(
  state: RichContentLocalUiState,
  viewId: string,
  componentId: string,
  updater: (previous: RichComponentLocalState) => RichComponentLocalState,
): RichContentLocalUiState {
  const previousViewUi = state.viewUiById[viewId] ?? { byComponentId: {} };
  const previousComponentUi =
    previousViewUi.byComponentId[componentId] ?? DEFAULT_COMPONENT_UI_STATE;
  const nextComponentUi = updater(previousComponentUi);

  return {
    ...state,
    viewUiById: {
      ...state.viewUiById,
      [viewId]: {
        byComponentId: {
          ...previousViewUi.byComponentId,
          [componentId]: nextComponentUi,
        },
      },
    },
  };
}

export function applyRichViewLocalAction(
  state: RichContentLocalUiState,
  envelope: RichViewLocalActionEnvelope,
): RichContentLocalUiState {
  const checked = decodeLocalEnvelopeResult(envelope);
  if (Result.isFailure(checked)) {
    return state;
  }

  switch (envelope.actionKind) {
    case "sort":
      return updateComponentLocalState(state, envelope.viewId, envelope.componentId, (prev) => ({
        ...prev,
        table: {
          ...(prev.table ?? DEFAULT_TABLE_UI_STATE),
          sortColumnKey: envelope.direction === "none" ? null : envelope.columnKey,
          sortDirection: envelope.direction,
        },
      }));
    case "filter":
      return updateComponentLocalState(state, envelope.viewId, envelope.componentId, (prev) => ({
        ...prev,
        table: {
          ...(prev.table ?? DEFAULT_TABLE_UI_STATE),
          filterQuery: envelope.query,
          filterColumnKey: envelope.columnKey ?? null,
        },
      }));
    case "collapse":
      return updateComponentLocalState(state, envelope.viewId, envelope.componentId, (prev) => ({
        ...prev,
        collapsed: envelope.collapsed,
      }));
    case "zoom":
      return updateComponentLocalState(state, envelope.viewId, envelope.componentId, (prev) => ({
        ...prev,
        zoomLevel: envelope.zoomLevel,
      }));
    case "open_artifact_preview":
      return {
        ...state,
        activeArtifactPreview: {
          viewId: envelope.viewId,
          componentId: envelope.componentId,
          sourceRef: envelope.sourceRef,
          previewMode: envelope.previewMode,
        },
      };
  }
}

function formatCellSearchValue(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value).toLowerCase();
}

function compareCellValues(
  left: string | number | boolean | null | undefined,
  right: string | number | boolean | null | undefined,
  valueType: RichTableColumn["valueType"],
): number {
  const leftMissing = left === null || left === undefined;
  const rightMissing = right === null || right === undefined;
  if (leftMissing && rightMissing) return 0;
  if (leftMissing) return 1;
  if (rightMissing) return -1;

  if (valueType === "number" || (typeof left === "number" && typeof right === "number")) {
    const lNum = typeof left === "number" ? left : Number(left);
    const rNum = typeof right === "number" ? right : Number(right);
    if (!Number.isNaN(lNum) && !Number.isNaN(rNum)) {
      return lNum - rNum;
    }
  }

  if (typeof left === "boolean" && typeof right === "boolean") {
    return Number(left) - Number(right);
  }

  return String(left).localeCompare(String(right));
}

export function selectTableDisplayRows(
  table: RichTableComponent,
  localState?: RichComponentLocalState | null,
): ReadonlyArray<RichTableRow> {
  const tableState = localState?.table ?? null;
  const normalizedQuery = tableState?.filterQuery.trim().toLowerCase() ?? "";

  const filterColumns =
    tableState?.filterColumnKey != null
      ? table.columns.filter(
          (col) => col.key === tableState.filterColumnKey && col.filterable !== false,
        )
      : table.columns.filter((col) => col.filterable !== false);

  const filtered =
    normalizedQuery.length === 0
      ? [...table.rows]
      : table.rows.filter((row) =>
          filterColumns.some((col) =>
            formatCellSearchValue(row.cells[col.key]).includes(normalizedQuery),
          ),
        );

  const sortColumnKey =
    tableState !== null &&
    (tableState.sortDirection !== "none" || tableState.sortColumnKey !== null)
      ? tableState.sortColumnKey
      : (table.defaultSort?.columnKey ?? null);
  const sortDirection =
    tableState !== null &&
    (tableState.sortDirection !== "none" || tableState.sortColumnKey !== null)
      ? tableState.sortDirection
      : (table.defaultSort?.direction ?? "none");

  if (sortColumnKey === null || sortDirection === "none") {
    return filtered;
  }

  const sortColumn = table.columns.find((col) => col.key === sortColumnKey);
  if (sortColumn === undefined || sortColumn.sortable === false) {
    return filtered;
  }

  const multiplier = sortDirection === "desc" ? -1 : 1;
  return [...filtered].sort((left, right) => {
    const cmp = compareCellValues(
      left.cells[sortColumn.key],
      right.cells[sortColumn.key],
      sortColumn.valueType,
    );
    if (cmp !== 0) {
      return cmp * multiplier;
    }
    return (left.rowId ?? "").localeCompare(right.rowId ?? "");
  });
}
