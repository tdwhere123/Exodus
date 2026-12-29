import { AuthFilesystemReadScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { MatterCard } from "@exodus/contracts/work";
import type { WorkbenchDocument } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";
import { useEnvironmentScope } from "~/environments/access";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useAtomCommand } from "~/rpc/atomHooks";
import { File } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import type { OpenMatter } from "./matterQueries";

export type DocumentEdit = {
  label: string;
  operation:
    | { addDocumentId: string }
    | { removeDocumentId: string }
    | { removeUnavailableDocumentIndex: number };
};

export function MatterDocuments({
  environmentId,
  matter,
  edit,
  onEdit,
  busy,
}: {
  environmentId: EnvironmentId;
  matter: OpenMatter;
  edit: DocumentEdit | null;
  onEdit: (edit: DocumentEdit | null) => void;
  busy: boolean;
}) {
  const gt = useGT();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const run = useAtomCommand(projectEnvironment.workbenchDocuments, { reportFailure: false });
  const [list, setList] = useState<readonly WorkbenchDocument[] | "loading" | "failed" | null>(
    null,
  );
  const linked = matter.card.outputs;
  const load = async () => {
    setList("loading");
    const result = await run({ environmentId, input: { action: "list" } }).catch(() => null);
    setList(
      result?._tag === "Success" && result.value.kind === "list"
        ? result.value.documents.filter(
            (doc) =>
              !doc.trashToken &&
              !doc.pendingMove &&
              !doc.recoveryRequired &&
              !doc.missingFile &&
              !linked.some((item) => item.documentId === doc.documentId),
          )
        : "failed",
    );
  };
  return (
    <section data-slot="matter-brief">
      <strong>{gt("Linked documents")}</strong>
      {edit ? (
        <>
          <small>
            {"addDocumentId" in edit.operation
              ? gt("Save to link the selected document.")
              : gt("Save to unlink this document. The file stays in the workbench.")}
          </small>
          <p>{edit.label}</p>
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => onEdit(null)}
          >
            {gt("Cancel document change")}
          </Button>
        </>
      ) : (
        <>
          {linked.map((doc) => (
            <Button
              key={doc.documentId}
              size="compact"
              variant="ghost-muted"
              disabled={busy}
              onClick={() =>
                onEdit({ label: doc.title, operation: { removeDocumentId: doc.documentId } })
              }
            >
              {gt("Unlink {title}", { title: doc.title })}
            </Button>
          ))}
          {matter.unavailableDocumentIndices?.map((index) => (
            <Button
              key={index}
              size="compact"
              variant="ghost-muted"
              disabled={busy}
              onClick={() =>
                onEdit({
                  label: gt("Unavailable document {number}", { number: index + 1 }),
                  operation: { removeUnavailableDocumentIndex: index },
                })
              }
            >
              {gt("Unlink unavailable document {number}", { number: index + 1 })}
            </Button>
          ))}
          {canRead && (
            <>
              <Button
                size="compact"
                disabled={busy || list === "loading"}
                onClick={() => void load()}
              >
                {gt("Choose a workbench document")}
              </Button>
              {list === "loading" ? (
                <small>
                  <T>Loading…</T>
                </small>
              ) : list === "failed" ? (
                <small role="alert">{gt("Could not load documents.")}</small>
              ) : (
                list &&
                (list.length ? (
                  list.map((doc) => (
                    <Button
                      key={doc.documentId}
                      variant="ghost-muted"
                      size="compact"
                      disabled={busy}
                      onClick={() =>
                        onEdit({
                          label: doc.title,
                          operation: { addDocumentId: doc.documentId },
                        })
                      }
                    >
                      {doc.folder ? doc.folder + "/" : ""}
                      {doc.title}
                    </Button>
                  ))
                ) : (
                  <small>{gt("No documents available.")}</small>
                ))
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

type Preview = { digest: string; contents: string; adopted: boolean };

export function LinkedDocument({
  environmentId,
  doc,
  digest,
}: {
  environmentId: EnvironmentId;
  doc: MatterCard["outputs"][number];
  digest?: string;
}) {
  const gt = useGT();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const read = useAtomCommand(projectEnvironment.workbenchDocuments, { reportFailure: false });
  const [preview, setPreview] = useState<Preview | "loading" | "failed" | null>(null);
  const request = useRef(0);
  const { documentId } = doc;
  async function show(adopted: boolean) {
    const id = ++request.current;
    setPreview("loading");
    const current = await read({ environmentId, input: { action: "read", documentId } }).catch(
      () => null,
    );
    if (id !== request.current) return;
    if (
      current?._tag !== "Success" ||
      current.value.kind !== "read" ||
      current.value.document.documentId !== documentId ||
      current.value.contents === undefined
    ) {
      setPreview("failed");
      return;
    }
    const file = current.value;
    if (adopted && digest) {
      const version = await read({
        environmentId,
        input: { action: "version", documentId, digest },
      }).catch(() => null);
      if (id !== request.current) return;
      setPreview(
        version?._tag === "Success" &&
          version.value.kind === "version" &&
          version.value.digest === digest
          ? { digest: file.digest, contents: version.value.contents, adopted }
          : "failed",
      );
    } else setPreview({ digest: file.digest, contents: current.value.contents, adopted });
  }
  if (!canRead) return <small>{gt("Document unavailable")}</small>;
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) void show(false);
        else {
          request.current++;
          setPreview(null);
        }
      }}
    >
      <summary>
        <File size={15} /> {doc.title}{" "}
        {digest && gt("At delegation · {revision}", { revision: digest.slice(0, 12) })}
      </summary>
      {digest && (
        <>
          <Button size="compact" variant="ghost-muted" onClick={() => void show(true)}>
            {gt("View adopted version")}
          </Button>
          <Button size="compact" variant="ghost-muted" onClick={() => void show(false)}>
            {gt("View current document")}
          </Button>
        </>
      )}
      {preview === "failed" ? (
        <small role="alert">
          <T>Could not read the document.</T>
        </small>
      ) : !preview || preview === "loading" ? (
        <small>
          <T>Loading…</T>
        </small>
      ) : (
        <>
          {digest && (
            <p>
              {preview.digest === digest ? gt("Unchanged") : gt("Changed since delegation")} ·{" "}
              {preview.adopted ? gt("Adopted version") : gt("Current version")} ·{" "}
              {(preview.adopted ? digest : preview.digest).slice(0, 12)}
            </p>
          )}
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{preview.contents}</pre>
        </>
      )}
    </details>
  );
}
