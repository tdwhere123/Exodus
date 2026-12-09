import type {
  BackupCreateRequest,
  BackupCreateResult,
  BackupManifestSummary,
  BackupVerifyRequest,
  BackupVerifyResult,
} from "@exodus/contracts/host";
import { T, Var, useGT, useLocale } from "gt-react";
import { useId, useRef, useState } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { randomUUID } from "~/host/identity/clientIds";
import { FormSection } from "~/ui/form/FormSection";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

export interface BackupSettingsActions {
  readonly create: (request: BackupCreateRequest) => Promise<BackupCreateResult>;
  readonly verify: (request: BackupVerifyRequest) => Promise<BackupVerifyResult>;
}

function Manifest({ manifest }: { readonly manifest: BackupManifestSummary }) {
  const locale = useLocale();
  const createdAt = manifest.createdAt;
  const timestamp = createdAt === undefined ? NaN : Date.parse(createdAt);
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      <dt>
        <T>Backup date</T>
      </dt>
      <dd>
        {Number.isFinite(timestamp) ? (
          <time dateTime={createdAt}>
            {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
              timestamp,
            )}
          </time>
        ) : (
          "-"
        )}
      </dd>
      <dt>
        <T>Archive format</T>
      </dt>
      <dd>{manifest.formatVersion}</dd>
      <dt>
        <T>Database migration</T>
      </dt>
      <dd>{manifest.databaseMigrationHead}</dd>
      <dt>
        <T>Files</T>
      </dt>
      <dd>{manifest.fileCount}</dd>
      <dt>
        <T>Credentials</T>
      </dt>
      <dd>
        {manifest.credentialsIncluded ? (
          <T>Encrypted in this archive</T>
        ) : (
          <T>Not in this archive</T>
        )}
      </dd>
    </dl>
  );
}

