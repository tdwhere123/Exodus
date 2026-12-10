import {
  INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  applyRichViewLocalAction,
  makeFilterTableEnvelope,
  makeSortTableEnvelope,
  selectComponentLocalState,
  selectTableDisplayRows,
  type RichComponentLocalState,
  type RichContentLocalUiState,
} from "@exodus/client-runtime/content";
import type {
  RichTableColumn,
  RichTableComponent,
  RichViewId,
  RichViewLocalActionEnvelope,
} from "@exodus/contracts/content";
import { T, useGT, useMessages, Var } from "gt-react";
import { useRef, useState } from "react";

import { cn } from "~/ui/cn";
import { CaretDown, CaretUp, CaretUpDown, MagnifyingGlass, X } from "~/ui/icons";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/ui/layout/table";
import { Button } from "~/ui/primitives/button";

import {
  formatTableCellText,
  nextTableSortDirection,
  resolveColumnAlignment,
} from "./richDisplayFormat";
import "../rich-content.css";

export interface RichTableCardProps {
  readonly component: RichTableComponent;
  readonly viewId: RichViewId;
  readonly localState?: RichComponentLocalState | undefined;
  readonly initialLocalState?: RichComponentLocalState | undefined;
  readonly onLocalAction?: ((envelope: RichViewLocalActionEnvelope) => void) | undefined;
  readonly className?: string | undefined;
}

function buildInitialTableUiState(
  viewId: RichViewId,
  component: RichTableComponent,
  initialLocalState?: RichComponentLocalState,
): RichContentLocalUiState {
  if (initialLocalState === undefined) return INITIAL_RICH_CONTENT_LOCAL_UI_STATE;
  return {
    ...INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
    viewUiById: {
      [viewId]: {
        byComponentId: {
          [component.componentId]: initialLocalState,
        },
      },
    },
  };
}

