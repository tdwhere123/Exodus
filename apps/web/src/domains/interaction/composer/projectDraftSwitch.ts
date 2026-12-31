import type { ConversationDraft } from "../target/interactionTargetTypes";

/** Only a literal writing draft may follow an explicit project switch.
 * A rich reference, selection, attachment, or separately chosen Matter remains
 * bound to its original target and must be confirmed by the person. */
export function canFollowProjectSwitch(
  draft: ConversationDraft | undefined,
  version: number | null | undefined,
) {
  if (
    !draft ||
    !draft.text.trim() ||
    draft.attachments.length ||
    draft.selection ||
    draft.replyToMessageId ||
    draft.replyBotId ||
    draft.mainTarget?.matterId !== undefined ||
    draft.mainTarget?.expectedVersion !== version
  )
    return false;
  // Rich editor snapshots can include resource links, inline mentions, and
  // attachments even when the serialized text looks ordinary.
  const plain = (node: unknown): boolean => {
    if (typeof node !== "object" || node === null) return false;
    const n = node as Record<string, unknown>;
    if (n.attrs !== undefined || n.marks !== undefined) return false;
    if (n.type === "text") return typeof n.text === "string";
    if (n.type === "hardBreak") return true;
    return (
      (n.type === "doc" || n.type === "paragraph") &&
      (n.content === undefined || (Array.isArray(n.content) && n.content.every(plain)))
    );
  };
  return draft.richDoc === undefined || plain(draft.richDoc);
}
