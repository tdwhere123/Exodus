import type { DocumentExtensionState } from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Var, T, useGT } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import type { SpaceStore } from "~/space/spaceStore";
import {
  CaretDown,
  FileText,
  Lightning,
  ListBullets,
  PuzzlePiece,
  SidebarSimple,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { ExtensionAudience } from "../ExtensionAudience";
import { DocumentRelease } from "./DocumentRelease";
import { sameExtensionSection } from "~/space/spaceLayout";
import { ManualPreview } from "./DocumentPreview";
import { PackagePermissions, type Bots, type Actions } from "../DocumentAuthoring";

export function packageSummary(entry: DocumentExtensionState) {
  const installed = entry.releases.find((release) => release.digest === entry.installedDigest);
  const current =
    installed ?? entry.releases.find((release) => !release.withdrawn) ?? entry.releases[0];
  const bundledMarkdown = entry.id === "exodus.markdown" && current?.source === "bundled";
  return { installed, current, bundledMarkdown };
}

type PackageProps = Actions & {
  readonly entry: DocumentExtensionState;
  readonly catalog: readonly DocumentExtensionState[];
  readonly installedOnly: boolean;
  readonly standalone: boolean;
  readonly onMonitoring: (() => void) | undefined;
  readonly spaceStore: SpaceStore;
  readonly bots: Bots;
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
};
type PackageDetails = PackageProps & ReturnType<typeof packageSummary>;

function PackagePlacement({
  entry,
  environmentId,
  spaceStore,
  installed: selected,
}: PackageDetails) {
  const ref = {
    environmentId,
    extensionId: entry.id,
    sectionId: selected?.provides.name ?? "",
  };
  const layout = useSyncExternalStore(
    spaceStore.subscribe,
    spaceStore.getSnapshot,
    spaceStore.getSnapshot,
  ).effectiveLayout;
  const sections = layout.navigation.extensionSections ?? [];
  const added = sections.some((item) => sameExtensionSection(item, ref));
  const stale = sections.filter(
    (item) =>
      item.environmentId === environmentId &&
      item.extensionId === entry.id &&
      !sameExtensionSection(item, ref),
  );
  const [full, setFull] = useState(false);
  return (
    <>
      {(added || (entry.enabled && selected?.navigation && !selected.withdrawn)) && (
        <div data-extension-placement="">
          <span>
            <SidebarSimple size={16} aria-hidden="true" />
            <T>Show in space navigation</T>
          </span>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => setFull(!spaceStore.setExtensionSection(ref, !added))}
          >
            {added ? <T>Remove from this space</T> : <T>Add to this space</T>}
          </Button>
          {full && (
            <p role="alert">
              <T>Remove a navigation section before adding another.</T>
            </p>
          )}
        </div>
      )}
      {stale.map((section) => (
        <div key={section.sectionId}>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => spaceStore.setExtensionSection(section, false)}
          >
            <T>
              Remove <Var>{section.sectionId}</Var> from this space
            </T>
          </Button>
        </div>
      ))}
    </>
  );
}

function PackageAudience({
  entry,
  standalone,
  bots,
  pending,
  request,
  installed: selected,
  current,
}: PackageDetails) {
  const gt = useGT();
  const target = { id: entry.id, expectedRevision: entry.revision };
  const title = current?.title ?? entry.id;
  const [chosen, setChosen] = useState<NonNullable<Bots>[number]["botId"] | null>(null);
  const recipient = bots?.find((bot) => bot.botId === chosen);
  return (
    <>
      {selected ? (
        <>
          <ExtensionAudience
            title={standalone ? title : gt("Bot access")}
            bots={bots}
            active={entry.botIds}
            disabled={pending}
            withdrawn={selected.withdrawn}
            onChange={(botId, enabled) => {
              setChosen(null);
              void request({ ...target, action: enabled ? "grant" : "revoke", botId });
            }}
          />
          <p>
            <T>Choose who can use this extension on text you share. Project access is separate.</T>
          </p>
        </>
      ) : (
        standalone &&
        current &&
        !current.withdrawn && (
          <ExtensionAudience
            title={title}
            bots={bots}
            active={[]}
            disabled={pending}
            beforeInstall
            chosen={chosen}
            onChange={(id) => setChosen(id === chosen ? null : id)}
          />
        )
      )}
      {recipient && !entry.botIds.includes(recipient.botId) && (
        <div data-extension-detail-actions="">
          {selected ? (
            <p role="status">
              {gt("Installed. Select {name} above to confirm access.", { name: recipient.name })}
            </p>
          ) : (
            <p role="status">
              {gt(
                "Review a version below before installing for {name}. Access stays off until you confirm.",
                { name: recipient.name },
              )}
            </p>
          )}
          <Button size="xs" variant="ghost" onClick={() => setChosen(null)}>
            <T>Cancel</T>
          </Button>
        </div>
      )}
    </>
  );
}

