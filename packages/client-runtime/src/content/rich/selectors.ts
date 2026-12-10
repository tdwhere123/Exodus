import {
  RICH_UI_CONTAINER_KINDS,
  RichViewLocalActionEnvelope,
  type RichArtifactNode,
  type RichArtifactPreviewMode,
  type RichButtonProps,
  type RichComponentId,
  type RichPrimitiveStateValue,
  type RichReplayedView,
  type RichTableColumn,
  type RichTableProps,
  type RichTableRow,
  type RichUiNode,
  type RichViewId,
  type RichViewRecord,
} from "@exodus/contracts/content";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export type RichAnyView = RichViewRecord | RichReplayedView;

export interface RichArtifactPreviewSelection {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly sourceRef: SourceRevisionRef;
  readonly previewMode: RichArtifactPreviewMode;
}

export interface RichViewLocalState {
  readonly values: Readonly<Record<string, RichPrimitiveStateValue>>;
  readonly initialValues: Readonly<Record<string, RichPrimitiveStateValue>>;
}

export interface RichContentLocalUiState {
  readonly viewsById: Readonly<Record<string, RichAnyView>>;
  readonly viewUiById: Readonly<Record<string, RichViewLocalState>>;
  readonly activeArtifactPreview: RichArtifactPreviewSelection | null;
}

const decodeLocalEnvelopeResult = Schema.decodeUnknownResult(RichViewLocalActionEnvelope);
const CONTAINER_SET: ReadonlySet<string> = new Set<string>(RICH_UI_CONTAINER_KINDS);

export const INITIAL_RICH_CONTENT_LOCAL_UI_STATE: RichContentLocalUiState = {
  viewsById: {},
  viewUiById: {},
  activeArtifactPreview: null,
};

function isRichContainerNode(node: RichUiNode): boolean {
  return CONTAINER_SET.has(node[0]);
}

export function collectRichUiNodes(
  nodes: ReadonlyArray<RichUiNode>,
  out: Array<RichUiNode> = [],
): ReadonlyArray<RichUiNode> {
  for (const node of nodes) {
    out.push(node);
    if (isRichContainerNode(node)) {
      collectRichUiNodes(node.slice(2) as ReadonlyArray<RichUiNode>, out);
    }
  }
  return out;
}

export function findRichUiNodeById(
  nodes: ReadonlyArray<RichUiNode>,
  componentId: string,
): RichUiNode | undefined {
  for (const node of nodes) {
    if (node[1].id === componentId) return node;
    if (isRichContainerNode(node)) {
      const match = findRichUiNodeById(node.slice(2) as ReadonlyArray<RichUiNode>, componentId);
      if (match !== undefined) return match;
    }
  }
  return undefined;
}

export function selectVisibleRichNodes(view: RichAnyView): ReadonlyArray<RichUiNode> {
  return view.nodes;
}

export interface RichArtifactProjectLocation {
  readonly projectId: ProjectId;
  readonly relativePath: string;
  readonly previewMode: RichArtifactPreviewMode;
}

export function findArtifactPreviewLocation(
  selection: RichArtifactPreviewSelection,
  view: RichAnyView,
): RichArtifactProjectLocation | null {
  for (const node of collectRichUiNodes(view.nodes)) {
    if (
      node[0] === "artifact" &&
      node[1].id === selection.componentId &&
      node[1].sourceRef.sourceId === selection.sourceRef.sourceId &&
      node[1].sourceRef.revision === selection.sourceRef.revision &&
      (node[1].previewMode ?? "file") === selection.previewMode
    ) {
      const metadata = (node as RichArtifactNode)[1].metadata;
      if (metadata?.location.kind === "project_relative") {
        return {
          projectId: metadata.location.projectId,
          relativePath: metadata.location.relativePath,
          previewMode: selection.previewMode,
        };
      }
    }
  }
  return null;
}

export function hasVerifiedExcerptNode(
  view: RichAnyView,
  componentId: RichComponentId,
  sourceRef: SourceRevisionRef,
): boolean {
  return collectRichUiNodes(view.nodes).some(
    (node) =>
      node[0] === "excerpt" &&
      node[1].id === componentId &&
      node[1].sourceRef.sourceId === sourceRef.sourceId &&
      node[1].sourceRef.revision === sourceRef.revision,
  );
}