function RestorePathPreview({
  preview,
}: {
  readonly preview: BackupVerifyResult["restorePreview"];
}) {
  if (preview === undefined) {
    return (
      <p>
        <T>
          This host did not return a folder preview. Check the destination folders yourself before
          restoring.
        </T>
      </p>
    );
  }
  if (!preview.databasePresent) {
    return (
      <p>
        <T>This archive does not contain a database to check for project folders.</T>
      </p>
    );
  }
  if (preview.projects.length === 0) {
    return (
      <p>
        <T>No project folders are recorded in this archive.</T>
      </p>
    );
  }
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
        {preview.projects.map((project) => (
          <li key={project.projectId} className="space-y-1">
            <p className="break-all">
              <code>{project.originalPath}</code>
              {project.targetPath !== project.originalPath ? (
                <>
                  {" "}
                  → <code>{project.targetPath}</code>
                </>
              ) : null}
            </p>
            <p>
              {project.status === "present" ? (
                <T>Folder exists</T>
              ) : project.status === "missing" ? (
                <T>Folder missing; add a path mapping</T>
              ) : project.status === "conflict" ? (
                <T>Two original folders point to this destination</T>
              ) : (
                <T>Folder unavailable for a local check</T>
              )}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function isAbsoluteHostPath(path: string) {
  return path.startsWith("/") || /^[a-z]:[\\/]|^\\\\[^\\]/iu.test(path);
}

function createArchivePath(folder: string) {
  const separator = folder.startsWith("/") ? "/" : "\\";
  const name = `Exodus-${randomUUID()}.exodus-backup.tar.gz`;
  return `${folder.replace(/[\\/]+$/u, "")}${separator}${name}`;
}

export function BackupSettingsSection({
  actions,
  environmentLabel,
}: {
  readonly actions: BackupSettingsActions | undefined;
  readonly environmentLabel: string | undefined;
}) {
  const gt = useGT();
  const id = useId();
  const [folder, setFolder] = useState("");
  const [includePi, setIncludePi] = useState(false);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [archive, setArchive] = useState("");
  const [verifyPassphrase, setVerifyPassphrase] = useState("");
  const [task, setTask] = useState<"create" | "verify" | null>(null);
  const outstanding = useRef(false);
  const [notice, setNotice] = useState<{
    readonly kind: "create" | "verify";
    readonly text: string;
  } | null>(null);
  const [created, setCreated] = useState<BackupCreateResult | null>(null);
  const [verified, setVerified] = useState<BackupVerifyResult | null>(null);
  const [showRestore, setShowRestore] = useState(false);
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [checkedRemaps, setCheckedRemaps] = useState<string | null>(null);
  const [oldPath, setOldPath] = useState("");
  const [newPath, setNewPath] = useState("");
  const [remaps, setRemaps] = useState<
    ReadonlyArray<{ readonly from: string; readonly to: string }>
  >([]);

  function resetVerification() {
    setVerified(null);
    setShowRestore(false);
    setRestoreConfirmed(false);
    setCheckedRemaps(null);
    setRemaps([]);
    setOldPath("");
    setNewPath("");
  }

  async function create() {
    if (!actions || outstanding.current) return;
    setNotice(null);
    setCreated(null);
    if (!isAbsoluteHostPath(folder.trim())) {
      setNotice({
        kind: "create",
        text: gt("Enter an absolute folder path on the selected host."),
      });
      return;
    }
    if (includeSecrets && exportPassphrase.trim().length < 12) {
      setNotice({
        kind: "create",
        text: gt("Use a passphrase with at least 12 non-padding characters."),
      });
      return;
    }
    if (includeSecrets && exportPassphrase !== confirmPassphrase) {
      setNotice({ kind: "create", text: gt("The passphrases do not match.") });
      return;
    }
    outstanding.current = true;
    setTask("create");
    return withUiCleanup(
      async () => {
        try {
          setCreated(
            await actions.create({
              confirmed: true,
              outputPath: createArchivePath(folder.trim()),
              includePiAgent: includePi,
              includeSecrets,
              ...(includeSecrets ? { passphrase: exportPassphrase } : {}),
            }),
          );
        } catch {
          setNotice({
            kind: "create",
            text: gt(
              "Could not create the backup. Check the host connection and choose a writable folder outside the Exodus data directory.",
            ),
          });
        }
      },
      () => {
        setExportPassphrase("");
        setConfirmPassphrase("");
        outstanding.current = false;
        setTask(null);
      },
    );
  }

  async function verify() {
    if (!actions || outstanding.current) return;
    setNotice(null);
    setRestoreConfirmed(false);
    setCheckedRemaps(null);
    if (!isAbsoluteHostPath(archive.trim())) {
      setNotice({
        kind: "verify",
        text: gt("Enter the absolute path to the backup archive on the selected host."),
      });
      return;
    }
    outstanding.current = true;
    setTask("verify");
    return withUiCleanup(
      async () => {
        try {
          const result = await actions.verify({
            confirmed: true,
            archivePath: archive.trim(),
            restorePreview: { remap: remaps },
            ...(verifyPassphrase ? { passphrase: verifyPassphrase } : {}),
          });
          setVerified(result);
          setCheckedRemaps(JSON.stringify(remaps));
        } catch {
          setNotice({
            kind: "verify",
            text: gt(
              "Verification or folder preview failed. Check the archive, any path mappings, and the passphrase. No data was restored.",
            ),
          });
        }
      },
      () => {
        setVerifyPassphrase("");
        outstanding.current = false;
        setTask(null);
      },
    );
  }

  const previewCurrent = verified !== null && checkedRemaps === JSON.stringify(remaps);
  const conflicting =
    verified?.restorePreview?.projects.some((project) => project.status === "conflict") ?? false;
  const remapArgument = remaps.map(({ from, to }) => `${from}=${to}`).join("::");
  const offlineCommand = [
    'exodus backup restore --base-dir "<restore-directory>" --archive "<archive-path>"',
    remaps.length > 0 ? '--remap "<path-mappings>"' : "",
    verified?.manifest.credentialsIncluded ? "--passphrase-stdin" : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (!actions) {
    return (
      <FormSection
        title={<T>Unavailable</T>}
        description={<T>Connect to a host you administer to manage its backups.</T>}
      />
    );
  }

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
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <fieldset className="space-y-3" disabled={task !== null}>
            <label className="block" htmlFor={`${id}-folder`}>
              <T>Destination folder</T>
            </label>
            <Input
              id={`${id}-folder`}
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
              required
            />
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={includePi}
                onChange={(event) => setIncludePi(event.target.checked)}
              />
              <T>Include Pi sessions and model settings</T>
            </label>
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={includeSecrets}
                onChange={(event) => {
                  setIncludeSecrets(event.target.checked);
                  setExportPassphrase("");
                  setConfirmPassphrase("");
                }}
              />
              <T>Include encrypted credentials (off by default)</T>
            </label>
            {includeSecrets ? (
              <>
                <label className="block" htmlFor={`${id}-export-pass`}>
                  <T>Backup passphrase</T>
                </label>
                <Input
                  id={`${id}-export-pass`}
                  type="password"
                  autoComplete="new-password"
                  value={exportPassphrase}
                  onChange={(event) => setExportPassphrase(event.target.value)}
                  required
                />
                <label className="block" htmlFor={`${id}-confirm-pass`}>
                  <T>Confirm passphrase</T>
                </label>
                <Input
                  id={`${id}-confirm-pass`}
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassphrase}
                  onChange={(event) => setConfirmPassphrase(event.target.value)}
                  required
                />
              </>
            ) : null}
            <Button type="submit" variant="secondary">
              <T>Export backup</T>
            </Button>
          </fieldset>
        </form>
        {notice?.kind === "create" ? <p role="alert">{notice.text}</p> : null}
        {task === "create" ? (
          <p role="status">
            <T>Creating backup…</T>
          </p>
        ) : null}
        {created ? (
          <div role="status">
            <p>
              <T>Backup saved at:</T> <code className="break-all">{created.archivePath}</code>
            </p>
            <Manifest manifest={created.manifest} />
          </div>
        ) : null}
      </FormSection>
      <FormSection title={<T>Verify and restore</T>}>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void verify();
          }}
        >
          <fieldset className="space-y-3" disabled={task !== null}>
            <label className="block" htmlFor={`${id}-archive`}>
              <T>Backup archive path</T>
            </label>
            <Input
              id={`${id}-archive`}
              value={archive}
              onChange={(event) => {
                setArchive(event.target.value);
                setVerifyPassphrase("");
                resetVerification();
              }}
              required
            />
            <label className="block" htmlFor={`${id}-verify-pass`}>
              <T>Archive passphrase (if encrypted)</T>
            </label>
            <Input
              id={`${id}-verify-pass`}
              type="password"
              autoComplete="off"
              value={verifyPassphrase}
              onChange={(event) => {
                setVerifyPassphrase(event.target.value);
                setRestoreConfirmed(false);
              }}
            />
            <Button type="submit" variant="secondary">
              <T>Verify archive</T>
            </Button>
          </fieldset>
        </form>
        {task === "verify" ? (
          <p role="status">
            <T>Verifying archive…</T>
          </p>
        ) : null}
        {verified ? (
          <div className="space-y-3">
            {checkedRemaps !== null ? (
              <>
                <p role="status">
                  <T>Archive verified. No data was restored.</T>
                </p>
                <Manifest manifest={verified.manifest} />
                {!verified.manifest.credentialsIncluded ? (
                  <p>
                    <T>
                      After a restore, sign back in to model providers and external accounts whose
                      credentials are not in this archive.
                    </T>
                  </p>
                ) : null}
              </>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              aria-expanded={showRestore}
              aria-controls={`${id}-restore`}
              onClick={() => {
                setShowRestore(!showRestore);
                setRestoreConfirmed(false);
              }}
            >
              <T>Offline restore instructions</T>
            </Button>
            <div id={`${id}-restore`} hidden={!showRestore} className="space-y-3">
              <p>
                <T>
                  Restoring can replace data in the chosen Exodus directory and saves a local
                  rollback snapshot first. Stop Exodus and its server for that directory before
                  restoring. Restart Exodus after the command succeeds.
                </T>
              </p>
              {previewCurrent ? (
                <RestorePathPreview preview={verified.restorePreview} />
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
                <Input
                  id={`${id}-old`}
                  value={oldPath}
                  onChange={(event) => setOldPath(event.target.value)}
                />
                <Input
                  id={`${id}-new`}
                  value={newPath}
                  onChange={(event) => setNewPath(event.target.value)}
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                disabled={
                  task !== null ||
                  !isAbsoluteHostPath(oldPath.trim()) ||
                  !isAbsoluteHostPath(newPath.trim()) ||
                  [oldPath, newPath].some((path) => /[=\0\r\n]|::/u.test(path))
                }
                onClick={() => {
                  setRestoreConfirmed(false);
                  const from = oldPath.trim();
                  setRemaps([
                    ...remaps.filter((mapping) => mapping.from !== from),
                    { from, to: newPath.trim() },
                  ]);
                  setOldPath("");
                  setNewPath("");
                }}
              >
                <T>Add path mapping</T>
              </Button>
              {remaps.length > 0 ? (
                <>
                  <ul className="space-y-1">
                    {remaps.map(({ from, to }) => (
                      <li key={from} className="break-all">
                        <code>{from}</code> → <code>{to}</code>
                      </li>
                    ))}
                  </ul>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    disabled={task !== null}
                    onClick={() => {
                      setRemaps([]);
                      setRestoreConfirmed(false);
                    }}
                  >
                    <T>Clear path mappings</T>
                  </Button>
                </>
              ) : null}
              {previewCurrent && conflicting ? (
                <p role="alert">
                  <T>Resolve folder mapping conflicts before preparing the restore command.</T>
                </p>
              ) : null}
              {previewCurrent && !conflicting ? (
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={restoreConfirmed}
                    disabled={task !== null}
                    onChange={(event) => setRestoreConfirmed(event.target.checked)}
                  />
                  <T>
                    I understand this is an offline restore and can replace data in the chosen
                    Exodus directory.
                  </T>
                </label>
              ) : null}
              {previewCurrent && !conflicting && restoreConfirmed ? (
                <div className="space-y-2">
                  <p>
                    <T>
                      Choose a new directory to try the restore without replacing your current data.
                      Fill in the placeholders on the selected host; Settings will not run this
                      command.
                    </T>
                  </p>
                  <pre className="overflow-x-auto">
                    <code>{offlineCommand}</code>
                  </pre>
                  <p className="break-all">
                    <T>Backup archive path</T>: <code>{archive.trim()}</code>
                  </p>
                  {remapArgument ? (
                    <p className="break-all">
                      <T>Supply the following value as one argument to</T> <code>--remap</code>:{" "}
                      <code>{remapArgument}</code>
                    </p>
                  ) : null}
                  {verified.manifest.credentialsIncluded ? (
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
        {notice?.kind === "verify" ? <p role="alert">{notice.text}</p> : null}
      </FormSection>
    </>
  );
}
