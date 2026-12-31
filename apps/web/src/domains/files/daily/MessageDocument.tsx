import type { BotId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type {
  WorkbenchDocument,
  WorkbenchDocumentCommand,
  WorkbenchDocumentResult,
} from "@exodus/contracts/workspace";
import { useGT, useLocale } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import type { DocumentCommand } from "./documentTypes";

export type Delivery = Extract<WorkbenchDocumentResult, { kind: "delivery" }>;

/** Read one retained, authorized source revision. No cache or fallback to current file contents. */
export function useExactDelivery(source: SourceRevisionRef | null, execute: DocumentCommand) {
  const key = source ? JSON.stringify([source.sourceId, source.revision]) : null;
  const [activeKey, setActiveKey] = useState(key);
  const [loaded, setLoaded] = useState<{ key: string; delivery: Delivery | null } | null>(null);
  const load = useEffectEvent((ref: SourceRevisionRef) =>
    execute({ action: "delivery", source: ref }).catch(() => null),
  );
  const sourceId = source?.sourceId;
  const revision = source?.revision;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- owns the bounded exact-version reader for the selected source, never a live path refresh.
  useEffect(() => {
    if (key === null || sourceId === undefined || revision === undefined) return;
    let active = true;
    const ref = { sourceId, revision };
    void load(ref).then((result) => {
      if (!active) return;
      setLoaded({
        key,
        delivery:
          result?.kind === "delivery" &&
          result.source.sourceId === sourceId &&
          result.source.revision === revision
            ? result
            : null,
      });
    });
    return () => {
      active = false;
    };
  }, [key, sourceId, revision]);
  if (activeKey !== key) {
    setActiveKey(key);
    setLoaded(null);
  }
  return key !== null && loaded?.key === key ? loaded.delivery : undefined;
}

export function MessageDocument({
  source,
  execute,
  canWrite,
  bots,
  documents,
  busy,
  onOpen,
  onCreate,
}: {
  source: SourceRevisionRef;
  execute: DocumentCommand;
  canWrite: boolean;
  bots: readonly { botId: BotId; name: string }[];
  documents: readonly WorkbenchDocument[];
  busy: boolean;
  onOpen: (id: string, delivery: Delivery) => void;
  onCreate: (input: Extract<WorkbenchDocumentCommand, { action: "create" }>) => void;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const delivery = useExactDelivery(source, execute);
  const [name, setName] = useState("");
  const [owner, setOwner] = useState("");
  const [linking, setLinking] = useState(false);
  const [failed, setFailed] = useState(false);
  if (delivery === undefined)
    return <p role="status">{zh ? gt("正在核对消息…") : gt("Checking message…")}</p>;
  if (delivery === null)
    return (
      <p role="alert">
        {zh
          ? gt("无法核对这条消息的原始版本。")
          : gt("The original message revision is unavailable.")}
      </p>
    );
  const bot = bots.find((b) => b.botId === (owner || delivery.ownerBotId || bots[0]?.botId));
  const existing = delivery.documentId;
  const candidates = documents.filter(
    (d) => !d.projectId && !d.trashToken && !d.recoveryRequired && d.ownerBotId === bot?.botId,
  );
  const reply = delivery.reply;
  async function link(documentId: string, original: Delivery) {
    setLinking(true);
    const result = await execute({ action: "link", source: original.source, documentId }).catch(
      () => null,
    );
    setLinking(false);
    if (result?.kind === "ok") onOpen(documentId, { ...original, documentId });
    else setFailed(true);
  }
  return (
    <section className="grid max-h-[45%] gap-2 overflow-auto border-b border-(--ex-border) p-3">
      <strong>{zh ? gt("消息原文") : gt("Original message")}</strong>
      <pre className="max-h-28 overflow-auto whitespace-pre-wrap">{delivery.contents}</pre>
      {existing && (
        <Button size="compact" disabled={busy} onClick={() => onOpen(existing, delivery)}>
          {zh ? gt("打开文档并定位交付版本") : gt("Open document at delivered version")}
        </Button>
      )}
      {reply && (
        <Button size="compact" disabled={busy} onClick={() => onOpen(reply.documentId, delivery)}>
          {zh ? gt("在原文档中核对回复") : gt("Review reply in original document")}
        </Button>
      )}
      {!existing && !reply && canWrite && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim() || !bot || busy || linking) return;
              onCreate({
                action: "create",
                botId: bot.botId,
                source: delivery.source,
                contents: delivery.contents,
                name: name.includes(".") ? name.trim() : name.trim() + ".md",
              });
            }}
          >
            <select
              value={bot?.botId ?? ""}
              onChange={(event) => setOwner(event.currentTarget.value)}
              aria-label={zh ? gt("保存到伙伴文件夹") : gt("Save in companion folder")}
            >
              {!bot && <option value="">{zh ? gt("选择伙伴") : gt("Choose a companion")}</option>}
              {bots.map((item) => (
                <option key={item.botId} value={item.botId}>
                  {item.name}
                </option>
              ))}
            </select>
            <Input
              size="compact"
              aria-label={zh ? gt("文档名称") : gt("Document name")}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <Button type="submit" size="compact" disabled={busy || linking || !name.trim() || !bot}>
              {zh ? gt("保存为文档") : gt("Save as document")}
            </Button>
          </form>
          {candidates.length > 0 && (
            <details>
              <summary>
                {zh ? gt("关联内容相同的已有文档") : gt("Link an identical document")}
              </summary>
              {candidates.map((item) => (
                <Button
                  key={item.documentId}
                  variant="ghost"
                  size="compact"
                  disabled={busy || linking}
                  onClick={() => void link(item.documentId, delivery)}
                >
                  {item.title}
                </Button>
              ))}
              {failed && (
                <p role="alert">
                  {zh
                    ? gt("内容不一致或无法关联。")
                    : gt("Contents differ or the link could not be confirmed.")}
                </p>
              )}
            </details>
          )}
        </>
      )}
    </section>
  );
}