export function deriveInitialViewPrimitiveState(
  view: Pick<RichAnyView, "state" | "nodes">,
): Readonly<Record<string, RichPrimitiveStateValue>> {
  const initial: Record<string, RichPrimitiveStateValue> = { ...view.state };
  for (const node of collectRichUiNodes(view.nodes)) {
    if (node[0] === "tabs") {
      const { bind, defaultTab, items } = node[1];
      const key = bind ?? `__tabs_${node[1].id}`;
      if (initial[key] === undefined) {
        const fallback = defaultTab ?? items[0]?.id ?? null;
        if (fallback !== null) initial[key] = fallback;
      }
    } else if (node[0] === "field") {
      const { bind, defaultValue, fieldType } = node[1];
      if (initial[bind] === undefined) {
        if (defaultValue !== undefined) {
          initial[bind] = defaultValue;
        } else if (fieldType === "checkbox" || fieldType === "toggle") {
          initial[bind] = false;
        } else if (fieldType === "select" && node[1].options?.[0] !== undefined) {
          initial[bind] = node[1].options[0].value;
        } else if (fieldType === "range" && node[1].min !== undefined) {
          initial[bind] = node[1].min;
        }
      }
    } else if (node[0] === "choice") {
      const { bind, mode } = node[1];
      if (initial[bind] === undefined) {
        initial[bind] = mode === "multiple" ? [] : null;
      }
    }
  }
  return initial;
}

