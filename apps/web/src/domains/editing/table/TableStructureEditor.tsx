import { T } from "gt-react";
import { useState } from "react";

import { Button } from "~/ui/primitives/button";

import {
  editDelimitedStructure,
  parseDelimited,
  replaceDelimitedCellText,
  tableColumnWarning,
} from "../structuredDocument";
import { EditableTableGrid, type TableCell } from "./EditableTableGrid";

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
  readonly initialCell?: TableCell | null;
  readonly onChange: (contents: string) => void;
}) {
  const parsed = parseDelimited(contents, delimiter);
  const [editing, setEditing] = useState(initialCell ?? null);
  const warning = parsed.error ? null : tableColumnWarning(parsed.rows);

  function commitStructure(edit: Parameters<typeof editDelimitedStructure>[2]) {
    const next = editDelimitedStructure(contents, delimiter, edit);
    if (next !== contents) onChange(next);
    setEditing(null);
  }

  function commitCell({ row, column }: TableCell, draft: string) {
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
          onClick={() => commitStructure("add-row")}
        >
          <T>Add row</T>
        </Button>
        <Button
          variant="ghost"
          size="compact"
          disabled={readOnly || parsed.rows.length === 0}
          onClick={() => commitStructure("remove-last-row")}
        >
          <T>Delete row</T>
        </Button>
        <Button
          variant="ghost"
          size="compact"
          disabled={readOnly}
          onClick={() => commitStructure("add-column")}
        >
          <T>Add column</T>
        </Button>
        <Button
          variant="ghost"
          size="compact"
          disabled={readOnly || parsed.rows.every((row) => row.length === 0)}
          onClick={() => commitStructure("remove-last-column")}
        >
          <T>Delete column</T>
        </Button>
        {warning ? (
          <span role="status" data-slot="table-structure-warning">
            {warning}
          </span>
        ) : null}
      </div>
      <EditableTableGrid
        rows={parsed.rows}
        initialCell={initialCell ?? null}
        editing={editing}
        readOnly={readOnly}
        onEdit={setEditing}
        onFinish={commitCell}
      />
    </div>
  );
}
