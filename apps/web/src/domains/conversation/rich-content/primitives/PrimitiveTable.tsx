import { resolveTableStateKeys, selectTableDisplayRows } from "@exodus/client-runtime/content";
import type {
  RichPrimitiveStateValue,
  RichTableColumn,
  RichTableProps,
  RichTableRow,
} from "@exodus/contracts/content";
import { T, useGT, Var } from "gt-react";
import { useId } from "react";

import { ArrowDown, ArrowUp, CaretUpDown, MagnifyingGlass } from "~/ui/icons";

import {
  formatTableCellText,
  nextTableSortDirection,
  resolveColumnAlignment,
} from "../display/richDisplayFormat";

const TOOLBAR_DISCLOSURE_ROW_THRESHOLD = 6;

function TableHeaderCell({
  column,
  activeSortColumnKey,
  activeSortDirection,
  onToggleSort,
}: {
  readonly column: RichTableColumn;
  readonly activeSortColumnKey: string | null;
  readonly activeSortDirection: "asc" | "desc" | "none";
  readonly onToggleSort: (columnKey: string) => void;
}) {
  const isSorted = activeSortColumnKey === column.key && activeSortDirection !== "none";
  const align = resolveColumnAlignment(column);
  const sortable = column.sortable !== false;

  return (
    <th
      scope="col"
      data-align={align}
      aria-sort={
        !sortable
          ? undefined
          : isSorted
            ? activeSortDirection === "asc"
              ? "ascending"
              : "descending"
            : "none"
      }
    >
      {sortable ? (
        <button
          type="button"
          data-slot="rich-table-sort-btn"
          data-sorted={isSorted ? activeSortDirection : undefined}
          onClick={() => onToggleSort(column.key)}
        >
          <span>{column.label}</span>
          <span data-slot="rich-table-sort-icon" aria-hidden="true">
            {isSorted ? (
              activeSortDirection === "asc" ? (
                <ArrowUp size={12} />
              ) : (
                <ArrowDown size={12} />
              )
            ) : (
              <CaretUpDown size={12} />
            )}
          </span>
        </button>
      ) : (
        <span>{column.label}</span>
      )}
    </th>
  );
}

