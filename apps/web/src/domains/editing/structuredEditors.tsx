import { T, useGT } from "gt-react";
import { useId } from "react";

import { Input } from "~/ui/primitives/input";

import {
  hasDuplicateJsonKeys,
  jsonError,
  jsonNumberToken,
  readJsonView,
  replaceJsonNumber,
  replaceJsonValue,
  type JsonView,
} from "./structuredDocument";

function JsonNumberField({
  raw,
  label,
  readOnly,
  source,
  path,
  onReplace,
  numberDrafts,
  onNumberDraft,
}: {
  readonly raw: string;
  readonly label: string;
  readonly readOnly: boolean;
  readonly source: string;
  readonly path: readonly (string | number)[];
  readonly onReplace: (next: string) => void;
  readonly numberDrafts: ReadonlyMap<string, string>;
  readonly onNumberDraft: (path: string, draft: string | null) => void;
}) {
  const gt = useGT();
  const errorId = useId();
  const pathKey = JSON.stringify(path);
  const draft = numberDrafts.get(pathKey);
  const unfinished = draft !== undefined;
  return (
    <>
      <Input
        size="compact"
        aria-label={label}
        aria-invalid={unfinished || undefined}
        aria-errormessage={unfinished ? errorId : undefined}
        value={draft ?? raw}
        readOnly={readOnly}
        onChange={(event) => {
          const text = event.currentTarget.value;
          const token = jsonNumberToken(text);
          if (token === null) {
            onNumberDraft(pathKey, text);
            return;
          }
          const next = replaceJsonNumber(source, path, token);
          if (next === null) {
            onNumberDraft(pathKey, text);
            return;
          }
          onNumberDraft(pathKey, null);
          if (next !== source) onReplace(next);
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
  numberDrafts,
  onNumberDraft,
}: {
  readonly value: JsonView;
  readonly path: readonly (string | number)[];
  readonly readOnly: boolean;
  readonly mode: "tree" | "form";
  readonly depth: number;
  readonly source: string;
  readonly onReplace: (next: string) => void;
  readonly numberDrafts: ReadonlyMap<string, string>;
  readonly onNumberDraft: (path: string, draft: string | null) => void;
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
          numberDrafts={numberDrafts}
          onNumberDraft={onNumberDraft}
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
          numberDrafts={numberDrafts}
          onNumberDraft={onNumberDraft}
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
        numberDrafts={numberDrafts}
        onNumberDraft={onNumberDraft}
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
  numberDrafts,
  onNumberDraft,
}: {
  readonly contents: string;
  readonly readOnly: boolean;
  readonly mode: "tree" | "form";
  readonly onChange: (contents: string) => void;
  readonly numberDrafts: ReadonlyMap<string, string>;
  readonly onNumberDraft: (path: string, draft: string | null) => void;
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
        numberDrafts={numberDrafts}
        onNumberDraft={onNumberDraft}
      />
    </div>
  );
}

export { TableStructureEditor } from "./table/TableStructureEditor";
