import type {
  BackupCreateRequest,
  BackupCreateResult,
  BackupManifestSummary,
  BackupVerifyRequest,
  BackupVerifyResult,
} from "@exodus/contracts/host";
import { T, Var, useGT, useLocale } from "gt-react";
import { useId, useRef, useState } from "react";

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
          "—"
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
  const [oldPath, setOldPath] = useState("");
  const [newPath, setNewPath] = useState("");
  const [remaps, setRemaps] = useState<
    ReadonlyArray<{ readonly from: string; readonly to: string }>
  >([]);

  function resetVerification() {
    setVerified(null);
    setShowRestore(false);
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
    } finally {
      setExportPassphrase("");
      setConfirmPassphrase("");
      outstanding.current = false;
      setTask(null);
    }
  }

  async function verify() {
    if (!actions || outstanding.current) return;
    setNotice(null);
    resetVerification();
    if (!isAbsoluteHostPath(archive.trim())) {
      setNotice({
        kind: "verify",
        text: gt("Enter the absolute path to the backup archive on the selected host."),
      });
      return;
    }
    outstanding.current = true;
    setTask("verify");
    try {
      const result = await actions.verify({
        confirmed: true,
        archivePath: archive.trim(),
        ...(verifyPassphrase ? { passphrase: verifyPassphrase } : {}),
      });
      setVerified(result);
    } catch {
      setNotice({
        kind: "verify",
        text: gt(
          "Verification failed. Check the archive path, file integrity, and its passphrase if encrypted. No data was restored.",
        ),
      });
    } finally {
      setVerifyPassphrase("");
      outstanding.current = false;
      setTask(null);
    }
  }

  if (!actions) {
    return (
      <FormSection title={<T>Backup & Restore</T>}>
        <p>
          <T>Connect to a host you administer to manage its backups.</T>
        </p>
      </FormSection>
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
                resetVerification();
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
            <Button
              type="button"
              variant="secondary"
              aria-expanded={showRestore}
              aria-controls={`${id}-restore`}
              onClick={() => setShowRestore(!showRestore)}
            >
              <T>Offline restore instructions</T>
            </Button>
            <div id={`${id}-restore`} hidden={!showRestore} className="space-y-3">
              <p>
                <T>
                  Restoring replaces this host’s Exodus data and saves a local rollback snapshot
                  first. Stop Exodus and its server before restoring. Restart Exodus after the
                  command succeeds.
                </T>
              </p>
              <p>
                <T>On the selected host, run the command below with the verified archive path:</T>
              </p>
              <pre className="overflow-x-auto">
                <code>{'exodus backup restore --archive "<archive-path>"'}</code>
              </pre>
              {verified.manifest.credentialsIncluded ? (
                <p>
                  <T>
                    For encrypted credentials, add the flag below and supply the passphrase through
                    standard input, not the command line.
                  </T>{" "}
                  <code>--passphrase-stdin</code>
                </p>
              ) : null}
              <p>
                <T>
                  When moving between machines, you can prepare path mappings below. Settings cannot
                  detect missing project folders before restoring. The restore command reports any
                  still missing afterward.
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
                  !isAbsoluteHostPath(oldPath.trim()) ||
                  !isAbsoluteHostPath(newPath.trim()) ||
                  [oldPath, newPath].some((path) => /[=\r\n]|::/u.test(path))
                }
                onClick={() => {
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
              {remaps.length ? (
                <>
                  <p>
                    <T>Supply the following value as one argument to</T> <code>--remap</code>:
                  </p>
                  <pre className="overflow-x-auto">
                    <code>{remaps.map(({ from, to }) => `${from}=${to}`).join("::")}</code>
                  </pre>
                  <Button type="button" variant="ghost-muted" onClick={() => setRemaps([])}>
                    <T>Clear path mappings</T>
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}
        {notice?.kind === "verify" ? <p role="alert">{notice.text}</p> : null}
      </FormSection>
    </>
  );
}