function TableBodyRows({
  columns,
  rows,
  isFiltering,
}: {
  readonly columns: ReadonlyArray<RichTableColumn>;
  readonly rows: ReadonlyArray<RichTableRow>;
  readonly isFiltering: boolean;
}) {
  const gt = useGT();
  if (rows.length === 0) {
    return (
      <tr>
        <td colSpan={columns.length} data-slot="rich-table-empty">
          {isFiltering ? gt("No matching rows.") : gt("No rows to display.")}
        </td>
      </tr>
    );
  }
  return (
    <>
      {rows.map((row) => (
        <tr key={row.rowId} data-row-id={row.rowId}>
          {columns.map((column) => {
            const formatted = formatTableCellText(row.cells[column.key]);
            const align = resolveColumnAlignment(column);
            return (
              <td
                key={column.key}
                data-align={align}
                data-unknown={formatted.unknown ? "true" : undefined}
                data-ex-tabular={column.valueType === "number" ? "" : undefined}
              >
                {formatted.text}
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
}

function TableHeaderBar({
  headingId,
  resultsId,
  title,
  subtitle,
  showFilter,
  filterQuery,
  filterPlaceholder,
  isFiltering,
  onFilterChange,
}: {
  readonly headingId: string;
  readonly resultsId: string;
  readonly title: string | undefined;
  readonly subtitle: string | undefined;
  readonly showFilter: boolean;
  readonly filterQuery: string;
  readonly filterPlaceholder: string | undefined;
  readonly isFiltering: boolean;
  readonly onFilterChange: (value: string) => void;
}) {
  const gt = useGT();
  if (!title && !subtitle && !showFilter) return null;
  return (
    <header data-slot="rich-table-header">
      {(title || subtitle) && (
        <div data-slot="rich-card-heading">
          {title && (
            <h4 id={headingId} data-slot="rich-card-title">
              {title}
            </h4>
          )}
          {subtitle && <p data-slot="rich-card-subtitle">{subtitle}</p>}
        </div>
      )}
      {showFilter && (
        <label data-slot="rich-table-filter">
          <MagnifyingGlass aria-hidden="true" size={14} />
          <input
            type="search"
            value={filterQuery}
            aria-label={filterPlaceholder ?? gt("Filter rows")}
            aria-describedby={isFiltering ? resultsId : undefined}
            placeholder={filterPlaceholder ?? gt("Filter rows…")}
            data-slot="rich-table-filter-input"
            onChange={(event) => onFilterChange(event.currentTarget.value)}
          />
        </label>
      )}
    </header>
  );
}

function resolveActiveTableSort(
  component: RichTableProps,
  stateValues: Readonly<Record<string, RichPrimitiveStateValue>>,
  sortKey: string,
  sortDirKey: string,
): {
  readonly columnKey: string | null;
  readonly direction: "asc" | "desc" | "none";
} {
  const rawSortCol = stateValues[sortKey];
  const rawSortDir = stateValues[sortDirKey];
  const columnKey =
    typeof rawSortCol === "string" && rawSortCol.length > 0
      ? rawSortCol
      : (component.defaultSort?.columnKey ?? null);
  const direction =
    rawSortDir === "asc" || rawSortDir === "desc" || rawSortDir === "none"
      ? rawSortDir
      : typeof rawSortCol === "string" && rawSortCol.length > 0
        ? "asc"
        : (component.defaultSort?.direction ?? "none");
  return { columnKey, direction };
}

export function PrimitiveTable({
  component,
  stateValues,
  onSetState,
  onSetStates,
}: {
  readonly component: RichTableProps;
  readonly stateValues: Readonly<Record<string, RichPrimitiveStateValue>>;
  readonly onSetState: (key: string, value: RichPrimitiveStateValue) => void;
  readonly onSetStates?:
    | ((updates: ReadonlyArray<readonly [string, RichPrimitiveStateValue]>) => void)
    | undefined;
}) {
  const headingId = useId();
  const resultsId = useId();
  const keys = resolveTableStateKeys(component);
  const rawFilter = stateValues[keys.filterKey];
  const filterQuery = typeof rawFilter === "string" ? rawFilter : "";
  const isFiltering = filterQuery.trim().length > 0;
  const activeSort = resolveActiveTableSort(component, stateValues, keys.sortKey, keys.sortDirKey);
  const visibleRows = selectTableDisplayRows(component, stateValues);
  const cappedRows =
    component.maxVisibleRows !== undefined
      ? visibleRows.slice(0, component.maxVisibleRows)
      : visibleRows;

  const showFilter =
    component.filterable === true ||
    component.filterKey !== undefined ||
    component.rows.length > TOOLBAR_DISCLOSURE_ROW_THRESHOLD ||
    filterQuery.length > 0;

  const handleToggleSort = (columnKey: string) => {
    const nextDir = nextTableSortDirection(
      activeSort.columnKey,
      activeSort.direction,
      columnKey,
      component.defaultSort,
    );
    const updates: ReadonlyArray<readonly [string, RichPrimitiveStateValue]> = [
      [keys.sortKey, nextDir === "none" ? "" : columnKey],
      [keys.sortDirKey, nextDir],
    ];
    if (onSetStates !== undefined) {
      onSetStates(updates);
    } else {
      for (const [k, v] of updates) onSetState(k, v);
    }
  };

  return (
    <section
      data-slot="rich-table-card"
      data-component-id={component.id}
      aria-labelledby={component.title ? headingId : undefined}
    >
      <TableHeaderBar
        headingId={headingId}
        resultsId={resultsId}
        title={component.title}
        subtitle={component.subtitle}
        showFilter={showFilter}
        filterQuery={filterQuery}
        filterPlaceholder={component.filterPlaceholder}
        isFiltering={isFiltering}
        onFilterChange={(value) => onSetState(keys.filterKey, value)}
      />
      {isFiltering && (
        <p id={resultsId} data-slot="rich-table-results" role="status" aria-atomic="true">
          <T>
            <Var>{visibleRows.length}</Var> of <Var>{component.rows.length}</Var> matching
          </T>
        </p>
      )}
      <div data-slot="rich-table-scroll">
        <table data-slot="rich-table">
          <thead>
            <tr>
              {component.columns.map((column) => (
                <TableHeaderCell
                  key={column.key}
                  column={column}
                  activeSortColumnKey={activeSort.columnKey}
                  activeSortDirection={activeSort.direction}
                  onToggleSort={handleToggleSort}
                />
              ))}
            </tr>
          </thead>
          <tbody>
            <TableBodyRows
              columns={component.columns}
              rows={cappedRows}
              isFiltering={isFiltering}
            />
          </tbody>
        </table>
      </div>
      {visibleRows.length > cappedRows.length && (
        <p data-slot="rich-table-cap-note">
          <T>
            Showing <Var>{cappedRows.length}</Var> of <Var>{visibleRows.length}</Var> rows
          </T>
        </p>
      )}
    </section>
  );
}
