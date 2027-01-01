import type { BotId } from "@exodus/contracts/protocol/identity";
import type {
  WorkbenchDocumentCommand,
  WorkbenchDocumentResult,
} from "@exodus/contracts/workspace";
import { useGT } from "gt-react";
import { useState } from "react";
import type { CodeEditorSelection } from "~/domains/editing/editingTypes";
import { Button } from "~/ui/primitives/button";
import type { AskForRevision, DocumentCommand, OpenDocument } from "./documentTypes";
import { DocumentExport } from "./DocumentExport";
import type { Delivery } from "./MessageDocument";

type Revision = Extract<WorkbenchDocumentCommand, { action: "applyReply" | "undo" }>;
type History = Extract<WorkbenchDocumentResult, { kind: "history" }>;

export function DocumentCollaboration({
  file,
  canWrite,
  busy,
  bots,
  execute,
  delivery,
  selection,
  ask,
  onRefresh,
}: {
  file: OpenDocument;
  canWrite: boolean;
  busy: boolean;
  bots: readonly { botId: BotId; name: string }[];
  execute: DocumentCommand;
  delivery: Delivery | null;
  selection: CodeEditorSelection | null;
  ask: AskForRevision | undefined;
  onRefresh: () => Promise<void>;
}) {
  const gt = useGT();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<History>();
  const [version, setVersion] = useState<{ digest: string; contents: string }>();
  const [preview, setPreview] = useState<{ input: Revision; contents: string }>();
  const [asked, setAsked] = useState(false);
  const { documentId, ownerBotId, sharedWith } = file.document;
  const owner = bots.find((item) => item.botId === ownerBotId);
  const locked = busy || pending;
  const dirty = file.contents !== file.original;
  const reply = delivery?.reply?.documentId === documentId ? delivery.reply : null;
  const delivered = delivery?.documentId === documentId ? delivery : null;
  const revision = {
    digest: file.digest,
    mtimeNs: file.mtimeNs,
    byteSize: new TextEncoder().encode(file.original).length,
  };
  const edit = {
    documentId,
    expectedDigest: file.digest,
    expectedMtimeNs: file.mtimeNs,
    mode: { kind: "preview", draft: file.contents },
    protectedLines: [],
  } as const;
  const canSelect =
    selection && selection.end > selection.start && selection.end - selection.start <= 4096;
  const range = canSelect ? { from: selection.start, to: selection.end } : null;
  async function run(input: WorkbenchDocumentCommand) {
    if (locked) return;
    setPending(true);
    setNotice("");
    setPreview(undefined);
    const result = await execute(input).catch(() => null);
    if (result?.kind === "history") setHistory(result);
    else if (result?.kind === "version") setVersion(result);
    else if (result?.kind === "location") {
      setNotice(
        gt("Verified lines {start} to {end}", { start: result.startLine, end: result.endLine }),
      );
    } else if (
      result?.kind === "preview" &&
      (input.action === "applyReply" || input.action === "undo") &&
      !result.conflicts.length
    ) {
      setPreview({ input, contents: result.contents });
    } else if (result?.kind === "revised" || (result?.kind === "ok" && input.action !== "reveal")) {
      await onRefresh();
      setHistory(undefined);
      setNotice(gt("Change confirmed."));
    } else if (result?.kind !== "ok") {
      setNotice(
        result?.kind === "denied"
          ? gt("Access denied.")
          : gt("Could not confirm the operation. Check the version, access or conflicting lines."),
      );
    }
    setPending(false);
  }
  async function requestReply() {
    if (!ask || !range || locked || dirty || asked) return;
    setPending(true);
    const status = await ask(
      {
        documentId,
        ownerBotId,
        revision,
        selection: range,
        replaceSelection: true,
        includeName: false,
        diagnostics: false,
      },
      gt("Rewrite the selection and return only replacement text."),
    ).catch(() => "unknown");
    setPending(false);
    setAsked(status !== "denied");
    setNotice(
      status === "accepted"
        ? gt("Request accepted. Select the reply in Main to review it in the document.")
        : status === "unknown"
          ? gt("Delivery unknown. Check Main before sending again.")
          : gt("Access denied."),
    );
  }
  return (
    <section className="grid max-h-[48%] gap-2 overflow-auto border-b border-(--ex-border) p-3">
      <div className="flex flex-wrap gap-1">
        <Button
          size="compact"
          variant="outline"
          disabled={locked}
          onClick={() => void run({ action: "history", documentId })}
        >
          {gt("Version history")}
        </Button>
        {canWrite && (
          <Button
            size="compact"
            variant="ghost"
            disabled={locked}
            onClick={() => void run({ action: "reveal", documentId })}
          >
            {gt("Show in file manager")}
          </Button>
        )}
        {range && (
          <Button
            size="compact"
            variant="ghost"
            disabled={locked || dirty}
            onClick={() => void run({ action: "locate", documentId, revision, ...range })}
          >
            {gt("Locate selection")}
          </Button>
        )}
      </div>
      {range && owner && ask && canWrite && !file.document.projectId && (
        <Button
          size="compact"
          variant="outline"
          disabled={locked || dirty || asked}
          onClick={() => void requestReply()}
        >
          {gt("Send only selection to {name} for rewrite", { name: owner.name })}
        </Button>
      )}
      {delivered && (
        <>
          <strong>
            {gt("Delivered version")} · {delivered.digest.slice(0, 12)}
          </strong>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap">{delivered.contents}</pre>
        </>
      )}
      {reply && canWrite && (
        <Button
          size="compact"
          variant="outline"
          disabled={locked || dirty}
          onClick={() => void run({ ...edit, action: "applyReply", runId: reply.runId })}
        >
          {gt("Preview reply edit")}
        </Button>
      )}
      {history && (
        <div className="grid gap-1">
          {history.versions.map((v) => (
            <Button
              key={v.digest}
              size="compact"
              variant="ghost"
              disabled={locked}
              onClick={() => void run({ action: "version", documentId, digest: v.digest })}
            >
              {v.capturedAt} · {v.digest.slice(0, 12)}
              {file.digest === v.digest && gt("Current")}
              {history.origins.some((ref) => ref.digest === v.digest) && gt("From message")}
            </Button>
          ))}
          {canWrite &&
            history.edits.map((item) => (
              <Button
                key={item.runId}
                size="compact"
                variant="outline"
                disabled={locked || dirty}
                onClick={() =>
                  void run({
                    ...edit,
                    action: "undo",
                    beforeDigest: item.beforeDigest,
                    afterDigest: item.afterDigest,
                  })
                }
              >
                {gt("Preview undo reply")} · {item.afterDigest.slice(0, 12)}
              </Button>
            ))}
        </div>
      )}
      {version && (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{version.contents}</pre>
      )}
      {preview && canWrite && (
        <>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{preview.contents}</pre>
          <Button
            size="compact"
            disabled={
              locked ||
              dirty ||
              preview.input.expectedDigest !== file.digest ||
              preview.input.expectedMtimeNs !== file.mtimeNs
            }
            onClick={() =>
              void run({ ...preview.input, mode: { kind: "commit", editor: "clean" } })
            }
          >
            {gt("Confirm revision")}
          </Button>
        </>
      )}
      {canWrite && !file.document.projectId && (
        <>
          <div className="flex flex-wrap gap-1">
            {bots
              .filter((bot) => bot.botId !== ownerBotId)
              .map((bot) => {
                const shared = sharedWith.includes(bot.botId);
                return (
                  <Button
                    size="compact"
                    variant="ghost"
                    key={bot.botId}
                    disabled={locked || dirty}
                    onClick={() =>
                      void run({
                        action: shared ? "revoke" : "share",
                        documentId,
                        botId: bot.botId,
                      })
                    }
                  >
                    {shared
                      ? gt("Revoke sharing with {name}", { name: bot.name })
                      : gt("Share with {name}", { name: bot.name })}
                  </Button>
                );
              })}
          </div>
          <DocumentExport file={file} disabled={locked || dirty} execute={execute} />
        </>
      )}
      {dirty && <p>{gt("Save changes first.")}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
