import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  Check,
  DotsThree,
  File,
  MagnifyingGlass,
  SlidersHorizontal,
  TerminalWindow,
} from "../ui/icons";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../ui/overlays/alert-dialog";
import {
  Command,
  CommandDialog,
  CommandDialogPopup,
  CommandDialogTrigger,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "../ui/overlays/command";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/overlays/dialog";
import {
  FindBar,
  collectDomFindRanges,
  stepFindIndex,
  syncDomFindHighlights,
} from "../ui/overlays/FindBar";
import {
  FloatingDetailsCard,
  FloatingDetailsControl,
  FloatingDetailsMoreButton,
} from "../ui/overlays/FloatingDetailsCard";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/overlays/menu";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/overlays/popover";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  SheetTrigger,
} from "../ui/overlays/sheet";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/overlays/tooltip";
import { Badge } from "../ui/primitives/badge";
import { Button } from "../ui/primitives/button";
import { Checkbox } from "../ui/primitives/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/primitives/input-group";
import { Kbd, KbdGroup } from "../ui/primitives/kbd";
import { Radio, RadioGroup } from "../ui/primitives/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/primitives/select";
import { Switch } from "../ui/primitives/switch";
import { Textarea } from "../ui/primitives/textarea";
import { Toggle, ToggleGroup } from "../ui/primitives/toggle-group";
import type { GalleryViewport } from "./galleryRegistry";

const COMMAND_ITEMS = [
  { id: "open-file", label: msg("Open workspace settings") },
  { id: "toggle-details", label: msg("Toggle floating details card") },
  { id: "find-text", label: msg("Find in conversation") },
] as const;

