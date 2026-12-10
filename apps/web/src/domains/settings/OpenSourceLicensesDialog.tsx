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

interface ThirdPartyLicenseItem {
  readonly name: string;
  readonly version: string | null;
  readonly license: string;
  readonly noticeText: string;
  readonly sourceUrl: string | null;
}

interface OpenSourceLicensesDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly loadLicenses?: (() => Promise<ReadonlyArray<ThirdPartyLicenseItem>>) | undefined;
}

async function fetchDefaultLicenses(): Promise<ReadonlyArray<ThirdPartyLicenseItem>> {
  const res = await fetch("/third-party-licenses.json");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = (await res.json()) as { entries?: ReadonlyArray<Record<string, unknown>> } | null;
  if (!payload || !Array.isArray(payload.entries)) return [];
  return payload.entries
    .filter((e) => typeof e.name === "string" && e.name.trim().length > 0)
    .map((e) => ({
      name: String(e.name),
      version: typeof e.version === "string" ? e.version : null,
      license: typeof e.license === "string" ? e.license : "Unknown",
      noticeText: typeof e.noticeText === "string" ? e.noticeText : "",
      sourceUrl: typeof e.sourceUrl === "string" ? e.sourceUrl : null,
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

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads static third-party license manifest only when the user opens the modal
  useEffect(() => {
    if (!open || status !== "idle") return;
    let cancelled = false;
    void loadLicenses().then(
      (items) => !cancelled && (setEntries(items), setStatus("ready")),
      () => !cancelled && setStatus("error"),
    );
    return () => {
      cancelled = true;
    };
  }, [open, status, loadLicenses]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? entries.filter((e) =>
        [e.name, e.license, e.version ?? ""].some((v) => v.toLowerCase().includes(q)),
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
          <div className="flex min-h-0 flex-col gap-3" data-slot="licenses-dialog-body">
            <div
              className="flex items-center gap-2 text-(--ex-text-muted)"
              data-slot="licenses-search-row"
            >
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

            {open && status === "idle" ? (
              <p
                className="m-0 text-(length:--ex-text-caption) text-(--ex-text-muted)"
                data-slot="settings-state-description"
              >
                <T>Loading open-source notices…</T>
              </p>
            ) : status === "error" ? (
              <div data-slot="settings-state-surface" role="alert">
                <p
                  className="m-0 text-(length:--ex-text-caption) text-(--ex-text-muted)"
                  data-slot="settings-state-description"
                >
                  <T>Could not load third-party license notices in this environment.</T>
                </p>
                <Button size="xs" variant="secondary" onClick={() => setStatus("idle")}>
                  <T>Retry</T>
                </Button>
              </div>
            ) : filtered.length === 0 ? (
              <p
                className="m-0 text-(length:--ex-text-caption) text-(--ex-text-muted)"
                data-slot="settings-state-description"
              >
                {entries.length === 0 ? (
                  <T>No third-party license notices were bundled in this build.</T>
                ) : (
                  <T>No packages match your filter.</T>
                )}
              </p>
            ) : (
              <div
                className="flex max-h-[52vh] min-w-0 flex-col gap-0.5 overflow-y-auto rounded-(--ex-radius-card) bg-(--ex-well-bg) p-1"
                data-slot="licenses-list"
              >
                {filtered.map((e) => {
                  const key = `${e.name}@${e.version ?? ""}`;
                  const exp = expandedKey === key;
                  return (
                    <div key={key} data-slot="license-row">
                      <button
                        type="button"
                        className="flex w-full cursor-pointer items-center gap-2 rounded-(--ex-radius-control) border-0 bg-transparent px-2.5 py-2.25 text-start text-(length:--ex-text-caption) text-(--ex-text) hover:bg-(--ex-hover-fill)"
                        data-slot="license-row-trigger"
                        aria-expanded={exp}
                        onClick={() => setExpandedKey(exp ? null : key)}
                      >
                        <CaretRight
                          size={12}
                          weight="regular"
                          aria-hidden="true"
                          data-slot="license-row-caret"
                          data-expanded={exp ? "" : undefined}
                        />
                        <span
                          className="min-w-0 flex-1 truncate font-medium"
                          data-slot="license-row-name"
                        >
                          {e.name}
                        </span>
                        {e.version ? (
                          <span data-slot="settings-mono-value">{e.version}</span>
                        ) : null}
                        <Badge size="sm" variant="secondary">
                          {e.license}
                        </Badge>
                      </button>
                      <RevealDisclosure open={exp}>
                        <div className="pt-1 pr-3.5 pb-3 pl-7" data-slot="license-row-notice">
                          {e.sourceUrl ? (
                            <p data-slot="settings-mono-value">{e.sourceUrl}</p>
                          ) : null}
                          <pre
                            className="mt-1.5 mb-0 max-h-55 overflow-auto rounded-(--ex-radius-control) bg-(--ex-surface) px-2.5 py-2 font-mono text-(length:--ex-text-micro) wrap-anywhere whitespace-pre-wrap text-(--ex-text-muted) tabular-nums"
                            data-slot="license-notice-text"
                          >
                            {e.noticeText || gt("No additional notice text provided.")}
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
