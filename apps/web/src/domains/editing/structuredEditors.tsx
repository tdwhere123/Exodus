import { T, useGT } from "gt-react";
import { useId, useLayoutEffect, useRef, useState } from "react";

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

export { TableStructureEditor } from "./table/TableStructureEditor";
