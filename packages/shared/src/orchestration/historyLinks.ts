import {
  BindingId,
  ConversationId,
  PositiveInt,
  Revision,
  SourceId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const HISTORY_LINK_PROTOCOL = "exodus";
const HISTORY_LINK_PREFIX = `${HISTORY_LINK_PROTOCOL}://history?`;

export interface HistoryLinkTarget {
  readonly conversationId: ConversationId;
  readonly bindingId?: BindingId;
  readonly turnItemId?: TurnItemId;
  readonly roomSeq?: typeof PositiveInt.Type;
  readonly messageId?: string;
  readonly sourceId?: SourceId;
  readonly revision?: Revision;
}

const decodeConversationId = Schema.decodeUnknownOption(ConversationId);
const decodeBindingId = Schema.decodeUnknownOption(BindingId);
const decodeTurnItemId = Schema.decodeUnknownOption(TurnItemId);
const decodeTrimmedString = Schema.decodeUnknownOption(TrimmedNonEmptyString);
const decodeSourceId = Schema.decodeUnknownOption(SourceId);
const decodePositiveInt = Schema.decodeUnknownOption(PositiveInt);
const decodeRevision = Schema.decodeUnknownOption(Revision);

const HISTORY_HREF_PATTERN = new RegExp(
  [
    String.raw`\\[!-/:-@[-\`{-~]`,
    String.raw`(?<fence>(\`{3,}|~{3,})[\s\S]*?(?:\2|$))`,
    String.raw`(?<span>(\`+)[^\n]*?\4)`,
    String.raw`\[[^[\]\n]*\]\((?:<(?<angleHref>exodus:\/\/history\?[^\s<>]+)>|(?<href>exodus:\/\/history\?[^\s>)]+))\)`,
    String.raw`<(?<autolink>exodus:\/\/history\?[^\s<>]+)>`,
    String.raw`(?<![A-Za-z0-9%/?#=&@+-])(?<bare>exodus:\/\/history\?[^\s<>)\]]+)`,
  ].join("|"),
  "g",
);

function parseStrictPositiveInt(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function cleanMarkdownLabel(label: string | undefined): string | undefined {
  const cleaned = label
    ?.replace(/[[\]\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned && cleaned.length > 0 ? cleaned : undefined;
}

export function formatHistoryLinkHref(target: HistoryLinkTarget): string {
  const params = new URLSearchParams();
  params.set("conversationId", target.conversationId);
  if (target.bindingId !== undefined) params.set("bindingId", target.bindingId);
  if (target.turnItemId !== undefined) params.set("turnItemId", target.turnItemId);
  if (target.roomSeq !== undefined) params.set("roomSeq", String(target.roomSeq));
  if (target.messageId !== undefined && target.messageId.trim().length > 0) {
    params.set("messageId", target.messageId.trim());
  }
  if (target.sourceId !== undefined) params.set("sourceId", target.sourceId);
  if (target.revision !== undefined) params.set("revision", String(target.revision));
  return `${HISTORY_LINK_PREFIX}${params.toString()}`;
}

export function formatHistoryMarkdownLink(target: HistoryLinkTarget, label?: string): string {
  const href = formatHistoryLinkHref(target);
  const cleaned = cleanMarkdownLabel(label);
  const destination = /[()]/.test(href) ? `<${href}>` : href;
  return cleaned === undefined ? `<${href}>` : `[${cleaned}](${destination})`;
}

export function parseHistoryLinkHref(href: string): HistoryLinkTarget | null {
  if (!href.startsWith(HISTORY_LINK_PREFIX)) return null;
  const queryText = href.slice(HISTORY_LINK_PREFIX.length);
  if (queryText.length === 0) return null;
  const params = new URLSearchParams(queryText);

  const rawConversationId = params.get("conversationId");
  const conversationId =
    rawConversationId === null ? null : Option.getOrNull(decodeConversationId(rawConversationId));
  if (conversationId === null) return null;

  const rawBindingId = params.get("bindingId");
  const bindingId =
    rawBindingId === null ? undefined : Option.getOrNull(decodeBindingId(rawBindingId));
  if (rawBindingId !== null && bindingId === null) return null;

  const rawTurnItemId = params.get("turnItemId");
  const turnItemId =
    rawTurnItemId === null ? undefined : Option.getOrNull(decodeTurnItemId(rawTurnItemId));
  if (rawTurnItemId !== null && turnItemId === null) return null;

  const rawRoomSeq = params.get("roomSeq");
  let roomSeq: typeof PositiveInt.Type | undefined;
  if (rawRoomSeq !== null) {
    const parsed = parseStrictPositiveInt(rawRoomSeq);
    const decoded = parsed === null ? null : Option.getOrNull(decodePositiveInt(parsed));
    if (decoded === null) return null;
    roomSeq = decoded;
  }

  const rawMessageId = params.get("messageId");
  const messageId =
    rawMessageId === null ? undefined : Option.getOrNull(decodeTrimmedString(rawMessageId));
  if (rawMessageId !== null && messageId === null) return null;

  const rawSourceId = params.get("sourceId");
  const sourceId = rawSourceId === null ? undefined : Option.getOrNull(decodeSourceId(rawSourceId));
  if (rawSourceId !== null && sourceId === null) return null;

  const rawRevision = params.get("revision");
  let revision: Revision | undefined;
  if (rawRevision !== null) {
    const parsed = parseStrictPositiveInt(rawRevision);
    const decoded = parsed === null ? null : Option.getOrNull(decodeRevision(parsed));
    if (decoded === null) return null;
    revision = decoded;
  }

  return {
    conversationId,
    ...(bindingId === undefined || bindingId === null ? {} : { bindingId }),
    ...(turnItemId === undefined || turnItemId === null ? {} : { turnItemId }),
    ...(roomSeq === undefined ? {} : { roomSeq }),
    ...(messageId === undefined || messageId === null ? {} : { messageId }),
    ...(sourceId === undefined || sourceId === null ? {} : { sourceId }),
    ...(revision === undefined ? {} : { revision }),
  };
}

export function hasHistoryLinks(markdown: string): boolean {
  return markdown.includes(HISTORY_LINK_PREFIX);
}

export function extractHistoryLinks(markdown: string): ReadonlyArray<HistoryLinkTarget> {
  if (!hasHistoryLinks(markdown)) return [];
  const results: Array<HistoryLinkTarget> = [];
  const seen = new Set<string>();
  const pattern = new RegExp(HISTORY_HREF_PATTERN);
  for (let match = pattern.exec(markdown); match !== null; match = pattern.exec(markdown)) {
    const href =
      match.groups?.angleHref ?? match.groups?.href ?? match.groups?.autolink ?? match.groups?.bare;
    if (href === undefined) continue;
    const parsed = parseHistoryLinkHref(href);
    if (parsed === null) continue;
    const canonical = formatHistoryLinkHref(parsed);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    results.push(parsed);
  }
  return results;
}
