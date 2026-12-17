import { T, useGT, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { CaretDown, Check, EyeSlash, Star } from "~/ui/icons";
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { settingsPage, SettingsPager, SettingsSelect } from "../fields/SettingsFields";
import type { ModelOption, ProviderModelEntry } from "../settingsTypes";
import { providerModelKey, providerSearch } from "./providerAuthModel";

const PAGE_SIZE = 8;
type Filter = "all" | "favorites" | "hidden";

// Pi qualifies each OpenRouter id as openrouter/<publisher>/<model>.
function publisherOf(id: string) {
  const [source, publisher, model] = id.split("/", 3);
  return source === "openrouter" && model ? publisher : undefined;
}

export function ModelCatalog<M extends ModelOption | ProviderModelEntry>({
  models,
  manage = false,
  filtered = false,
  children,
}: {
  readonly models: readonly M[];
  readonly manage?: boolean;
  readonly filtered?: boolean;
  readonly children: (model: M) => ReactNode;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const [publisher, setPublisher] = useState("");
  if (manage && models.length <= PAGE_SIZE) return <>{models.map(children)}</>;
  const publishers = new Set<string>();
  for (const model of models) {
    const name = publisherOf(model.id);
    if (name) publishers.add(name);
  }
  const activePublisher = publishers.size > 1 && publishers.has(publisher) ? publisher : "";
  const matchesQuery = providerSearch(query);
  const matches = models.filter((model) => {
    if (activePublisher && publisherOf(model.id) !== activePublisher) return false;
    if (filter === "favorites" && !("favorite" in model && model.favorite)) return false;
    if (filter === "hidden" && !("visible" in model && model.visible === false)) return false;
    return "name" in model
      ? matchesQuery(model.name, model.id)
      : matchesQuery(model.label, model.providerName, model.id);
  });
  const range = settingsPage(matches.length, page, PAGE_SIZE);

  function toggle(next: Filter) {
    setFilter(next === filter ? "all" : next);
    setPage(0);
  }

  return (
    <div data-slot="model-catalog">
      <div data-slot="model-catalog-tools">
        {!filtered && (
          <Input
            size="compact"
            type="search"
            aria-label={gt("Search models")}
            placeholder={gt("Search models…")}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setPage(0);
            }}
          />
        )}
        {publishers.size > 1 && (
          <SettingsSelect
            ariaLabel={gt("Model publisher")}
            triggerSlot="model-publisher"
            size="compact"
            value={activePublisher}
            onValueChange={(next) => {
              setPublisher(next);
              setPage(0);
            }}
            options={[
              { value: "", label: gt("All publishers") },
              ...Array.from(publishers)
                .sort()
                .map((name) => ({ value: name, label: name })),
            ]}
          />
        )}
        {manage && (
          <div className="flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger
                render={<Button size="icon-sm" variant="ghost-muted" />}
                aria-label={gt("Favorites")}
                aria-pressed={filter === "favorites"}
                onClick={() => toggle("favorites")}
              >
                <Star weight={filter === "favorites" ? "fill" : "regular"} aria-hidden="true" />
              </TooltipTrigger>
              <TooltipPopup>{gt("Favorites")}</TooltipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={<Button size="icon-sm" variant="ghost-muted" />}
                aria-label={gt("Hidden models")}
                aria-pressed={filter === "hidden"}
                onClick={() => toggle("hidden")}
              >
                <EyeSlash aria-hidden="true" />
              </TooltipTrigger>
              <TooltipPopup>{gt("Hidden models")}</TooltipPopup>
            </Tooltip>
          </div>
        )}
        <SettingsPager range={range} onChange={setPage} />
      </div>
      {matches.length ? (
        matches.slice(range.start, range.end).map(children)
      ) : (
        <p
          role="status"
          className="py-3 text-center text-(length:--ex-text-caption) text-(--ex-text-muted)"
        >
          <T>No matching models</T>
        </p>
      )}
    </div>
  );
}

export function ModelPreferenceSelect({
  models,
  value,
  selectedLabel,
  ariaLabel,
  disabled,
  onSelect,
  clear,
}: {
  readonly models: readonly ModelOption[];
  readonly value: string;
  readonly selectedLabel: ReactNode;
  readonly ariaLabel: string;
  readonly disabled: boolean;
  readonly onSelect: (model: ModelOption) => void;
  readonly clear?: { readonly value: string; readonly onClick: () => void };
}) {
  const [open, setOpen] = useState(false);
  if (models.length <= PAGE_SIZE) {
    const options = models.map((model) => ({
      value: providerModelKey(model),
      label: (
        <T>
          <Var>{model.label}</Var> (<Var>{model.providerName}</Var>)
        </T>
      ),
    }));
    return (
      <SettingsSelect
        ariaLabel={ariaLabel}
        disabled={disabled}
        value={value}
        size="xs"
        triggerSlot="model-preference"
        selectedLabel={selectedLabel}
        options={clear ? [{ value: clear.value, label: <T>None</T> }, ...options] : options}
        onValueChange={(next) => {
          if (next === clear?.value) return clear.onClick();
          const model = models.find((item) => providerModelKey(item) === next);
          if (model) onSelect(model);
        }}
      />
    );
  }
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const model of models) {
    if (labels.has(model.label)) duplicates.add(model.label);
    labels.add(model.label);
  }
  const multipleSources = models.some((model) => model.providerName !== models[0]?.providerName);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        aria-label={ariaLabel}
        render={<Button size="sm" variant="ghost-muted" />}
      >
        {selectedLabel}
        <CaretDown aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPopup align="end" width="lg" padding="compact" aria-label={ariaLabel}>
        <div data-slot="model-preference-picker">
          {clear && (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => {
                clear.onClick();
                setOpen(false);
              }}
            >
              <T>None</T>
            </Button>
          )}
          <ModelCatalog models={models}>
            {(model) => (
              <Tooltip key={providerModelKey(model)}>
                <TooltipTrigger
                  render={<button type="button" />}
                  aria-pressed={providerModelKey(model) === value}
                  onClick={() => {
                    onSelect(model);
                    setOpen(false);
                  }}
                >
                  <span className="min-w-0 truncate">
                    {model.label}
                    {duplicates.has(model.label) ? (
                      <span className="block truncate text-(length:--ex-text-micro) text-(--ex-text-muted)">
                        {model.providerName} · {model.id}
                      </span>
                    ) : multipleSources ? (
                      <span className="ml-2 text-(length:--ex-text-caption) text-(--ex-text-muted)">
                        {model.providerName}
                      </span>
                    ) : null}
                  </span>
                  {providerModelKey(model) === value && <Check size={14} aria-hidden="true" />}
                </TooltipTrigger>
                <TooltipPopup variant="code">
                  {model.providerName} · {model.id}
                </TooltipPopup>
              </Tooltip>
            )}
          </ModelCatalog>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
