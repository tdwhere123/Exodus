import type { BackupManifestSummary, BackupVerifyResult } from "@exodus/contracts/host";
import { T, useLocale } from "gt-react";
import type { ReactNode } from "react";

export function BackupManifest({ manifest }: { readonly manifest: BackupManifestSummary }) {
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
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-(length:--ex-text-ui)">
      {row(
        <T>Backup date</T>,
        Number.isFinite(ts) ? <time dateTime={manifest.createdAt}>{date}</time> : "-",
      )}
      {row(<T>Archive format</T>, manifest.formatVersion)}
      {row(<T>Package encryption</T>, manifest.encrypted ? <T>Encrypted</T> : <T>Unencrypted</T>)}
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

export function RestorePreview({
  preview,
}: {
  readonly preview: BackupVerifyResult["restorePreview"];
}) {
  if (
    !preview ||
    !preview.databasePresent ||
    (preview.projects.length === 0 && !preview.missingReferences?.length)
  )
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
      <h3 className="text-(length:--ex-text-ui) font-medium">
        <T>Project folders on the selected host</T>
      </h3>
      {preview.truncated ? (
        <p>
          <T>All project folders were checked; only the first 500 are shown.</T>
        </p>
      ) : null}
      <ul className="max-h-48 space-y-2 overflow-auto text-(length:--ex-text-ui)">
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
        {preview.missingReferences?.length ? (
          <li className="space-y-1">
            <T>Other folders to map or reconnect</T>
            {preview.missingReferences.map((reference) => (
              <p key={reference.kind + ":" + reference.targetPath} className="break-all">
                <code>{reference.targetPath}</code>
              </p>
            ))}
          </li>
        ) : null}
      </ul>
    </div>
  );
}
