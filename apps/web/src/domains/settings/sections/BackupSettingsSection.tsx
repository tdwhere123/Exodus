import type {
  BackupCreateRequest,
  BackupCreateResult,
  BackupManifestSummary,
  BackupVerifyRequest,
  BackupVerifyResult,
} from "@exodus/contracts/host";
import { T, Var, useGT, useLocale } from "gt-react";
import { useId, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { randomUUID } from "~/host/identity/clientIds";
import { FormSection } from "~/ui/form/FormSection";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { withUiCleanup } from "~/ui/withUiCleanup";

export interface BackupSettingsActions {
  readonly create: (request: BackupCreateRequest) => Promise<BackupCreateResult>;
  readonly verify: (request: BackupVerifyRequest) => Promise<BackupVerifyResult>;
}

const isAbs = (p: string) => p.startsWith("/") || /^[a-z]:[\\/]|^\\\\[^\\]/iu.test(p);
const archivePath = (dir: string) =>
  `${dir.replace(/[\\/]+$/u, "")}${dir.startsWith("/") ? "/" : "\\"}Exodus-${randomUUID()}.exodus-backup.tar.gz`;

const Fld = ({
  id,
  label,
  ...rest
}: { id: string; label: ReactNode } & ComponentProps<typeof Input>) => (
  <>
    <label className="block" htmlFor={id}>
      {label}
    </label>
    <Input id={id} {...rest} />
  </>
);

const Chk = (p: {
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
}) => (
  <label className="flex gap-2">
    <input
      type="checkbox"
      checked={p.checked}
      disabled={p.disabled}
      onChange={(e) => p.onChange(e.target.checked)}
    />
    {p.children}
  </label>
);

function Manifest({ manifest }: { readonly manifest: BackupManifestSummary }) {
  const locale = useLocale();
  const ts = manifest.createdAt === undefined ? NaN : Date.parse(manifest.createdAt);
  const date = Number.isFinite(ts)
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(ts)
    : "-";
  const row = (label: ReactNode, val: ReactNode) => (
    <>
      <dt>{label}</dt>
      <dd>{val}</dd>
    </>
  );
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      {row(
        <T>Backup date</T>,
        Number.isFinite(ts) ? <time dateTime={manifest.createdAt}>{date}</time> : "-",
      )}
      {row(<T>Archive format</T>, manifest.formatVersion)}
      {row(<T>Database migration</T>, manifest.databaseMigrationHead)}
      {row(<T>Files</T>, manifest.fileCount)}
      {row(
        <T>Credentials</T>,
        manifest.credentialsIncluded ? (
          <T>Encrypted in this archive</T>
        ) : (
          <T>Not in this archive</T>
        ),
      )}
    </dl>
  );
}

