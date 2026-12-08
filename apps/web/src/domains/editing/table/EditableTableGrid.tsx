import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { useGT } from "gt-react";
import { useRef, useState, type KeyboardEvent } from "react";

export interface TableCell {
  readonly row: number;
  readonly column: number;
}

type TableRows = readonly (readonly string[])[];

const WINDOW_ROW_THRESHOLD = 256;
const WINDOW_ROW_HEIGHT = 30;

function boundedCell(rows: TableRows, { row, column }: TableCell): TableCell {
  const nextRow = Math.max(0, Math.min(rows.length - 1, row));
  const lastColumn = (rows[nextRow]?.length ?? 1) - 1;
  return { row: nextRow, column: Math.max(0, Math.min(lastColumn, column)) };
}

function keyboardDestination(
  rows: TableRows,
  cell: TableCell,
  event: KeyboardEvent,
): TableCell | null {
  const { row, column } = cell;
  switch (event.key) {
    case "Tab":
      if (event.shiftKey) {
        if (column > 0) return { row, column: column - 1 };
        return row > 0 ? boundedCell(rows, { row: row - 1, column: Infinity }) : null;
      }
      if (column + 1 < (rows[row]?.length ?? 0)) return { row, column: column + 1 };
      return row + 1 < rows.length ? { row: row + 1, column: 0 } : null;
    case "ArrowLeft":
      return boundedCell(rows, { row, column: column - 1 });
    case "ArrowRight":
      return boundedCell(rows, { row, column: column + 1 });
    case "ArrowUp":
      return boundedCell(rows, { row: row - 1, column });
    case "ArrowDown":
      return boundedCell(rows, { row: row + 1, column });
    case "Home":
      return { row: event.ctrlKey || event.metaKey ? 0 : row, column: 0 };
    case "End":
      return boundedCell(rows, {
        row: event.ctrlKey || event.metaKey ? rows.length - 1 : row,
        column: Infinity,
      });
    default:
      return null;
  }
}

function sameCell(a: TableCell | null, b: TableCell) {
  return a?.row === b.row && a.column === b.column;
}

function EditableCellInput({
  value,
  label,
  column,
  readOnly,
  onFinish,
  onTab,
}: {
  readonly value: string;
  readonly label: string;
  readonly column: number;
  readonly readOnly: boolean;
  readonly onFinish: (value: string | null, restoreFocus: boolean) => void;
  readonly onTab: (event: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [draft, setDraft] = useState(value);
  const settled = useRef(false);
  function finish(value: string | null, restoreFocus: boolean) {
    if (settled.current) return;
    settled.current = true;
    onFinish(readOnly ? null : value, restoreFocus);
  }
  return (
    <input
      role="gridcell"
      aria-colindex={column + 1}
      aria-label={label}
      value={draft}
      autoFocus
      readOnly={readOnly}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => finish(draft, false)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(draft, true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          finish(null, true);
        } else if (event.key === "Tab") {
          onTab(event);
        }
      }}
    />
  );
}

export function EditableTableGrid({
  rows,
  editing,
  initialCell,
  readOnly,
  onEdit,
  onFinish,
}: {
  readonly rows: TableRows;
  readonly editing: TableCell | null;
  readonly initialCell: TableCell | null;
  readonly readOnly: boolean;
  readonly onEdit: (cell: TableCell | null) => void;
  readonly onFinish: (cell: TableCell, value: string) => void;
}) {
  const gt = useGT();
  const virtualized = rows.length > WINDOW_ROW_THRESHOLD;
  const list = useRef<LegendListRef>(null);
  const pendingFocus = useRef<TableCell | null>(null);
  const [focused, setFocused] = useState<TableCell>(initialCell ?? { row: 0, column: 0 });
  const anchor = boundedCell(rows, focused);
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const editingRow =
    editing !== null && rows[editing.row]?.[editing.column] !== undefined ? editing.row : null;

  function navigate(event: KeyboardEvent, from: TableCell) {
    if (!virtualized || readOnly) return;
    const target = keyboardDestination(rows, from, event);
    if (!target) return;
    event.preventDefault();
    if (sameCell(from, target)) return;
    const view = list.current?.getScrollableNode();
    const mounted = view?.querySelector<HTMLElement>(
      `[aria-rowindex="${target.row + 1}"] > div[aria-colindex="${target.column + 1}"]`,
    );
    if (mounted) {
      mounted.focus();
      return;
    }
    pendingFocus.current = target;
    void list.current?.scrollIndexIntoView({ index: target.row, animated: false });
  }

  function renderRow(row: readonly string[], rowIndex: number) {
    return (
      <div
        key={rowIndex}
        role="row"
        aria-rowindex={rowIndex + 1}
        style={virtualized ? { height: WINDOW_ROW_HEIGHT } : undefined}
      >
        {row.map((value, column) => {
          const cell = { row: rowIndex, column };
          const cellKey = `${rowIndex}:${column}`;
          return sameCell(editing, cell) ? (
            <EditableCellInput
              key={cellKey}
              value={value}
              label={gt("Row {row}, column {column}", { row: rowIndex + 1, column: column + 1 })}
              column={column}
              readOnly={readOnly}
              onFinish={(next, restoreFocus) => {
                if (virtualized && restoreFocus) pendingFocus.current = cell;
                if (next === null) onEdit(null);
                else onFinish(cell, next);
              }}
              onTab={(event) => navigate(event, cell)}
            />
          ) : (
            <div
              key={cellKey}
              role="gridcell"
              aria-colindex={column + 1}
              tabIndex={readOnly ? undefined : !virtualized || sameCell(anchor, cell) ? 0 : -1}
              ref={(node) => {
                if (node && sameCell(pendingFocus.current, cell)) {
                  pendingFocus.current = null;
                  node.focus();
                }
              }}
              onFocus={() => {
                if (virtualized)
                  setFocused((previous) => (sameCell(previous, cell) ? previous : cell));
              }}
              onDoubleClick={() => {
                if (!readOnly) onEdit(cell);
              }}
              onKeyDown={(event) => {
                if (virtualized && !readOnly && (event.key === "Enter" || event.key === "F2")) {
                  event.preventDefault();
                  onEdit(cell);
                  return;
                }
                navigate(event, cell);
              }}
            >
              {value}
            </div>
          );
        })}
      </div>
    );
  }
  const grid = {
    "data-slot": "table-structure-scroll",
    role: "grid",
    "aria-label": gt("Table"),
    "aria-rowcount": rows.length,
    "aria-colcount": columns,
  } as const;
  if (!virtualized) return <div {...grid}>{rows.map(renderRow)}</div>;

  return (
    <LegendList
      {...grid}
      ref={list}
      data={rows}
      data-windowed=""
      estimatedItemSize={WINDOW_ROW_HEIGHT}
      getFixedItemSize={() => WINDOW_ROW_HEIGHT}
      drawDistance={140}
      recycleItems={false}
      keyExtractor={(_, index) => String(index)}
      {...(initialCell !== null ? { initialScrollIndex: boundedCell(rows, initialCell).row } : {})}
      alwaysRender={{
        indices:
          editingRow !== null && editingRow !== anchor.row
            ? [anchor.row, editingRow]
            : [anchor.row],
      }}
      renderItem={({ item, index }) => renderRow(item, index)}
    />
  );
}
