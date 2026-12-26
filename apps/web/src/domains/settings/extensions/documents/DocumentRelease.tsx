import { T, useGT, Var } from "gt-react";
import type { DocumentExtensionState } from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useState } from "react";
import { Button } from "~/ui/primitives/button";
import { InstallAction, PackagePermissions, type Actions } from "../DocumentAuthoring";
import { Textarea } from "~/ui/primitives/textarea";

export function DocumentRelease({
  environmentId,
  entry,
  release,
  pending,
  request,
}: Actions & {
  readonly entry: DocumentExtensionState;
  readonly environmentId: EnvironmentId;
  readonly release: DocumentExtensionState["releases"][number];
}) {
  const gt = useGT();
  const [json, setJson] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const installed = entry.releases.find((item) => item.digest === entry.installedDigest);
  const current = entry.installedDigest === release.digest;
  const target = { id: entry.id, expectedRevision: entry.revision, digest: release.digest };
  async function viewSource() {
    const result = await request({ action: "export", digest: release.digest });
    if (result?.kind === "package") setJson(result.json);
  }
  return (
    <div data-extension-release="">
      <div data-extension-version="">
        <span className="tabular-nums">{release.version}</span>

        <span className="text-(--ex-text-muted)">
          {release.source === "bundled" ? (
            <T>Exodus · bundled</T>
          ) : release.source === "local" ? (
            <T>Local catalog</T>
          ) : release.source === "registry" ? (
            <>
              <T>Registry</T>
              {release.origin && (
                <>
                  {" "}
                  · <bdi>{release.origin}</bdi>
                </>
              )}
            </>
          ) : (
            <T>Private</T>
          )}
          {release.source !== "bundled" && release.author && (
            <T>
              {" "}
              · Listed author: <Var>{release.author}</Var>
            </T>
          )}
        </span>
        <code>{release.digest.slice(0, 10)}</code>
      </div>
      <div data-extension-rights="">
        <PackagePermissions
          target={release}
          install={
            current || release.withdrawn ? undefined : entry.installedDigest ? "replace" : "new"
          }
        />
      </div>
      <div data-extension-actions="">
        {release.withdrawn ? (
          <T>Withdrawn</T>
        ) : (
          <>
            {current ? (
              <T>Installed</T>
            ) : (
              <InstallAction
                environmentId={environmentId}
                entry={entry}
                target={release}
                pending={pending}
                onInstall={(consent) => void request({ action: "install", ...target, ...consent })}
              >
                {!installed ? (
                  <T>Install</T>
                ) : release.version.localeCompare(installed.version, "en", { numeric: true }) >
                  0 ? (
                  <T>Upgrade</T>
                ) : (
                  <T>Roll back</T>
                )}
              </InstallAction>
            )}
            <Button
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={() => (json ? setJson(null) : void viewSource())}
            >
              {json ? <T>Hide source</T> : <T>View source</T>}
            </Button>
            {release.source === "local" && !confirm && (
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={pending}
                onClick={() => setConfirm(true)}
              >
                <T>Withdraw</T>
              </Button>
            )}
          </>
        )}
      </div>
      {confirm && (
        <div className="flex flex-wrap items-center gap-2">
          <p>
            <T>This version cannot be published again.</T>{" "}
            {current && <T>It will also be uninstalled.</T>}
          </p>
          <Button
            variant="ghost-destructive"
            size="xs"
            disabled={pending}
            onClick={() => void request({ action: "withdraw", ...target })}
          >
            <T>Confirm withdrawal</T>
          </Button>
          <Button variant="ghost" size="xs" onClick={() => setConfirm(false)}>
            <T>Cancel</T>
          </Button>
        </div>
      )}
      {json && (
        <>
          <Textarea size="sm" rows={5} aria-label={gt("Package source")} readOnly value={json} />
          <a
            className="w-fit text-(--ex-accent) underline"
            download={`${entry.id}-${release.version}.json`}
            href={`data:application/json;charset=utf-8,${encodeURIComponent(json)}`}
          >
            <T>Export package</T>
          </a>
        </>
      )}
    </div>
  );
}
