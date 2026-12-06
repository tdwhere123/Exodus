import { T, useGT } from "gt-react";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

import {
  addTableColumn,
  addTableRow,
  formatDelimited,
  hasDuplicateJsonKeys,
  jsonError,
  parseDelimited,
  removeTableColumn,
  jsonNumberToken,
  readJsonView,
  removeTableRow,
  replaceDelimitedCellText,
  replaceJsonNumber,
  replaceJsonValue,
  tableColumnWarning,
  type JsonView,
} from "./structuredDocument";

function JsonNumberField({
  raw,
  label,
  readOnly,
  source,
  path,
  onReplace,
  onUnfinished,
}: {
  readonly raw: string;
  readonly label: string;
  readonly readOnly: boolean;
  readonly source: string;
  readonly path: readonly (string | number)[];
  readonly onReplace: (next: string) => void;
  readonly onUnfinished: (path: string, unfinished: boolean) => void;
}) {
  const gt = useGT();
  const errorId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const settled = useRef(raw);
  const pathKey = JSON.stringify(path);
  const unfinished = draft !== null && jsonNumberToken(draft) === null;
  const report = (pending: boolean) => onUnfinished(pathKey, pending);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- an unfinished number must stop blocking save when its field unmounts.
  useLayoutEffect(() => {
    return () => onUnfinished(pathKey, false);
  }, [onUnfinished, pathKey]);
  const restoreSettled = () => {
    const restored = replaceJsonNumber(source, path, settled.current);
    if (restored !== null && restored !== source) onReplace(restored);
  };
  return (
    <>
      <Input
        size="compact"
        aria-label={label}
        aria-invalid={unfinished || undefined}
        aria-errormessage={unfinished ? errorId : undefined}
        value={draft ?? raw}
        readOnly={readOnly}
        onFocus={() => {
          if (draft === null) settled.current = raw;
        }}
        onChange={(event) => {
          const text = event.currentTarget.value;
          const token = jsonNumberToken(text);
          if (token === null) {
            setDraft(text);
            report(true);
            restoreSettled();
            return;
          }
          const next = replaceJsonNumber(source, path, token);
          if (next === null) {
            setDraft(text);
            report(true);
            return;
          }
          setDraft(null);
          report(false);
          if (next !== source) onReplace(next);
        }}
        onBlur={() => {
          const text = draft;
          if (text === null) return;
          const token = jsonNumberToken(text);
          setDraft(null);
          report(false);
          if (token === null) return;
          const next = replaceJsonNumber(source, path, token);
          if (next !== null && next !== source) onReplace(next);
        }}
      />
      {unfinished ? (
        <p id={errorId} role="alert" data-slot="json-number-error">
          {gt("Finish this number before saving.")}
        </p>
      ) : null}
    </>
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
  onUnfinished,
}: {
  readonly value: JsonView;
  readonly path: readonly (string | number)[];
  readonly readOnly: boolean;
  readonly mode: "tree" | "form";
  readonly depth: number;
  readonly source: string;
  readonly onReplace: (next: string) => void;
  readonly onUnfinished: (path: string, unfinished: boolean) => void;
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
          onUnfinished={onUnfinished}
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
          onUnfinished={onUnfinished}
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
        onUnfinished={onUnfinished}
      />
    );
  }
  if (value.type === "boolean") {
    return (
      <input
        type="checkbox"
        aria-label={label}
        checked={value.value}
        disabled={readOnly}
        onChange={(event) => {
          const next = replaceJsonValue(source, path, event.currentTarget.checked);
          if (next !== null) onReplace(next);
        }}
      />
    );
  }
  return (
    <Input
      size="compact"
      aria-label={label}
      value={value.type === "string" ? value.value : "null"}
      readOnly={readOnly || value.type === "null"}
      onChange={(event) => {
        if (value.type !== "string") return;
        const next = replaceJsonValue(source, path, event.currentTarget.value);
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
  onUnfinished,
}: {
  readonly contents: string;
  readonly readOnly: boolean;
  readonly mode: "tree" | "form";
  readonly onChange: (contents: string) => void;
  readonly onUnfinished: (path: string, unfinished: boolean) => void;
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
  if (hasDuplicateJsonKeys(value)) {
    return (
      <p data-slot="project-file-editor-notice" role="alert">
        <T>This JSON object has duplicate keys. Use Source to edit it.</T>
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
        onUnfinished={onUnfinished}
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

  function commitCell(row: number, column: number) {
    const next = replaceDelimitedCellText(contents, delimiter, row, column, draft);
    if (next !== null && next !== contents) onChange(next);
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
                  onBlur={() => commitCell(rowIndex, columnIndex)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitCell(rowIndex, columnIndex);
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
