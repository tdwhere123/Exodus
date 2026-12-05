import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

import {
  addTableColumn,
  addTableRow,
  formatDelimited,
  jsonError,
  parseDelimited,
  removeTableColumn,
  jsonNumberToken,
  readJsonView,
  removeTableRow,
  replaceJsonNumber,
  replaceJsonValue,
  replaceTableCell,
  tableColumnWarning,
  type JsonView,
} from "./structuredDocument";

function commitValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(trimmed)) return Number(trimmed);
  return raw;
}

function JsonNumberField({
  raw,
  label,
  readOnly,
  source,
  path,
  onReplace,
}: {
  readonly raw: string;
  readonly label: string;
  readonly readOnly: boolean;
  readonly source: string;
  readonly path: readonly (string | number)[];
  readonly onReplace: (next: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      size="compact"
      aria-label={label}
      value={draft ?? raw}
      readOnly={readOnly}
      onChange={(event) => {
        const text = event.currentTarget.value;
        const token = jsonNumberToken(text);
        if (token === null) {
          setDraft(text);
          return;
        }
        const next = replaceJsonNumber(source, path, token);
        if (next === null) {
          setDraft(text);
          return;
        }
        setDraft(null);
        if (next !== source) onReplace(next);
      }}
      onBlur={() => {
        const text = draft;
        if (text === null) return;
        const token = jsonNumberToken(text);
        setDraft(null);
        if (token === null) return;
        const next = replaceJsonNumber(source, path, token);
        if (next !== null && next !== source) onReplace(next);
      }}
    />
  );
}

function JsonNode({
  value,
  path,
  readOnly,
  mode,
  depth,
  source,
  onReplace,
}: {
  readonly value: JsonView;
  readonly path: readonly (string | number)[];
  readonly readOnly: boolean;
  readonly mode: "tree" | "form";
  readonly depth: number;
  readonly source: string;
  readonly onReplace: (next: string) => void;
}) {
  const gt = useGT();
  if (depth > 8) {
    return (
      <p data-slot="project-file-editor-notice">
        <T>This value is nested too deeply for the form. Edit it in source.</T>
      </p>
    );
  }
  if (value.type === "array") {
    const body = value.items.map((item, index) => (
      // oxlint-disable-next-line react/no-array-index-key -- a JSON array item is identified by its position
      <div key={`${path.join(".")}.${index}`} data-slot="json-node">
        <span data-slot="json-key">{index}</span>
        <JsonNode
          value={item}
          path={[...path, index]}
          readOnly={readOnly}
          mode={mode}
          depth={depth + 1}
          source={source}
          onReplace={onReplace}
        />
      </div>
    ));
    if (mode === "tree") {
      return (
        <details open={depth < 2}>
          <summary>{gt("Array ({count})", { count: value.items.length })}</summary>
          {body}
        </details>
      );
    }
    return <div data-slot="json-collection">{body}</div>;
  }
  if (value.type === "object") {
    const body = value.entries.map((entry) => (
      <label key={`${path.join(".")}.${entry.key}`} data-slot="json-node">
        <span data-slot="json-key">{entry.key}</span>
        <JsonNode
          value={entry.value}
          path={[...path, entry.key]}
          readOnly={readOnly}
          mode={mode}
          depth={depth + 1}
          source={source}
          onReplace={onReplace}
        />
      </label>
    ));
    if (mode === "tree") {
      return (
        <details open={depth < 2}>
          <summary>{gt("Object ({count})", { count: value.entries.length })}</summary>
          {body}
        </details>
      );
    }
    return <div data-slot="json-collection">{body}</div>;
  }
  const label = path.length === 0 ? gt("JSON value") : String(path.at(-1));
  if (value.type === "number") {
    return (
      <JsonNumberField
        raw={value.raw}
        label={label}
        readOnly={readOnly}
        source={source}
        path={path}
        onReplace={onReplace}
      />
    );
  }
  const shown =
    value.type === "string" ? value.value : value.type === "boolean" ? String(value.value) : "null";
  return (
    <Input
      size="compact"
      aria-label={label}
      value={shown}
      readOnly={readOnly}
      onChange={(event) => {
        const next = replaceJsonValue(source, path, commitValue(event.currentTarget.value));
        if (next !== null) onReplace(next);
      }}
    />
  );
}

export function JsonStructureEditor({
  contents,
  readOnly,
  mode,
  onChange,
}: {
  readonly contents: string;
  readonly readOnly: boolean;
  readonly mode: "tree" | "form";
  readonly onChange: (contents: string) => void;
}) {
  const message = jsonError(contents);
  if (message) {
    return (
      <p data-slot="project-file-editor-notice" role="alert">
        <T>JSON is not valid.</T> {message}
      </p>
    );
  }
  const value = readJsonView(contents);
  if (!value) {
    return (
      <p data-slot="project-file-editor-notice" role="alert">
        <T>JSON is not valid.</T>
      </p>
    );
  }
  return (
    <div data-slot="json-structure" data-mode={mode}>
      <JsonNode
        value={value}
        path={[]}
        readOnly={readOnly}
        mode={mode}
        depth={0}
        source={contents}
        onReplace={onChange}
      />
    </div>
  );
}

export function TableStructureEditor({
  contents,
  delimiter,
  readOnly,
  initialCell,
  onChange,
}: {
  readonly contents: string;
  readonly delimiter: "," | "\t";
  readonly readOnly: boolean;
  readonly initialCell?: { readonly row: number; readonly column: number } | null;
  readonly onChange: (contents: string) => void;
}) {
  const gt = useGT();
  const parsed = parseDelimited(contents, delimiter);
  const [editing, setEditing] = useState(initialCell ?? null);
  const [draft, setDraft] = useState(
    () => parsed.rows[initialCell?.row ?? -1]?.[initialCell?.column ?? -1] ?? "",
  );
  const warning = parsed.error ? null : tableColumnWarning(parsed.rows);
  const trailingNewline = contents.endsWith("\n");

  function commit(next: string[][]) {
    onChange(formatDelimited(next, delimiter, trailingNewline));
    setEditing(null);
  }

  if (parsed.error) {
    return (
      <p data-slot="project-file-editor-notice" role="alert">
        {parsed.error}
      </p>
    );
  }

  return (
    <div data-slot="table-structure">
      <div data-slot="table-structure-tools">
        <Button
          variant="ghost"
          size="compact"
          disabled={readOnly}
          onClick={() => commit(addTableRow(parsed.rows))}
        >
          <T>Add row</T>
        </Button>
        <Button
          variant="ghost"
          size="compact"
          disabled={readOnly || parsed.rows.length === 0}
          onClick={() => commit(removeTableRow(parsed.rows, parsed.rows.length - 1))}
        >
          <T>Delete row</T>
        </Button>
        <Button
          variant="ghost"
          size="compact"
          disabled={readOnly}
          onClick={() => commit(addTableColumn(parsed.rows))}
        >
          <T>Add column</T>
        </Button>
        <Button
          variant="ghost"
          size="compact"
          disabled={readOnly || parsed.rows.every((row) => row.length === 0)}
          onClick={() => {
            const width = parsed.rows.reduce((max, row) => Math.max(max, row.length), 0);
            commit(removeTableColumn(parsed.rows, width - 1));
          }}
        >
          <T>Delete column</T>
        </Button>
        {warning ? (
          <span role="status" data-slot="table-structure-warning">
            {warning}
          </span>
        ) : null}
      </div>
      <div data-slot="table-structure-scroll" role="grid" aria-label={gt("Table")}>
        {parsed.rows.map((row, rowIndex) => (
          // oxlint-disable-next-line react/no-array-index-key -- a table row is identified by its position
          <div key={rowIndex} role="row">
            {row.map((cell, columnIndex) => {
              const active = editing?.row === rowIndex && editing.column === columnIndex;
              return active ? (
                <input
                  // oxlint-disable-next-line react/no-array-index-key -- a table cell is identified by its column position
                  key={columnIndex}
                  role="gridcell"
                  aria-label={gt("Row {row}, column {column}", {
                    row: rowIndex + 1,
                    column: columnIndex + 1,
                  })}
                  value={draft}
                  autoFocus
                  readOnly={readOnly}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                  onBlur={() => commit(replaceTableCell(parsed.rows, rowIndex, columnIndex, draft))}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commit(replaceTableCell(parsed.rows, rowIndex, columnIndex, draft));
                    }
                    if (event.key === "Escape") setEditing(null);
                  }}
                />
              ) : (
                <div
                  // oxlint-disable-next-line react/no-array-index-key -- a table cell is identified by its column position
                  key={columnIndex}
                  role="gridcell"
                  tabIndex={readOnly ? undefined : 0}
                  onDoubleClick={() => {
                    if (readOnly) return;
                    setEditing({ row: rowIndex, column: columnIndex });
                    setDraft(cell);
                  }}
                >
                  {cell}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