function PackageBody(props: PackageDetails) {
  const {
    entry,
    catalog,
    installedOnly,
    onMonitoring,
    request,
    pending,
    installed: selected,
    current,
  } = props;
  const target = { id: entry.id, expectedRevision: entry.revision };
  if (props.readOnly)
    return (
      <div data-extension-package-body="">
        <PackagePlacement {...props} />
        <p>{entry.enabled ? <T>Enabled</T> : <T>Disabled</T>}</p>
        {selected && (
          <>
            <p>
              {selected.version} · {selected.withdrawn ? <T>Withdrawn</T> : selected.source}
            </p>
            <PackagePermissions target={selected} />
          </>
        )}
      </div>
    );
  return (
    <div data-extension-package-body="">
      <PackagePlacement {...props} />
      <PackageAudience {...props} />
      {current?.summary && onMonitoring && (
        <div>
          <Button size="sm" variant="secondary" onClick={onMonitoring}>
            <T>Set up environment monitoring</T>
          </Button>
        </div>
      )}
      {entry.enabled && selected?.preview && !selected.withdrawn && (
        <div data-extension-preview="">
          <h4>
            <T>Try with sample text</T>
          </h4>
          <ManualPreview
            key={`${selected.digest}:${entry.revision}`}
            entry={entry}
            catalog={catalog}
            release={selected}
            pending={pending}
            request={request}
          />
        </div>
      )}
      <div data-extension-versions="">
        <h4>
          <T>Versions and permissions</T>
        </h4>
        <span>{entry.id}</span>
        {installedOnly
          ? selected && (
              <div className="grid gap-1">
                {selected.withdrawn && <T>Withdrawn</T>}
                <PackagePermissions target={selected} />
              </div>
            )
          : entry.releases.map((release) => (
              <DocumentRelease
                environmentId={props.environmentId}
                key={`${release.digest}:${entry.revision}`}
                entry={entry}
                release={release}
                pending={pending}
                request={request}
              />
            ))}
      </div>
      {selected && (
        <div data-extension-lifecycle="">
          <Button
            size="xs"
            variant="secondary"
            disabled={pending || (selected.withdrawn && !entry.enabled)}
            onClick={() =>
              void request({ ...target, action: entry.enabled ? "disable" : "enable" })
            }
          >
            {entry.enabled ? <T>Disable</T> : <T>Enable</T>}
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={pending}
            onClick={() => void request({ ...target, action: "uninstall" })}
          >
            <T>Uninstall</T>
          </Button>
          <p className="text-(--ex-text-muted)">
            <T>Changing versions or uninstalling clears Bot access.</T>
          </p>
        </div>
      )}
    </div>
  );
}

export function ExtensionRow(props: PackageProps) {
  const { entry, standalone } = props;
  const gt = useGT();
  const summary = packageSummary(entry);
  const { installed: selected, current, bundledMarkdown } = summary;
  const title = current?.title ?? entry.id;
  const Icon = current?.navigation
    ? SidebarSimple
    : current?.summary
      ? Lightning
      : current?.view === "lines"
        ? ListBullets
        : current?.preview
          ? FileText
          : PuzzlePiece;
  const features = [
    current?.navigation && gt("Space view"),
    current?.preview && (current.view === "lines" ? gt("List preview") : gt("Manual input")),
    current?.summary && gt("Event titles"),
  ].filter(Boolean);

  const body = <PackageBody {...props} {...summary} />;
  return (
    <article className="min-w-0" aria-label={title}>
      {standalone ? (
        <div data-market-package="">
          <header>
            <span
              data-view-mark={
                current?.navigation ? "file" : current?.summary ? "observation" : "artifact"
              }
            >
              <Icon size="1em" aria-hidden="true" />
            </span>
            <div>
              <h2 data-extension-detail-heading="" tabIndex={-1}>
                {title}
              </h2>
              <p>{features.join(" · ") || gt("Selected text")}</p>
            </div>
            <span data-extension-state="">
              {current?.withdrawn
                ? gt("Withdrawn")
                : !selected
                  ? gt("Not installed")
                  : entry.enabled
                    ? gt("Enabled")
                    : gt("Disabled")}
            </span>
          </header>
          {bundledMarkdown && (
            <p>
              <T>
                Select a Markdown passage in the editor to extract plain text. Try a sample below,
                then copy the result or share the selection with an authorized Bot.
              </T>
            </p>
          )}{" "}
          {body}
        </div>
      ) : (
        <details data-document-package="">
          {" "}
          <summary data-extension-row="">
            <span
              data-extension-mark=""
              data-kind={current?.navigation ? "view" : current?.summary ? "automation" : "plugin"}
            >
              <Icon size={19} aria-hidden="true" />
            </span>
            <span data-extension-item-copy="">
              <strong>{title}</strong>
              <span>
                {[features.length ? features.join(" · ") : gt("Selected text"), current?.version]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span data-extension-state="" data-active={entry.enabled ? "" : undefined}>
              {current?.withdrawn ? (
                <T>Withdrawn</T>
              ) : !selected ? (
                <T>Not installed</T>
              ) : entry.enabled ? (
                <T>Enabled</T>
              ) : (
                <T>Disabled</T>
              )}
            </span>
            <CaretDown size={14} aria-hidden="true" />
          </summary>
          {body}
        </details>
      )}
    </article>
  );
}