function Preview({ preview }: { readonly preview: BackupVerifyResult["restorePreview"] }) {
  if (!preview || !preview.databasePresent || preview.projects.length === 0)
    return (
      <p>
        {!preview ? (
          <T>
            This host did not return a folder preview. Check the destination folders yourself before
            restoring.
          </T>
        ) : !preview.databasePresent ? (
          <T>This archive does not contain a database to check for project folders.</T>
        ) : (
          <T>No project folders are recorded in this archive.</T>
        )}
      </p>
    );
  const statusLabel = (st: string) =>
    st === "present" ? (
      <T>Folder exists</T>
    ) : st === "missing" ? (
      <T>Folder missing; add a path mapping</T>
    ) : st === "conflict" ? (
      <T>Two original folders point to this destination</T>
    ) : (
      <T>Folder unavailable for a local check</T>
    );
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">
        <T>Project folders on the selected host</T>
      </h3>
      {preview.truncated ? (
        <p>
          <T>
            Only the first 500 project folders were checked. Check the remaining folders before
            restoring.
          </T>
        </p>
      ) : null}
      <ul className="max-h-48 space-y-2 overflow-auto text-sm">
        {preview.projects.map((p) => (
          <li key={p.projectId} className="space-y-1">
            <p className="break-all">
              <code>{p.originalPath}</code>
              {p.targetPath !== p.originalPath ? (
                <>
                  {" "}
                  → <code>{p.targetPath}</code>
                </>
              ) : null}
            </p>
            <p>{statusLabel(p.status)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

const SecBtn = (bp: ComponentProps<typeof Button>) => (
  <Button type="button" variant="secondary" {...bp} />
);

const INIT = {
  task: null as "create" | "verify" | null,
  notice: null as { kind: "create" | "verify"; text: string } | null,
  folder: "",
  includePi: false,
  includeSecrets: false,
  exportPassphrase: "",
  confirmPassphrase: "",
  created: null as BackupCreateResult | null,
  archive: "",
  verifyPassphrase: "",
  verified: null as BackupVerifyResult | null,
  showRestore: false,
  restoreConfirmed: false,
  checkedRemaps: null as string | null,
  oldPath: "",
  newPath: "",
  remaps: [] as ReadonlyArray<{ from: string; to: string }>,
};

export function BackupSettingsSection({
  actions,
  environmentLabel,
}: {
  readonly actions: BackupSettingsActions | undefined;
  readonly environmentLabel: string | undefined;
}) {
  const gt = useGT();
  const id = useId();
  const busy = useRef(false);
  const [s, setS] = useState(INIT);
  const patch = (u: Partial<typeof INIT>) => setS((c) => ({ ...c, ...u }));
  const resProps = (
    k:
      | "folder"
      | "exportPassphrase"
      | "confirmPassphrase"
      | "archive"
      | "verifyPassphrase"
      | "oldPath"
      | "newPath",
    reset?: Partial<typeof INIT>,
  ) => ({
    value: s[k],
    onChange: (e: { target: { value: string } }) => patch({ ...reset, [k]: e.target.value }),
  });

  async function runTask(
    kind: "create" | "verify",
    err: string | null,
    fn: () => Promise<void>,
    reset: Partial<typeof INIT>,
    errText: string,
  ) {
    patch(
      kind === "create"
        ? { notice: null, created: null }
        : { notice: null, restoreConfirmed: false, checkedRemaps: null },
    );
    if (err) return patch({ notice: { kind, text: err } });
    if (!actions || busy.current) return;
    busy.current = true;
    patch({ task: kind });
    return withUiCleanup(
      async () => {
        try {
          await fn();
        } catch {
          patch({ notice: { kind, text: errText } });
        }
      },
      () => ((busy.current = false), patch({ ...reset, task: null })),
    );
  }

  const create = () =>
    runTask(
      "create",
      !isAbs(s.folder.trim())
        ? gt("Enter an absolute folder path on the selected host.")
        : s.includeSecrets && s.exportPassphrase.trim().length < 12
          ? gt("Use a passphrase with at least 12 non-padding characters.")
          : s.includeSecrets && s.exportPassphrase !== s.confirmPassphrase
            ? gt("The passphrases do not match.")
            : null,
      async () =>
        patch({
          created: await actions!.create({
            confirmed: true,
            outputPath: archivePath(s.folder.trim()),
            includePiAgent: s.includePi,
            includeSecrets: s.includeSecrets,
            ...(s.includeSecrets ? { passphrase: s.exportPassphrase } : {}),
          }),
        }),
      { exportPassphrase: "", confirmPassphrase: "" },
      gt(
        "Could not create the backup. Check the host connection and choose a writable folder outside the Exodus data directory.",
      ),
    );

  const verify = () =>
    runTask(
      "verify",
      isAbs(s.archive.trim())
        ? null
        : gt("Enter the absolute path to the backup archive on the selected host."),
      async () =>
        patch({
          verified: await actions!.verify({
            confirmed: true,
            archivePath: s.archive.trim(),
            restorePreview: { remap: s.remaps },
            ...(s.verifyPassphrase ? { passphrase: s.verifyPassphrase } : {}),
          }),
          checkedRemaps: JSON.stringify(s.remaps),
        }),
      { verifyPassphrase: "" },
      gt(
        "Verification or folder preview failed. Check the archive, any path mappings, and the passphrase. No data was restored.",
      ),
    );

  if (!actions)
    return (
      <FormSection
        title={<T>Unavailable</T>}
        description={<T>Connect to a host you administer to manage its backups.</T>}
      />
    );

  const vp = s.verified?.restorePreview;
  const cur = s.verified !== null && s.checkedRemaps === JSON.stringify(s.remaps);
  const conflict = vp?.projects.some((p) => p.status === "conflict") ?? false;
  const remapArg = s.remaps.map(({ from, to }) => `${from}=${to}`).join("::");
  const cmd = [
    'exodus backup restore --base-dir "<restore-directory>" --archive "<archive-path>"',
    s.remaps.length > 0 ? '--remap "<path-mappings>"' : "",
    s.verified?.manifest.credentialsIncluded ? "--passphrase-stdin" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const canRemap =
    s.task === null &&
    isAbs(s.oldPath.trim()) &&
    isAbs(s.newPath.trim()) &&
    ![s.oldPath, s.newPath].some((p) => /[=\0\r\n]|::/u.test(p));

  const statusP = (kind: "create" | "verify", activeLabel: ReactNode) => (
    <>
      {s.task === kind ? <p role="status">{activeLabel}</p> : null}
      {s.notice?.kind === kind ? <p role="alert">{s.notice.text}</p> : null}
    </>
  );

  return (
    <>
      <FormSection title={<T>Create backup</T>}>
        <p>
          <T>
            Backs up the host SQLite database, personas, attachments, workflows, settings, and
            Spaces.
          </T>
        </p>
        {environmentLabel ? (
          <p>
            <T>
              Selected host: <Var>{environmentLabel}</Var>
            </T>
          </p>
        ) : null}
        <p>
          <T>
            Paths are on the selected host, not necessarily on this device. The archive must be
            saved outside the Exodus data directory.
          </T>
        </p>
        <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), void create())}>
          <fieldset className="space-y-3" disabled={s.task !== null}>
            <Fld
              id={`${id}-folder`}
              label={<T>Destination folder</T>}
              {...resProps("folder")}
              required
            />
            <Chk checked={s.includePi} onChange={(includePi) => patch({ includePi })}>
              <T>Include Pi sessions and model settings</T>
            </Chk>
            <Chk
              checked={s.includeSecrets}
              onChange={(includeSecrets) =>
                patch({ includeSecrets, exportPassphrase: "", confirmPassphrase: "" })
              }
            >
              <T>Include encrypted credentials (off by default)</T>
            </Chk>
            {s.includeSecrets ? (
              <>
                <Fld
                  id={`${id}-export-pass`}
                  label={<T>Backup passphrase</T>}
                  type="password"
                  autoComplete="new-password"
                  {...resProps("exportPassphrase")}
                  required
                />
                <Fld
                  id={`${id}-confirm-pass`}
                  label={<T>Confirm passphrase</T>}
                  type="password"
                  autoComplete="new-password"
                  {...resProps("confirmPassphrase")}
                  required
                />
              </>
            ) : null}
            <Button type="submit" variant="secondary">
              <T>Export backup</T>
            </Button>
          </fieldset>
        </form>
        {statusP("create", <T>Creating backup…</T>)}
        {s.created ? (
          <div role="status">
            <p>
              <T>Backup saved at:</T> <code className="break-all">{s.created.archivePath}</code>
            </p>
            <Manifest manifest={s.created.manifest} />
          </div>
        ) : null}
      </FormSection>

      <FormSection title={<T>Verify and restore</T>}>
        <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), void verify())}>
          <fieldset className="space-y-3" disabled={s.task !== null}>
            <Fld
              id={`${id}-archive`}
              label={<T>Backup archive path</T>}
              {...resProps("archive", {
                verifyPassphrase: "",
                verified: null,
                showRestore: false,
                restoreConfirmed: false,
                checkedRemaps: null,
                remaps: [],
                oldPath: "",
                newPath: "",
              })}
              required
            />
            <Fld
              id={`${id}-verify-pass`}
              label={<T>Archive passphrase (if encrypted)</T>}
              type="password"
              autoComplete="off"
              {...resProps("verifyPassphrase", { restoreConfirmed: false })}
            />
            <Button type="submit" variant="secondary">
              <T>Verify archive</T>
            </Button>
          </fieldset>
        </form>
        {statusP("verify", <T>Verifying archive…</T>)}
        {s.verified ? (
          <div className="space-y-3">
            {s.checkedRemaps !== null ? (
              <>
                <p role="status">
                  <T>Archive verified. No data was restored.</T>
                </p>
                <Manifest manifest={s.verified.manifest} />
                {!s.verified.manifest.credentialsIncluded ? (
                  <p>
                    <T>
                      After a restore, sign back in to model providers and external accounts whose
                      credentials are not in this archive.
                    </T>
                  </p>
                ) : null}
              </>
            ) : null}
            <SecBtn
              aria-expanded={s.showRestore}
              aria-controls={`${id}-restore`}
              onClick={() => patch({ showRestore: !s.showRestore, restoreConfirmed: false })}
            >
              <T>Offline restore instructions</T>
            </SecBtn>
            <div id={`${id}-restore`} hidden={!s.showRestore} className="space-y-3">
              <p>
                <T>
                  Restoring can replace data in the chosen Exodus directory and saves a local
                  rollback snapshot first. Stop Exodus and its server for that directory before
                  restoring. Restart Exodus after the command succeeds.
                </T>
              </p>
              {cur ? (
                <Preview preview={vp} />
              ) : (
                <p role="status">
                  <T>Verify the archive again to check the current folder mappings.</T>
                </p>
              )}
              <p>
                <T>
                  Mappings point restored project records at folders on this host. They do not copy
                  or replace files in those folders.
                </T>
              </p>
              <div className="grid grid-cols-2 gap-2">
                <label htmlFor={`${id}-old`}>
                  <T>Original project path</T>
                </label>
                <label htmlFor={`${id}-new`}>
                  <T>New project path</T>
                </label>
                <Input id={`${id}-old`} {...resProps("oldPath")} />
                <Input id={`${id}-new`} {...resProps("newPath")} />
              </div>
              <SecBtn
                disabled={!canRemap}
                onClick={() => {
                  const from = s.oldPath.trim();
                  patch({
                    restoreConfirmed: false,
                    remaps: [
                      ...s.remaps.filter((m) => m.from !== from),
                      { from, to: s.newPath.trim() },
                    ],
                    oldPath: "",
                    newPath: "",
                  });
                }}
              >
                <T>Add path mapping</T>
              </SecBtn>
              {s.remaps.length > 0 ? (
                <>
                  <ul className="space-y-1">
                    {s.remaps.map(({ from, to }) => (
                      <li key={from} className="break-all">
                        <code>{from}</code> → <code>{to}</code>
                      </li>
                    ))}
                  </ul>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    disabled={s.task !== null}
                    onClick={() => patch({ remaps: [], restoreConfirmed: false })}
                  >
                    <T>Clear path mappings</T>
                  </Button>
                </>
              ) : null}
              {cur && conflict ? (
                <p role="alert">
                  <T>Resolve folder mapping conflicts before preparing the restore command.</T>
                </p>
              ) : null}
              {cur && !conflict ? (
                <Chk
                  checked={s.restoreConfirmed}
                  disabled={s.task !== null}
                  onChange={(restoreConfirmed) => patch({ restoreConfirmed })}
                >
                  <T>
                    I understand this is an offline restore and can replace data in the chosen
                    Exodus directory.
                  </T>
                </Chk>
              ) : null}
              {cur && !conflict && s.restoreConfirmed ? (
                <div className="space-y-2">
                  <p>
                    <T>
                      Choose a new directory to try the restore without replacing your current data.
                      Fill in the placeholders on the selected host; Settings will not run this
                      command.
                    </T>
                  </p>
                  <pre className="overflow-x-auto">
                    <code>{cmd}</code>
                  </pre>
                  <p className="break-all">
                    <T>Backup archive path</T>: <code>{s.archive.trim()}</code>
                  </p>
                  {remapArg ? (
                    <p className="break-all">
                      <T>Supply the following value as one argument to</T> <code>--remap</code>:{" "}
                      <code>{remapArg}</code>
                    </p>
                  ) : null}
                  {s.verified.manifest.credentialsIncluded ? (
                    <p>
                      <T>
                        Supply the passphrase through standard input, not as a command-line
                        argument.
                      </T>
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </FormSection>
    </>
  );
}
