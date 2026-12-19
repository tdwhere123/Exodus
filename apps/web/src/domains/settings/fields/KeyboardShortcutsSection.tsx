import { DEFAULT_KEYBINDINGS } from "@exodus/shared/keybindings";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { CaretRight } from "~/ui/icons";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import type { SettingsSurfaceProps } from "../settingsSurfaceProps";
import type { SettingsKeybindingRow } from "../settingsTypes";
import {
  SHORTCUT_GROUPS,
  shortcutGroup,
  shortcutLabel,
  shortcutContext,
} from "../sections/shortcutPresentation";

function KeybindingRow({
  row,
  onUpsert,
  onRestore,
}: {
  readonly row: SettingsKeybindingRow;
  readonly onUpsert?: SettingsSurfaceProps["onUpsertKeybinding"];
  readonly onRestore?: SettingsSurfaceProps["onRestoreKeybinding"];
}) {
  const gt = useGT();
  const tr = useMessages();
  const label = shortcutLabel(row.command, tr);
  const inputId = useId();
  const [draft, setDraft] = useState(row.key);
  const target = { key: row.key, command: row.command, ...(row.when ? { when: row.when } : {}) };

  return (
    <div data-slot="settings-shortcut-item">
      <label htmlFor={inputId}>
        <span>{label}</span>
        {!label.includes(row.command) && <code data-slot="settings-mono-value">{row.command}</code>}
        {row.when && <span data-slot="shortcut-context">{shortcutContext(row.when, tr)}</span>}
      </label>
      <span className="flex items-center gap-2">
        <Input
          size="compact"
          id={inputId}
          aria-label={gt("Shortcut for {command}", { command: label })}
          value={draft}
          readOnly={onUpsert === undefined}
          onChange={(e) => setDraft(e.currentTarget.value)}
        />
        {onUpsert && draft.trim() !== row.key ? (
          <Button
            size="xs"
            variant="secondary"
            disabled={draft.trim().length === 0}
            onClick={() => onUpsert({ ...target, key: draft.trim(), replace: target })}
          >
            <T>Save</T>
          </Button>
        ) : null}
        {row.source === "custom" && onRestore ? (
          <Button size="xs" variant="ghost" onClick={() => onRestore(target)}>
            <T>Restore default</T>
          </Button>
        ) : null}
      </span>
    </div>
  );
}

export function KeyboardShortcutsSection(
  p: Pick<
    SettingsSurfaceProps,
    "environmentId" | "keybindings" | "onUpsertKeybinding" | "onRestoreKeybinding"
  >,
) {
  const gt = useGT();
  const resolve = useMessages();
  const [query, setQuery] = useState("");
  const term = query.trim().toLocaleLowerCase();
  const rows =
    p.keybindings ??
    DEFAULT_KEYBINDINGS.map((b) => ({
      id: `${b.command}:${b.key}`,
      command: b.command,
      key: b.key,
      ...(b.when ? { when: b.when } : {}),
      source: "default" as const,
    }));
  const matches = rows.filter(
    (row) =>
      !term ||
      [
        row.command,
        row.key,
        row.when ?? "",
        row.when ? shortcutContext(row.when, resolve) : "",
        shortcutLabel(row.command, resolve),
      ].some((value) => value.toLocaleLowerCase().includes(term)),
  );
  const groups = SHORTCUT_GROUPS.map((group) => ({
    ...group,
    rows: matches.filter((r) => shortcutGroup(r.command) === group.id),
  })).filter((group) => group.rows.length);
  return (
    <div className="grid min-w-0 gap-3">
      <Input
        type="search"
        placeholder={gt("Search commands or shortcuts")}
        aria-label={gt("Search commands or shortcuts")}
        value={query}
        onValueChange={setQuery}
      />
      {groups.length === 0 && (
        <p role="status" data-slot="settings-state-description">
          <T>No matching shortcuts</T>
        </p>
      )}
      {groups.map((group) => (
        <details key={group.id} open={!!term || group.rows.length === 1} className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2 py-2 text-(length:--ex-text-ui) font-medium">
            <CaretRight size={12} className="group-open:rotate-90" aria-hidden />
            {resolve(group.label)}
            <span className="text-(length:--ex-text-caption) font-normal text-(--ex-text-muted) tabular-nums">
              {group.rows.length}
            </span>
          </summary>
          <InsetGroup>
            {group.rows.map((row) => (
              <KeybindingRow
                key={row.id}
                row={row}
                onUpsert={p.onUpsertKeybinding}
                onRestore={p.onRestoreKeybinding}
              />
            ))}
          </InsetGroup>
        </details>
      ))}
    </div>
  );
}
