import { T, Var, useGT, useLocale } from "gt-react";
import { useState } from "react";
import type { BackupManageRequest, BackupManageResult } from "@exodus/contracts/host";
import { FormSection } from "~/ui/form/FormSection";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { formatBytes } from "~/ui/formatBytes";
import { SettingsDisclosure, SettingsSelect } from "../../fields/SettingsFields";
import type { SettingsSurfaceProps } from "../../settingsSurfaceProps";

import type { BackupSettingsActions } from "./backupActions";
import { StorageBreakdown } from "./StorageBreakdown";

export function BackupLibrary({
  actions,
  data,
  run,
  choose,
  diagnostics,
  onReclaimDatabase,
  busy,
}: {
  actions: BackupSettingsActions;
  data: BackupManageResult;
  run: (request: BackupManageRequest) => Promise<void>;
  choose: (path: string) => void;
  diagnostics: SettingsSurfaceProps["diagnostics"] | undefined;
  onReclaimDatabase: (() => void) | undefined;
  busy: boolean;
}) {
  const locale = useLocale();
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [folder, setFolder] = useState(data.schedule?.folder ?? "");
  const [days, setDays] = useState(data.schedule?.days ?? 1);
  const [keep, setKeep] = useState(data.schedule?.keep ?? 5);
  const [failed, setFailed] = useState(false);
  const [custom, setCustom] = useState(![1, 7].includes(days));
  return (
    <fieldset disabled={busy} className="min-w-0 mb-7 space-y-5 text-(length:--ex-text-ui)">
      <FormSection title={<T>Local storage</T>}>
        <StorageBreakdown data={data} database={diagnostics?.sqliteSizeLabel} />
        <div className="flex flex-wrap gap-2">
          {data.cache && data.cache.eligible > 0 && (
            <Button
              size="xs"
              variant="secondary"
              onClick={() => void run({ confirmed: true, action: "clearCache" })}
            >
              <T>Clear expired cache</T>
            </Button>
          )}
          {diagnostics?.canReclaimDatabase && onReclaimDatabase && (
            <Button size="xs" variant="secondary" onClick={onReclaimDatabase}>
              <T>Reclaim space</T>
            </Button>
          )}
          {actions.openCompanionFiles && (
            <Button size="xs" variant="ghost-muted" onClick={actions.openCompanionFiles}>
              <T>Companion files</T>
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => void run({ confirmed: true, action: "inspect" })}
          >
            <T>Refresh</T>
          </Button>
        </div>
      </FormSection>
      <SettingsDisclosure
        summary={
          data.schedule ? (
            <T>
              Automatic backup · every <Var>{data.schedule.days}</Var> days
            </T>
          ) : (
            <T>Automatic backup · off</T>
          )
        }
      >
        <form
          className="grid gap-3 justify-items-start py-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run({
              confirmed: true,
              action: "schedule",
              schedule: { folder: folder.trim(), days, keep },
            });
          }}
        >
          <p>
            <T>
              While this host runs, save unencrypted backups without credentials. Only automatic
              copies in this folder count toward retention.
            </T>
          </p>
          <label className="grid w-full gap-1">
            <T>Existing host folder</T>
            <Input required value={folder} onChange={(e) => setFolder(e.target.value)} />
          </label>
          {actions.pickFolder && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() =>
                void actions.pickFolder!()
                  .then((p) => {
                    if (p) setFolder(p);
                  })
                  .catch(() => setFailed(true))
              }
            >
              <T>Choose folder</T>
            </Button>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1">
              <T>Frequency</T>
              <SettingsSelect
                ariaLabel={gt("Frequency")}
                disabled={busy}
                value={custom ? "custom" : String(days)}
                options={[
                  ["1", gt("Daily")],
                  ["7", gt("Weekly")],
                  ["custom", gt("Custom")],
                ]}
                onValueChange={(value) => {
                  setCustom(value === "custom");
                  if (value !== "custom") setDays(Number(value));
                }}
              />
            </div>
            {custom && (
              <label className="grid w-24 gap-1">
                <T>Days</T>
                <Input
                  type="number"
                  required
                  min={1}
                  max={365}
                  value={days || ""}
                  onChange={(e) => setDays(Number(e.target.value))}
                />
              </label>
            )}
            <label className="grid w-32 gap-1">
              <T>Copies to keep</T>
              <Input
                type="number"
                required
                min={1}
                max={100}
                value={keep || ""}
                onChange={(e) => setKeep(Number(e.target.value))}
              />
            </label>
          </div>
          <Button type="submit" size="xs" variant="secondary">
            <T>Save schedule</T>
          </Button>
          {data.schedule && (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => void run({ confirmed: true, action: "schedule", schedule: null })}
            >
              <T>Turn off</T>
            </Button>
          )}
        </form>
      </SettingsDisclosure>
      {data.lastRestore && (
        <p className="break-all">
          <T>Last restore</T> · {data.lastRestore}
        </p>
      )}
      {data.history.length > 0 && (
        <FormSection title={<T>Backup history</T>}>
          {data.history.slice(0, expanded ? undefined : 3).map((h) => (
            <SettingsDisclosure
              key={h.id}
              summary={
                <>
                  {new Date(h.createdAt).toLocaleString(locale)} · {formatBytes(h.bytes)} ·{" "}
                  {h.automatic ? <T>Automatic</T> : <T>Manual</T>} ·{" "}
                  {h.encrypted ? <T>Encrypted</T> : <T>Unencrypted</T>}
                </>
              }
            >
              <p className="break-all py-2">{h.archivePath}</p>
              <Button size="xs" variant="secondary" onClick={() => choose(h.archivePath)}>
                <T>Review for restore</T>
              </Button>
              {actions.revealArchive && (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={() =>
                    void actions.revealArchive!(h.archivePath).catch(() => setFailed(true))
                  }
                >
                  <T>Show in folder</T>
                </Button>
              )}
              {h.automatic &&
                (deleting === h.id ? (
                  <>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => void run({ confirmed: true, action: "delete", id: h.id })}
                    >
                      <T>Confirm deletion</T>
                    </Button>
                    <Button size="xs" variant="ghost-muted" onClick={() => setDeleting(null)}>
                      <T>Cancel</T>
                    </Button>
                  </>
                ) : (
                  <Button size="xs" variant="ghost-muted" onClick={() => setDeleting(h.id)}>
                    <T>Delete</T>
                  </Button>
                ))}
            </SettingsDisclosure>
          ))}
          {data.history.length > 3 && (
            <Button size="xs" variant="ghost-muted" onClick={() => setExpanded(!expanded)}>
              {expanded ? <T>Show less</T> : <T>Show all</T>}
            </Button>
          )}
        </FormSection>
      )}
      {failed && (
        <p role="alert">
          <T>Could not open the host folder.</T>
        </p>
      )}
    </fieldset>
  );
}
