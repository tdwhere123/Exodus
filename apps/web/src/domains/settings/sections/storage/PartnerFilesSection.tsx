import { selectAllBots } from "@exodus/client-runtime/bot";
import { partnerStorage } from "@exodus/client-runtime/workspace";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useId, useState } from "react";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { useEnvironmentScope } from "~/environments/access";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useFilesystemReadAccess } from "~/environments/workspace/filesystem";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useAtomCommand } from "~/rpc/atomHooks";
import { FileText, ArrowSquareOut, Tray, Trash } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import type { DocumentTransferResult } from "@exodus/contracts/content";
import type { WorkbenchDocument, WorkbenchDocumentResult } from "@exodus/contracts/workspace";
import "./partner-files.css";
import { SettingsGroup } from "../../fields/SettingsFields";
import { formatBytes } from "~/ui/formatBytes";

export function PartnerFilesSection({ onOpen }: { onOpen: (botId: BotId) => void }) {
  const environmentId = usePrimaryEnvironmentId();
  const projection = useExodusDomainProjection(environmentId, ["bots"]);
  const files = useFilesystemReadAccess(environmentId);
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const command = useAtomCommand(projectEnvironment.workbenchDocuments);
  const [expanded, setExpanded] = useState<BotId | null>(null);
  const [inventory, setInventory] = useState<{
    id: EnvironmentId;
    documents: readonly WorkbenchDocument[] | null;
  }>();
  const load = useEffectEvent(async (id: EnvironmentId) => {
    const result = await command({
      environmentId: id,
      input: { action: "list", includeTrash: true },
    }).catch(() => null);
    return result?._tag === "Success" && result.value.kind === "list"
      ? result.value.documents
      : null;
  });
  const allowed = read && files.canReadFiles;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- read host metadata only while this settings group has access.
  useEffect(() => {
    if (!environmentId || !allowed) return;
    let current = true;
    void load(environmentId).then((documents) => {
      if (current) setInventory({ id: environmentId, documents });
    });
    return () => {
      current = false;
    };
  }, [environmentId, allowed]);
  if (!environmentId || files.isPending || projection.status === "loading")
    return (
      <p role="status">
        <T>Loading files…</T>
      </p>
    );
  if (!allowed)
    return (
      <p role="alert">
        <T>This connection cannot read documents.</T>
      </p>
    );
  if (projection.status !== "ready" || (inventory?.id === environmentId && !inventory.documents))
    return (
      <p role="alert">
        <T>Could not load documents.</T>
      </p>
    );
  if (inventory?.id !== environmentId || !inventory.documents)
    return (
      <p role="status">
        <T>Loading files…</T>
      </p>
    );
  const documents = inventory.documents;
  const totals = partnerStorage(documents);
  const bots = selectAllBots(projection.state).filter(
    (b) => b.lifecycle === "active" || totals.has(b.botId),
  );
  const ids = new Set([...bots.map((b) => b.botId), ...totals.keys()]);
  if (!ids.size) return null;
  const folders = new Map([...ids].map((id) => [id, [] as WorkbenchDocument[]]));
  for (const file of documents) {
    if (file.projectId !== null) continue;
    folders.get(file.ownerBotId)?.push(file);
    if (!file.trashToken) {
      for (const recipient of file.sharedWith) folders.get(recipient)?.push(file);
    }
  }
  return (
    <SettingsGroup
      title={<T>Companion files</T>}
      description={<T>Storage includes trash. Shared files count only toward their owner.</T>}
    >
      <div data-slot="partner-folders">
        {[...folders].map(([id, entries]) => {
          const bot = projection.state.bots[id];
          const name = bot?.name ?? id;
          const total = totals.get(id);
          const open = expanded === id;
          return (
            <CompanionFolder
              key={JSON.stringify([environmentId, id])}
              name={name}
              avatar={bot?.avatar ?? null}
              botId={id}
              entries={entries}
              total={total}
              open={open}
              ownerName={(owner) => projection.state.bots[owner]?.name ?? owner}
              onToggle={() => setExpanded(open ? null : id)}
              onOpen={() => onOpen(id)}
              read={async (documentId) => {
                const result = await command({
                  environmentId,
                  input: { action: "read", documentId },
                });
                return result._tag === "Success" ? result.value : null;
              }}
            />
          );
        })}
      </div>
    </SettingsGroup>
  );
}

type FolderProps = {
  name: string;
  avatar: string | null;
  botId: BotId;
  entries: readonly WorkbenchDocument[];
  total: { bytes: number; incomplete: boolean } | undefined;
  open: boolean;
  ownerName: (id: BotId) => string;
  onToggle: () => void;
  onOpen: () => void;
  read: (id: string) => Promise<WorkbenchDocumentResult | DocumentTransferResult | null>;
};

