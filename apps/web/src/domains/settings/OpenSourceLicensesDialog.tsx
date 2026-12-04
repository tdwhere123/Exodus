import { T, useGT, Var } from "gt-react";
import { useEffect, useState } from "react";

import { CaretRight, MagnifyingGlass } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

export interface ThirdPartyLicenseItem {
  readonly name: string;
  readonly version: string | null;
  readonly license: string;
  readonly noticeText: string;
  readonly sourceUrl: string | null;
}

export interface OpenSourceLicensesDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Optional loader override for tests or custom environments. */
  readonly loadLicenses?: (() => Promise<ReadonlyArray<ThirdPartyLicenseItem>>) | undefined;
}

async function fetchDefaultLicenses(): Promise<ReadonlyArray<ThirdPartyLicenseItem>> {
  const response = await fetch("/third-party-licenses.json");
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const payload: unknown = await response.json();
  if (
    !payload ||
    typeof payload !== "object" ||
    !Array.isArray((payload as { entries?: unknown }).entries)
  ) {
    return [];
  }
  const entries = (payload as { entries: ReadonlyArray<Record<string, unknown>> }).entries;
  return entries
    .filter((entry) => typeof entry.name === "string" && entry.name.trim().length > 0)
    .map((entry) => ({
      name: String(entry.name),
      version: typeof entry.version === "string" ? entry.version : null,
      license: typeof entry.license === "string" ? entry.license : "Unknown",
      noticeText: typeof entry.noticeText === "string" ? entry.noticeText : "",
      sourceUrl: typeof entry.sourceUrl === "string" ? entry.sourceUrl : null,
    }));
}

export function OpenSourceLicensesDialog({
  open,
  onOpenChange,
  loadLicenses = fetchDefaultLicenses,
}: OpenSourceLicensesDialogProps) {
  const gt = useGT();
  const [status, setStatus] = useState<"idle" | "ready" | "error">("idle");
  const [entries, setEntries] = useState<ReadonlyArray<ThirdPartyLicenseItem>>([]);
  const [query, setQuery] = useState("");
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads the static third-party license manifest only when the user opens the modal
  useEffect(() => {
    if (!open || status !== "idle") return;
    let cancelled = false;
    void loadLicenses()
      .then((items) => {
        if (cancelled) return;
        setEntries(items);
        setStatus("ready");
      })
      .catch(() => {
        if (cancelled) return;
        setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [open, status, loadLicenses]);

  const isLoading = open && status === "idle";

  const normalizedQuery = query.trim().toLowerCase();
  const filtered = normalizedQuery
    ? entries.filter(
        (entry) =>
          entry.name.toLowerCase().includes(normalizedQuery) ||
          entry.license.toLowerCase().includes(normalizedQuery) ||
          (entry.version?.toLowerCase().includes(normalizedQuery) ?? false),
      )
    : entries;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Open-source licenses</T>
          </DialogTitle>
          <DialogDescription>
            <T>Third-party packages and notices bundled with Exodus.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div data-slot="licenses-dialog-body">
            <div data-slot="licenses-search-row">
              <MagnifyingGlass size={14} weight="regular" aria-hidden="true" />
              <Input
                size="sm"
                value={query}
                aria-label={gt("Search open-source licenses")}
                placeholder={gt("Filter by package or license…")}
                onValueChange={setQuery}
              />
              {status === "ready" ? (
                <span data-slot="settings-mono-value">
                  <T>
                    <Var>{filtered.length}</Var> / <Var>{entries.length}</Var>
                  </T>
                </span>
              ) : null}
            </div>

            {isLoading ? (
              <p data-slot="settings-state-description">
                <T>Loading open-source notices…</T>
              </p>
            ) : status === "error" ? (
              <div data-slot="settings-state-surface" role="alert">
                <p data-slot="settings-state-description">
                  <T>Could not load third-party license notices in this environment.</T>
                </p>
                <Button size="xs" variant="secondary" onClick={() => setStatus("idle")}>
                  <T>Retry</T>
                </Button>
              </div>
            ) : filtered.length === 0 ? (
              <p data-slot="settings-state-description">
                {entries.length === 0 ? (
                  <T>No third-party license notices were bundled in this build.</T>
                ) : (
                  <T>No packages match your filter.</T>
                )}
              </p>
            ) : (
              <div data-slot="licenses-list">
                {filtered.map((entry) => {
                  const key = `${entry.name}@${entry.version ?? ""}`;
                  const expanded = expandedKey === key;
                  return (
                    <div key={key} data-slot="license-row">
                      <button
                        type="button"
                        data-slot="license-row-trigger"
                        aria-expanded={expanded}
                        onClick={() => setExpandedKey(expanded ? null : key)}
                      >
                        <CaretRight
                          size={12}
                          weight="regular"
                          aria-hidden="true"
                          data-slot="license-row-caret"
                          data-expanded={expanded ? "" : undefined}
                        />
                        <span data-slot="license-row-name">{entry.name}</span>
                        {entry.version ? (
                          <span data-slot="settings-mono-value">{entry.version}</span>
                        ) : null}
                        <Badge size="sm" variant="secondary">
                          {entry.license}
                        </Badge>
                      </button>
                      <RevealDisclosure open={expanded}>
                        <div data-slot="license-row-notice">
                          {entry.sourceUrl ? (
                            <p data-slot="settings-mono-value">{entry.sourceUrl}</p>
                          ) : null}
                          <pre data-slot="license-notice-text">
                            {entry.noticeText || gt("No additional notice text provided.")}
                          </pre>
                        </div>
                      </RevealDisclosure>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button type="button" size="sm" variant="ghost" />}>
            <T>Close</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