export function UiPrimitivesSection({ interactive }: { readonly interactive: boolean }) {
  const gt = useGT();
  const [checked, setChecked] = useState(true);
  const [switchOn, setSwitchOn] = useState(true);
  const [channel, setChannel] = useState("main");
  const [plan, setPlan] = useState("fast");
  const [alignment, setAlignment] = useState<string[]>(["left"]);

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-(--ex-border) bg-(--ex-surface) p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-(color:--ex-text)">
          <T>Primitives</T>
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="default">
            <T>Primary</T>
          </Badge>
          <Badge variant="info">
            <T>Info</T>
          </Badge>
          <Badge variant="success">
            <T>Ready</T>
          </Badge>
          <Badge variant="warning">
            <T>Queued</T>
          </Badge>
          <Badge variant="outline">v1</Badge>
          <KbdGroup>
            <Kbd variant="outline">Cmd</Kbd>
            <Kbd variant="outline">K</Kbd>
          </KbdGroup>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="default">
          <T>Save changes</T>
        </Button>
        <Button size="sm" variant="outline">
          <T>Secondary</T>
        </Button>
        <Button size="sm" variant="secondary">
          <T>Subtle</T>
        </Button>
        <Button size="sm" variant="ghost">
          <T>Ghost</T>
        </Button>
        <Button size="sm" variant="destructive-outline">
          <T>Reset</T>
        </Button>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <MagnifyingGlass aria-hidden className="size-4" />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={gt("Filter controls")}
              placeholder={gt("Filter controls")}
            />
          </InputGroup>
          <Textarea
            rows={2}
            aria-label={gt("Notes preview")}
            placeholder={gt("Write a concise note...")}
          />
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Select value={channel} onValueChange={(next) => next && setChannel(next)}>
              <SelectTrigger size="sm" className="w-40" aria-label={gt("Select channel")}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="main">
                  <T>Main timeline</T>
                </SelectItem>
                <SelectItem value="room">
                  <T>Study room</T>
                </SelectItem>
                <SelectItem value="worker">
                  <T>Background worker</T>
                </SelectItem>
              </SelectPopup>
            </Select>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-(color:--ex-text)">
              <Checkbox checked={checked} onCheckedChange={(next) => setChecked(Boolean(next))} />
              <T>Sync state</T>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-(color:--ex-text)">
              <Switch
                size="sm"
                checked={switchOn}
                onCheckedChange={(next) => setSwitchOn(Boolean(next))}
              />
              <T>Compact mode</T>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <RadioGroup
              aria-label={gt("Response speed")}
              className="flex-row gap-4"
              value={plan}
              onValueChange={(next) => setPlan(String(next))}
            >
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
                <Radio value="fast" />
                <T>Fast</T>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
                <Radio value="balanced" />
                <T>Balanced</T>
              </label>
            </RadioGroup>

            <ToggleGroup
              aria-label={gt("Density controls")}
              value={alignment}
              onValueChange={(next) => next.length > 0 && setAlignment(next)}
            >
              <Toggle value="left">
                <T>List</T>
              </Toggle>
              <Toggle value="grid">
                <T>Grid</T>
              </Toggle>
            </ToggleGroup>
          </div>

          {interactive ? (
            <p className="text-xs text-(color:--ex-text-muted)">
              <T>Channel set to</T>: <span className="font-mono">{channel}</span>
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export function UiOverlaysSection({ viewport }: { readonly viewport: GalleryViewport }) {
  const gt = useGT();
  const translate = useMessages();
  const [menuAutoPin, setMenuAutoPin] = useState(true);
  const [findOpen, setFindOpen] = useState(true);
  const [query, setQuery] = useState("surface");
  const [activeMatch, setActiveMatch] = useState(0);
  const [matchCount, setMatchCount] = useState(0);
  const [moreRows, setMoreRows] = useState(false);
  const [cardModeOverride, setCardModeOverride] = useState<"docked" | "popover" | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const findScopeRef = useRef<HTMLDivElement | null>(null);

  const translatedCommands = COMMAND_ITEMS.map((item) => ({
    id: item.id,
    label: translate(item.label),
  }));

  const effectiveMode = cardModeOverride ?? (viewport === "narrow" ? "popover" : "docked");

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- updates DOM find highlights and match count from sample prose
  useEffect(() => {
    const scope = findScopeRef.current;
    if (!scope || !findOpen) {
      syncDomFindHighlights([], 0);
      setMatchCount(0);
      return;
    }
    const ranges = collectDomFindRanges(scope, query);
    setMatchCount(ranges.length);
    const bounded = ranges.length > 0 ? activeMatch % ranges.length : 0;
    syncDomFindHighlights(ranges, bounded);
    return () => syncDomFindHighlights([], 0);
  }, [activeMatch, findOpen, query]);

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-(--ex-border) bg-(--ex-surface) p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-(color:--ex-text)">
          <T>Overlays & Floating Patterns</T>
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger render={<Button size="xs" variant="outline" />}>
                <T>Hover hint</T>
              </TooltipTrigger>
              <TooltipPopup variant="glass">
                <T>Frosted tooltip</T>
              </TooltipPopup>
            </Tooltip>
          </TooltipProvider>

          <Popover>
            <PopoverTrigger render={<Button size="xs" variant="outline" />}>
              <T>Popover</T>
            </PopoverTrigger>
            <PopoverPopup width="sm">
              <PopoverTitle>
                <T>Compact popover</T>
              </PopoverTitle>
              <p className="mt-1.5 text-xs text-(color:--ex-text-muted)">
                <T>Glass popover backed by semantic surface tokens.</T>
              </p>
            </PopoverPopup>
          </Popover>

          <Menu>
            <MenuTrigger render={<Button size="xs" variant="outline" />}>
              <DotsThree aria-hidden className="size-4" />
              <T>Menu</T>
            </MenuTrigger>
            <MenuPopup>
              <MenuItem>
                <File aria-hidden />
                <T>Open inspector</T>
              </MenuItem>
              <MenuCheckboxItem
                variant="switch"
                checked={menuAutoPin}
                onCheckedChange={(next) => setMenuAutoPin(Boolean(next))}
              >
                <T>Pin card</T>
              </MenuCheckboxItem>
              <MenuSeparator />
              <MenuItem variant="destructive">
                <T>Clear cache</T>
              </MenuItem>
            </MenuPopup>
          </Menu>

          <Dialog>
            <DialogTrigger render={<Button size="xs" variant="outline" />}>
              <T>Dialog</T>
            </DialogTrigger>
            <DialogPopup>
              <DialogHeader>
                <DialogTitle>
                  <T>Workspace confirmation</T>
                </DialogTitle>
                <DialogDescription>
                  <T>Centered modal with retained content transition.</T>
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button size="sm" variant="outline" />}>
                  <T>Cancel</T>
                </DialogClose>
                <DialogAction size="sm">
                  <T>Confirm</T>
                </DialogAction>
              </DialogFooter>
            </DialogPopup>
          </Dialog>

          <AlertDialog>
            <AlertDialogTrigger render={<Button size="xs" variant="outline" />}>
              <T>Alert dialog</T>
            </AlertDialogTrigger>
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  <T>Discard draft?</T>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  <T>Pending changes inside this sandbox will be cleared.</T>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button size="sm" variant="outline" />}>
                  <T>Keep</T>
                </AlertDialogClose>
                <AlertDialogAction size="sm">
                  <T>Continue</T>
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>

          <Sheet>
            <SheetTrigger render={<Button size="xs" variant="outline" />}>
              <T>Sheet</T>
            </SheetTrigger>
            <SheetPopup side="right">
              <SheetHeader>
                <SheetTitle>
                  <T>Side drawer</T>
                </SheetTitle>
                <SheetDescription>
                  <T>Slide-over inspection panel.</T>
                </SheetDescription>
              </SheetHeader>
            </SheetPopup>
          </Sheet>

          <CommandDialog>
            <CommandDialogTrigger render={<Button size="xs" variant="outline" />}>
              <T>Command</T>
            </CommandDialogTrigger>
            <CommandDialogPopup>
              <Command items={translatedCommands}>
                <CommandInput placeholder={gt("Run command...")} />
                <CommandList>
                  <CommandEmpty>
                    <T>No matching actions.</T>
                  </CommandEmpty>
                  <CommandGroup>
                    <CommandGroupLabel>
                      <T>Actions</T>
                    </CommandGroupLabel>
                    {translatedCommands.map((item) => (
                      <CommandItem key={item.id} value={item.label}>
                        {item.label}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </CommandDialogPopup>
          </CommandDialog>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex flex-col gap-3 rounded-lg border border-(--ex-border) bg-(--ex-canvas) p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-(color:--ex-text-muted)">
              <T>Find bar & CSS Highlight preview</T>
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                ref={anchorRef}
                onClick={() => {
                  if (effectiveMode === "popover") {
                    setPopoverOpen((v) => !v);
                  } else {
                    setCardModeOverride("popover");
                    setPopoverOpen(true);
                  }
                }}
              >
                {effectiveMode === "popover" ? <T>Toggle popover card</T> : <T>Open as popover</T>}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  setCardModeOverride(effectiveMode === "docked" ? "popover" : "docked")
                }
              >
                {effectiveMode === "docked" ? <T>Mode: Docked</T> : <T>Mode: Popover</T>}
              </Button>
              {!findOpen ? (
                <Button size="xs" variant="outline" onClick={() => setFindOpen(true)}>
                  <T>Open find</T>
                </Button>
              ) : null}
            </div>
          </div>

          <FindBar
            open={findOpen}
            query={query}
            matchCount={matchCount}
            activeIndex={activeMatch}
            ariaLabel={gt("Find in preview")}
            placeholder={gt("Search sample copy...")}
            onQueryChange={(next) => {
              setQuery(next);
              setActiveMatch(0);
            }}
            onNext={() => setActiveMatch((i) => stepFindIndex(i, matchCount, 1))}
            onPrevious={() => setActiveMatch((i) => stepFindIndex(i, matchCount, -1))}
            onClose={() => setFindOpen(false)}
          />

          <div
            ref={findScopeRef}
            className="rounded-md bg-(--ex-surface) p-2.5 text-xs leading-relaxed"
          >
            <T>
              Frosted floating surfaces keep context legible over busy workspaces. Each surface
              tracks theme contrast without mutating text nodes.
            </T>
          </div>
        </div>

        <FloatingDetailsCard
          open={effectiveMode === "docked" ? true : popoverOpen}
          onOpenChange={setPopoverOpen}
          mode={effectiveMode}
          anchor={anchorRef}
          ariaLabel={gt("Context details card")}
        >
          <div className="flex flex-col gap-0.5">
            <FloatingDetailsControl part="title" disabled>
              <SlidersHorizontal aria-hidden />
              <T>Session options</T>
            </FloatingDetailsControl>
            <FloatingDetailsControl>
              <TerminalWindow aria-hidden />
              <T>Attach runtime shell</T>
            </FloatingDetailsControl>
            <FloatingDetailsControl tone="primary">
              <Check aria-hidden />
              <T>Follow active branch</T>
            </FloatingDetailsControl>
            {moreRows ? (
              <FloatingDetailsControl tone="muted">
                <File aria-hidden />
                <T>Inspect workspace files</T>
              </FloatingDetailsControl>
            ) : null}
            <FloatingDetailsMoreButton
              expanded={moreRows}
              remaining={1}
              onToggle={() => setMoreRows((prev) => !prev)}
            />
          </div>
        </FloatingDetailsCard>
      </div>
    </section>
  );
}
