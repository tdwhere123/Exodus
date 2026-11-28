import { Combobox } from "@base-ui/react/combobox";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { Check, CaretDown } from "~/ui/icons";
import { Code } from "@phosphor-icons/react";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  CODE_BLOCK_LANGUAGES,
  codeLanguageEntry,
  codeLanguageLabel,
  type CodeBlockLanguage,
} from "./composer-code-languages";

export function ComposerCodeBlockLanguagePicker(props: {
  language: string;
  disabled: boolean;
  onChange: (language: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [query, setQuery] = useState("");
  const current = codeLanguageEntry(props.language)?.id ?? props.language;
  const languages = CODE_BLOCK_LANGUAGES.map((entry) => ({
    id: entry.id,
    label: messages(entry.label),
  }));
  const items = languages.some((entry) => entry.id === current)
    ? languages
    : [{ id: current, label: current }, ...languages];
  const needle = query.trim().toLowerCase();
  const filteredItems = items.filter(
    (entry) => entry.label.toLowerCase().includes(needle) || entry.id.includes(needle),
  );
  const label = codeLanguageLabel(props.language, messages);
  return (
    <Combobox.Root
      items={items}
      filteredItems={filteredItems}
      autoHighlight
      itemToStringLabel={(entry) => entry.label}
      isItemEqualToValue={(a, b) => a.id === b.id}
      value={items.find((entry) => entry.id === current) ?? null}
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
      onValueChange={(entry) => {
        if (entry && entry.id !== current) props.onChange(entry.id);
      }}
    >
      <Combobox.Trigger
        render={
          <Button
            variant="ghost-muted"
            size="xs"
            disabled={props.disabled}
            aria-label={gt("Code language: {language}", { language: label })}
          />
        }
      >
        <Code aria-hidden className="size-3.5" />
        <span className="max-w-40 truncate">{label}</span>
        <CaretDown aria-hidden className="size-3.5" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner align="start" sideOffset={4} className="z-50">
          <Combobox.Popup className="w-56 rounded-(--ex-radius-overlay) border border-(--ex-border) bg-(--ex-surface) p-2 text-(color:--ex-text) shadow-(--ex-shadow-subtle)">
            <Combobox.Input
              render={<Input nativeInput />}
              aria-label={gt("Search languages")}
              placeholder={gt("Search languages")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Combobox.Empty className="not-empty:p-2 text-xs text-(color:--ex-text-muted)">
              <T>No matching languages.</T>
            </Combobox.Empty>
            <Combobox.List className="max-h-56 overflow-y-auto">
              {(entry: CodeBlockLanguage) => (
                <Combobox.Item
                  key={entry.id || "plain"}
                  value={entry}
                  className="flex cursor-pointer items-center gap-2 rounded-(--ex-radius-control) px-2 py-1.5 text-sm outline-none data-highlighted:bg-(--ex-hover-fill)"
                >
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  {entry.id === current ? <Check aria-hidden className="size-3.5" /> : null}
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