export function RichTableCard({
  component,
  viewId,
  localState,
  initialLocalState,
  onLocalAction,
  className,
}: RichTableCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const [internalUiState, setInternalUiState] = useState<RichContentLocalUiState>(() =>
    buildInitialTableUiState(viewId, component, initialLocalState),
  );
  const [filterExpanded, setFilterExpanded] = useState(false);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const autoFocusPendingRef = useRef(false);
  const restoreToggleFocusRef = useRef(false);

  const effectiveState =
    localState ?? selectComponentLocalState(internalUiState, viewId, component.componentId);
  const tableState = effectiveState.table;
  const filterQuery = tableState?.filterQuery ?? "";
  const filterColumnKey = tableState?.filterColumnKey ?? undefined;
  const activeSortColumnKey =
    tableState !== null &&
    (tableState.sortDirection !== "none" || tableState.sortColumnKey !== null)
      ? tableState.sortColumnKey
      : (component.defaultSort?.columnKey ?? null);
  const activeSortDirection =
    tableState !== null &&
    (tableState.sortDirection !== "none" || tableState.sortColumnKey !== null)
      ? tableState.sortDirection
      : (component.defaultSort?.direction ?? "none");

  const displayRows = selectTableDisplayRows(component, effectiveState);
  const hasFilterableColumn = component.columns.some((col) => col.filterable !== false);

  const dispatchLocalAction = (envelope: RichViewLocalActionEnvelope) => {
    if (localState === undefined) {
      setInternalUiState((previous) => applyRichViewLocalAction(previous, envelope));
    }
    onLocalAction?.(envelope);
  };

  const handleSort = (column: RichTableColumn) => {
    if (column.sortable === false) return;
    const nextDirection = nextTableSortDirection(
      activeSortColumnKey,
      activeSortDirection,
      column.key,
      component.defaultSort,
    );
    dispatchLocalAction(
      makeSortTableEnvelope({
        viewId,
        componentId: component.componentId,
        columnKey: column.key,
        direction: nextDirection,
      }),
    );
  };

  const handleFilterChange = (query: string) => {
    dispatchLocalAction(
      makeFilterTableEnvelope({
        viewId,
        componentId: component.componentId,
        query,
        ...(query.length > 0 && filterColumnKey !== undefined
          ? { columnKey: filterColumnKey }
          : {}),
      }),
    );
  };

  const attachFilterInput = (node: HTMLInputElement | null) => {
    filterInputRef.current = node;
    if (node !== null && autoFocusPendingRef.current) {
      autoFocusPendingRef.current = false;
      node.focus();
    }
  };

  const totalRows = component.rows.length;
  const shownRows = displayRows.length;
  const trimmedFilter = filterQuery.trim();
  const isSmallTable = totalRows <= 5;
  const showFilterInput =
    hasFilterableColumn &&
    totalRows > 0 &&
    (!isSmallTable || filterQuery.length > 0 || filterExpanded);
  const showFilterToggle = hasFilterableColumn && totalRows > 0 && !showFilterInput;
  const showRowCount = trimmedFilter.length > 0 || totalRows > 5;
  const headingTitle = component.title ?? gt("Data table");

  const attachFilterToggle = (node: HTMLButtonElement | null) => {
    if (node === null || !restoreToggleFocusRef.current) return;
    restoreToggleFocusRef.current = false;
    const { activeElement, body } = node.ownerDocument;
    if (activeElement === body) node.focus({ preventScroll: true });
  };

  const closeFilter = (origin: HTMLElement) => {
    const { activeElement } = origin.ownerDocument;
    restoreToggleFocusRef.current =
      isSmallTable &&
      activeElement !== null &&
      (activeElement === origin || activeElement === filterInputRef.current);
    setFilterExpanded(false);
    // Only the close's immediate remount may restore focus. An unrelated later render must not.
    if (restoreToggleFocusRef.current) {
      queueMicrotask(() => {
        restoreToggleFocusRef.current = false;
      });
    }
  };

  return (
    <section
      aria-label={headingTitle}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="table"
      data-slot="rich-display-card"
    >
      <div data-slot="rich-table-toolbar">
        <div data-slot="rich-card-heading">
          <h4 data-slot="rich-card-title">{headingTitle}</h4>
          {showRowCount && (
            <span data-ex-tabular="" data-slot="rich-card-meta">
              {trimmedFilter.length > 0
                ? `${shownRows} / ${totalRows}`
                : gt("{count, plural, one {{count} row} other {{count} rows}}", {
                    count: totalRows,
                  })}
            </span>
          )}
        </div>
        {showFilterToggle && (
          <Button
            aria-expanded={false}
            aria-label={component.filterPlaceholder ?? gt("Filter table rows")}
            data-slot="rich-table-filter-toggle"
            ref={attachFilterToggle}
            onClick={() => {
              autoFocusPendingRef.current = true;
              setFilterExpanded(true);
            }}
            size="icon-xs"
            variant="ghost-muted"
          >
            <MagnifyingGlass aria-hidden size={14} />
          </Button>
        )}
        {showFilterInput && (
          <div data-slot="rich-table-filter">
            <div data-slot="rich-table-search">
              <MagnifyingGlass aria-hidden data-slot="rich-table-search-icon" size={13} />
              <input
                ref={attachFilterInput}
                aria-label={component.filterPlaceholder ?? gt("Filter table rows")}
                data-slot="rich-table-search-input"
                onChange={(event) => handleFilterChange(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    if (filterQuery.length > 0) {
                      handleFilterChange("");
                    }
                    closeFilter(event.currentTarget);
                  }
                }}
                placeholder={component.filterPlaceholder ?? gt("Filter rows...")}
                type="search"
                value={filterQuery}
              />
              {(filterQuery.length > 0 || (filterExpanded && isSmallTable)) && (
                <Button
                  aria-label={gt("Clear filter")}
                  data-slot="rich-table-filter-clear"
                  onClick={(event) => {
                    if (filterQuery.length > 0) {
                      handleFilterChange("");
                      if (isSmallTable) {
                        filterInputRef.current?.focus();
                      }
                    } else {
                      closeFilter(event.currentTarget);
                    }
                  }}
                  size="icon-micro"
                  variant="ghost-muted"
                >
                  <X aria-hidden />
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      <div data-slot="rich-table-frame">
        {totalRows === 0 ? (
          <div data-slot="rich-table-empty">
            <T>No rows to display.</T>
          </div>
        ) : shownRows === 0 ? (
          <div data-slot="rich-table-empty">
            <span>
              <T>
                No rows match <Var>{trimmedFilter}</Var>.
              </T>
            </span>
            <Button
              onClick={(event) => {
                handleFilterChange("");
                closeFilter(event.currentTarget);
              }}
              size="xs"
              variant="secondary"
            >
              <T>Clear filter</T>
            </Button>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {component.columns.map((column) => {
                  const sortable = column.sortable !== false;
                  const isSorted =
                    activeSortColumnKey === column.key && activeSortDirection !== "none";
                  const align = resolveColumnAlignment(column);
                  const ariaSort = !sortable
                    ? undefined
                    : isSorted
                      ? activeSortDirection === "asc"
                        ? "ascending"
                        : "descending"
                      : "none";
                  return (
                    <TableHead aria-sort={ariaSort} data-align={align} key={column.key} scope="col">
                      {sortable ? (
                        <button
                          data-slot="rich-table-sort-button"
                          data-sort-active={isSorted ? "true" : undefined}
                          onClick={() => handleSort(column)}
                          type="button"
                        >
                          <span>{column.label}</span>
                          {isSorted ? (
                            activeSortDirection === "asc" ? (
                              <CaretUp aria-hidden size={12} />
                            ) : (
                              <CaretDown aria-hidden size={12} />
                            )
                          ) : (
                            <CaretUpDown aria-hidden size={12} />
                          )}
                        </button>
                      ) : (
                        column.label
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {displayRows.map((row, rowIndex) => (
                <TableRow key={row.rowId ?? `row-${rowIndex}`}>
                  {component.columns.map((column) => {
                    const cell = formatTableCellText(row.cells[column.key], messages);
                    const align = resolveColumnAlignment(column);
                    const tabular =
                      column.valueType === "number" ||
                      column.valueType === "date" ||
                      typeof row.cells[column.key] === "number";
                    return (
                      <TableCell
                        data-align={align}
                        data-ex-tabular={tabular ? "" : undefined}
                        key={column.key}
                      >
                        {cell.unknown ? (
                          <span data-slot="rich-table-cell-unknown">{cell.text}</span>
                        ) : (
                          cell.text
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </section>
  );
}