export function upsertRichViewInLocalState(
  state: RichContentLocalUiState,
  view: RichAnyView,
): RichContentLocalUiState {
  const initialValues = deriveInitialViewPrimitiveState(view);
  const previous = state.viewUiById[view.viewId];
  return {
    ...state,
    viewsById: {
      ...state.viewsById,
      [view.viewId]: view,
    },
    viewUiById: {
      ...state.viewUiById,
      [view.viewId]: {
        initialValues,
        values: previous ? { ...initialValues, ...previous.values } : initialValues,
      },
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

export function selectRichViewStateValues(
  state: RichContentLocalUiState,
  viewId: RichViewId,
): Readonly<Record<string, RichPrimitiveStateValue>> {
  const entry = state.viewUiById[viewId];
  if (entry !== undefined) return entry.values;
  const view = state.viewsById[viewId];
  return view ? deriveInitialViewPrimitiveState(view) : {};
}

export function selectActiveArtifactPreview(
  state: RichContentLocalUiState,
): RichArtifactPreviewSelection | null {
  return state.activeArtifactPreview;
}

function reduceViewStateMap(
  values: Readonly<Record<string, RichPrimitiveStateValue>>,
  initialValues: Readonly<Record<string, RichPrimitiveStateValue>>,
  action:
    | { readonly actionKind: "@Set"; readonly key: string; readonly value: RichPrimitiveStateValue }
    | { readonly actionKind: "@Toggle"; readonly key: string; readonly item?: string | undefined }
    | { readonly actionKind: "@Reset"; readonly key?: string | undefined },
): Readonly<Record<string, RichPrimitiveStateValue>> {
  switch (action.actionKind) {
    case "@Set":
      return { ...values, [action.key]: action.value };
    case "@Toggle": {
      const current = values[action.key];
      if (action.item === undefined) {
        return { ...values, [action.key]: !current };
      }
      const list = Array.isArray(current) ? current : [];
      const exists = list.includes(action.item);
      return {
        ...values,
        [action.key]: exists
          ? list.filter((entry) => entry !== action.item)
          : [...list, action.item],
      };
    }
    case "@Reset": {
      if (action.key === undefined) {
        return { ...initialValues };
      }
      const next = { ...values };
      if (action.key in initialValues) {
        next[action.key] = initialValues[action.key]!;
      } else {
        delete next[action.key];
      }
      return next;
    }
  }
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
    case "@Set":
    case "@Toggle":
    case "@Reset": {
      const existingView = state.viewsById[envelope.viewId];
      const fallbackInitial = existingView ? deriveInitialViewPrimitiveState(existingView) : {};
      const currentUi = state.viewUiById[envelope.viewId] ?? {
        initialValues: fallbackInitial,
        values: fallbackInitial,
      };
      return {
        ...state,
        viewUiById: {
          ...state.viewUiById,
          [envelope.viewId]: {
            initialValues: currentUi.initialValues,
            values: reduceViewStateMap(currentUi.values, currentUi.initialValues, envelope),
          },
        },
      };
    }
    case "@OpenArtifact":
      return {
        ...state,
        activeArtifactPreview: {
          viewId: envelope.viewId,
          componentId: envelope.componentId,
          sourceRef: envelope.sourceRef,
          previewMode: envelope.previewMode ?? "file",
        },
      };
    case "@JumpSource":
      return state;
  }
}

export function resolveTableStateKeys(
  table: Pick<RichTableProps, "id" | "filterKey" | "sortKey" | "sortDirKey">,
) {
  return {
    filterKey: table.filterKey ?? `__table_${table.id}_filter`,
    sortKey: table.sortKey ?? `__table_${table.id}_sort`,
    sortDirKey: table.sortDirKey ?? `__table_${table.id}_sortDir`,
  } as const;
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
  table: RichTableProps,
  stateValues: Readonly<Record<string, RichPrimitiveStateValue>> = {},
): ReadonlyArray<RichTableRow> {
  const keys = resolveTableStateKeys(table);
  const rawFilter = stateValues[keys.filterKey];
  const normalizedQuery = typeof rawFilter === "string" ? rawFilter.trim().toLowerCase() : "";

  let filtered: RichTableRow[] | undefined;
  if (normalizedQuery.length > 0) {
    filtered = table.rows.filter((row) =>
      table.columns.some((col) =>
        formatCellSearchValue(row.cells[col.key]).includes(normalizedQuery),
      ),
    );
  }

  const stateSortCol = stateValues[keys.sortKey];
  const stateSortDir = stateValues[keys.sortDirKey];
  const sortColumnKey =
    typeof stateSortCol === "string" && stateSortCol.length > 0
      ? stateSortCol
      : (table.defaultSort?.columnKey ?? null);
  const sortDirection =
    stateSortDir === "asc" || stateSortDir === "desc" || stateSortDir === "none"
      ? stateSortDir
      : sortColumnKey !== null && stateSortCol !== undefined
        ? "asc"
        : (table.defaultSort?.direction ?? "none");

  if (sortColumnKey === null || sortDirection === "none") {
    return filtered ?? table.rows;
  }

  const sortColumn = table.columns.find((col) => col.key === sortColumnKey);
  if (sortColumn === undefined || sortColumn.sortable === false) {
    return filtered ?? table.rows;
  }

  const multiplier = sortDirection === "desc" ? -1 : 1;
  return (filtered ?? [...table.rows]).sort((left, right) => {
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

export function selectSubmitPayloadValues(
  view: Pick<RichAnyView, "state" | "nodes">,
  buttonProps: RichButtonProps,
  stateValues: Readonly<Record<string, RichPrimitiveStateValue>>,
): Readonly<Record<string, RichPrimitiveStateValue>> {
  const include = buttonProps.action[0] === "@Submit" ? buttonProps.action[1]?.include : undefined;
  const merged = { ...deriveInitialViewPrimitiveState(view), ...stateValues };
  if (include !== undefined) {
    const out: Record<string, RichPrimitiveStateValue> = {};
    for (const key of include) {
      if (key in merged) out[key] = merged[key]!;
    }
    return out;
  }
  const boundKeys = new Set<string>(Object.keys(view.state));
  for (const node of collectRichUiNodes(view.nodes)) {
    if (node[0] === "field" || node[0] === "choice") boundKeys.add(node[1].bind);
  }
  const out: Record<string, RichPrimitiveStateValue> = {};
  for (const key of boundKeys) {
    if (key in merged) out[key] = merged[key]!;
  }
  return out;
}
