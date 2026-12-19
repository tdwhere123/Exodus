import { resolveTableStateKeys, selectTableDisplayRows } from "@exodus/client-runtime/content";
import type { RichPrimitiveStateValue, RichTableProps } from "@exodus/contracts/content";
import { T, useGT, Var } from "gt-react";
import { useId } from "react";

import { ArrowDown, ArrowUp, CaretUpDown, MagnifyingGlass } from "~/ui/icons";

import {
  formatTableCellText,
  nextTableSortDirection,
  resolveColumnAlignment,
} from "../display/richDisplayFormat";

const TOOLBAR_DISCLOSURE_ROW_THRESHOLD = 6;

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
  const gt = useGT();
  const headingId = useId();
  const resultsId = useId();
  const keys = resolveTableStateKeys(component);
  const rawFilter = stateValues[keys.filterKey];
  const filterQuery = typeof rawFilter === "string" ? rawFilter : "";

  const rawSortCol = stateValues[keys.sortKey];
  const rawSortDir = stateValues[keys.sortDirKey];
  const activeSortColumnKey =
    typeof rawSortCol === "string" && rawSortCol.length > 0
      ? rawSortCol
      : (component.defaultSort?.columnKey ?? null);
  const activeSortDirection =
    rawSortDir === "asc" || rawSortDir === "desc" || rawSortDir === "none"
      ? rawSortDir
      : typeof rawSortCol === "string" && rawSortCol.length > 0
        ? "asc"
        : (component.defaultSort?.direction ?? "none");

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

  return (
    <section
      data-slot="rich-table-card"
      data-component-id={component.id}
      aria-labelledby={component.title ? headingId : undefined}
    >
      {(component.title || component.subtitle || showFilter) && (
        <header data-slot="rich-card-header">
          {(component.title || component.subtitle) && (
            <div data-slot="rich-card-heading">
              {component.title && (
                <h4 id={headingId} data-slot="rich-card-title">
                  {component.title}
                </h4>
              )}
              {component.subtitle && <p data-slot="rich-card-subtitle">{component.subtitle}</p>}
            </div>
          )}
          {showFilter && (
            <label data-slot="rich-table-filter">
              <MagnifyingGlass aria-hidden="true" size={14} />
              <input
                type="search"
                value={filterQuery}
                aria-label={component.filterPlaceholder ?? gt("Filter rows")}
                aria-describedby={resultsId}
                placeholder={component.filterPlaceholder ?? gt("Filter rows…")}
                data-slot="rich-table-filter-input"
                onChange={(event) => onSetState(keys.filterKey, event.currentTarget.value)}
              />
            </label>
          )}
        </header>
      )}
      {showFilter && (
        <p id={resultsId} data-slot="rich-table-results" role="status" aria-atomic="true">
          <T>
            <Var>{visibleRows.length}</Var> of <Var>{component.rows.length}</Var> rows
          </T>
        </p>
      )}
      <div data-slot="rich-table-scroll">
        <table data-slot="rich-table">
          <thead>
            <tr>
              {component.columns.map((column) => {
                const isSorted =
                  activeSortColumnKey === column.key && activeSortDirection !== "none";
                const align = resolveColumnAlignment(column);
                const sortable = column.sortable !== false;
                return (
                  <th
                    key={column.key}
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
                        onClick={() => {
                          const nextDir = nextTableSortDirection(
                            activeSortColumnKey,
                            activeSortDirection,
                            column.key,
                            component.defaultSort,
                          );
                          const updates: ReadonlyArray<readonly [string, RichPrimitiveStateValue]> =
                            [
                              [keys.sortKey, nextDir === "none" ? "" : column.key],
                              [keys.sortDirKey, nextDir],
                            ];
                          if (onSetStates !== undefined) {
                            onSetStates(updates);
                          } else {
                            for (const [k, v] of updates) onSetState(k, v);
                          }
                        }}
                      >
                        <span>{column.label}</span>
                        {isSorted ? (
                          activeSortDirection === "asc" ? (
                            <ArrowUp aria-hidden="true" size={12} />
                          ) : (
                            <ArrowDown aria-hidden="true" size={12} />
                          )
                        ) : (
                          <CaretUpDown aria-hidden="true" size={12} />
                        )}
                      </button>
                    ) : (
                      <span>{column.label}</span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {cappedRows.length === 0 ? (
              <tr>
                <td colSpan={component.columns.length} data-slot="rich-table-empty">
                  {filterQuery.trim().length > 0
                    ? gt("No matching rows.")
                    : gt("No rows to display.")}
                </td>
              </tr>
            ) : (
              cappedRows.map((row) => (
                <tr key={row.rowId} data-row-id={row.rowId}>
                  {component.columns.map((column) => {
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
              ))
            )}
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