function CompanionFolder({
  name,
  avatar,
  botId,
  entries,
  total,
  open,
  ownerName,
  onToggle,
  onOpen,
  read,
}: FolderProps) {
  const gt = useGT();
  const panelId = useId();
  const usage = total?.incomplete
    ? total.bytes
      ? gt("At least {size}", { size: formatBytes(total.bytes) })
      : gt("Unknown")
    : formatBytes(total?.bytes ?? 0);
  const trash = entries.filter((d) => d.trashToken).length;
  const shared = entries.filter((d) => d.ownerBotId !== botId).length;
  const owned = entries.length - shared - trash;
  return (
    <>
      <button
        type="button"
        data-slot="partner-folder-trigger"
        data-empty={entries.length === 0}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={onToggle}
      >
        <span data-slot="partner-folder-paper" aria-hidden="true" />
        <span data-slot="partner-folder-owner">
          <NeighborAvatar decorative name={name} avatar={avatar} size={32} />
          <strong className="truncate">{name}</strong>
        </span>
        <span data-slot="partner-folder-count">
          <span>{owned === 1 ? gt("1 file") : gt("{count} files", { count: owned })}</span>
          <span>{usage}</span>
          {(shared > 0 || trash > 0) && (
            <span data-slot="partner-folder-indicators">
              {shared > 0 && (
                <span>
                  <Tray aria-hidden="true" size={14} />
                  <span className="sr-only">{gt("Received · {count}", { count: shared })}</span>
                  <span aria-hidden="true">{shared}</span>
                </span>
              )}
              {trash > 0 && (
                <span>
                  <Trash aria-hidden="true" size={14} />
                  <span className="sr-only">{gt("Trash · {count}", { count: trash })}</span>
                  <span aria-hidden="true">{trash}</span>
                </span>
              )}
            </span>
          )}
        </span>
      </button>
      {open && (
        <div data-slot="partner-folder-body" id={panelId}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1">
            <strong className="max-w-full truncate">{name}</strong>
            {shared > 0 && <small>{gt("Received · {count}", { count: shared })}</small>}
            {trash > 0 && <small>{gt("Trash · {count}", { count: trash })}</small>}
            <div className="ms-auto">
              <Button size="xs" variant="ghost" onClick={onOpen}>
                <T>Organize in Daily files</T>
                <ArrowSquareOut size={13} />
              </Button>
            </div>
          </div>
          {entries.length === 0 && (
            <p>
              <T>No files yet.</T>
            </p>
          )}
          {entries.map((file) => (
            <FolderFile
              key={file.documentId}
              file={file}
              read={read}
              source={
                file.ownerBotId === botId
                  ? name
                  : gt("Shared by {name}", { name: ownerName(file.ownerBotId) })
              }
            />
          ))}
        </div>
      )}
    </>
  );
}

function FolderFile({
  file,
  source,
  read,
}: {
  file: WorkbenchDocument;
  source: string;
  read: FolderProps["read"];
}) {
  const gt = useGT();
  const [preview, setPreview] = useState<
    { contents: string } | { error: string } | "loading" | null
  >(null);
  const unavailable = file.trashToken || file.recoveryRequired || file.byteSize === null;
  async function toggle() {
    if (preview) {
      setPreview(null);
      return;
    }
    setPreview("loading");
    const result = await read(file.documentId).catch(() => null);
    if (result?.kind === "read" && result.contents !== undefined)
      setPreview({ contents: result.contents });
    else
      setPreview({
        error:
          result?.kind === "denied"
            ? gt("Access denied.")
            : result?.kind === "missing"
              ? gt("File not found.")
              : gt("Could not read the document."),
      });
  }
  return (
    <div>
      <button
        type="button"
        data-slot="partner-folder-file"
        disabled={!!unavailable || preview === "loading"}
        aria-expanded={preview !== null}
        onClick={() => void toggle()}
      >
        <FileText size={16} aria-hidden="true" />
        <span className="min-w-0 truncate">
          {file.folder ? file.folder + "/" : ""}
          {file.title}
        </span>
        <small>
          {file.trashToken ? gt("Trash") : file.recoveryRequired ? gt("Recovery required") : source}
        </small>
        <small>{file.byteSize == null ? gt("Unknown") : formatBytes(file.byteSize)}</small>
      </button>
      {preview === "loading" ? (
        <p role="status">
          <T>Loading files…</T>
        </p>
      ) : (
        preview &&
        ("error" in preview ? (
          <p role="alert">{preview.error}</p>
        ) : (
          <pre tabIndex={0}>{preview.contents || gt("Empty document")}</pre>
        ))
      )}
    </div>
  );
}
