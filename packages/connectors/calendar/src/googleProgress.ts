// @effect-diagnostics-next-line nodeBuiltinImport:off -- Bind continuation to the normalized source.
import * as NodeCrypto from "node:crypto";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ObservationInstant } from "@exodus/contracts/observation";
import { eventKey } from "./event.ts";

export const GOOGLE_PAGE_SIZE = 50;
export const GOOGLE_REQUEST_LIMIT = 4;
const MAX_PAGE_BYTES = 1_048_576;
const TOKEN_TAIL = 8;
const shortText = (maxLength: number) => Schema.String.check(Schema.isMaxLength(maxLength));
const opaqueToken = (size: number) =>
  shortText(size).check(Schema.isMinLength(1), Schema.isPattern(/^[\x21-\x7e]+$/));
const PageToken = opaqueToken(1024);
const SyncToken = opaqueToken(2048);
const Hash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const Epoch = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
const Stamp = Schema.Int.check(Schema.isBetween({ minimum: -8.64e15, maximum: 8.64e15 }));
const strict = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });
const Event = strict({
  key: shortText(512),
  uid: shortText(256).check(Schema.isMinLength(1)),
  recurrenceId: Schema.NullOr(ObservationInstant),
  startsAt: ObservationInstant,
  endsAt: ObservationInstant,
  allDay: Schema.Boolean,
  summary: shortText(256),
  location: Schema.NullOr(shortText(160)),
  cancelled: Schema.Boolean,
  attendees: Schema.Array(strict({ name: shortText(80) })).check(Schema.isMaxLength(8)),
  sourceId: Schema.optionalKey(shortText(256).check(Schema.isMinLength(1))),
}).check(
  Schema.makeFilter((event) => event.key === eventKey(event.uid, event.recurrenceId), {
    expected: "canonical event key",
  }),
);

const Page = strict({
  items: Schema.Array(Event).check(Schema.isMaxLength(GOOGLE_PAGE_SIZE)),
  offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: GOOGLE_PAGE_SIZE })),
  nextPageToken: Schema.NullOr(PageToken),
  nextSyncToken: Schema.NullOr(SyncToken),
  fetchedAt: ObservationInstant,
}).check(
  Schema.makeFilter(
    (page) =>
      page.offset <= page.items.length &&
      (page.nextPageToken === null) !== (page.nextSyncToken === null) &&
      new TextEncoder().encode(JSON.stringify(page)).length <= MAX_PAGE_BYTES,
    { expected: "one bounded page with an unambiguous continuation" },
  ),
);

const GoogleProgress = strict({
  version: Schema.Literal(1),
  identity: Hash,
  epoch: Epoch,
  kind: Schema.Literals(["snapshot", "incremental"]),
  anchor: Schema.NullOr(SyncToken),
  authorityGeneration: Schema.NullOr(Epoch),
  startMs: Stamp,
  endMs: Stamp,
  priorThrough: Schema.NullOr(ObservationInstant),
  pageToken: Schema.NullOr(PageToken),
  previousPages: Schema.Array(Hash).check(Schema.isMaxLength(TOKEN_TAIL)),
  pending: Schema.NullOr(Page),
  final: Schema.NullOr(strict({ sync: SyncToken, fetchedAt: ObservationInstant })),
}).check(
  Schema.makeFilter(
    (p) =>
      p.endMs > p.startMs &&
      (p.anchor === null) === (p.kind === "snapshot") &&
      (p.final === null || (p.pending === null && p.pageToken === null && p.kind === "snapshot")) &&
      (p.pending === null ||
        p.pending.nextPageToken === null ||
        !p.previousPages.includes(pageFingerprint(p.pending.nextPageToken))),
    { expected: "internally consistent Google Calendar scan" },
  ),
);

export type GoogleProgress = typeof GoogleProgress.Type;
export type GooglePendingPage = typeof Page.Type;
const decodeGoogleProgress = Schema.decodeUnknownOption(GoogleProgress);
const decodePage = Schema.decodeUnknownOption(Page);
export const googlePendingPage = (value: unknown) => Option.getOrUndefined(decodePage(value));
export const googleScanIdentity = (target: string, filter: string) =>
  pageFingerprint(target + "\0" + filter);

function pageFingerprint(value: string) {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function acceptPageToken(progress: GoogleProgress, token: string | null) {
  return (
    token === null ||
    (token !== progress.pageToken && !progress.previousPages.includes(pageFingerprint(token)))
  );
}
export function nextPages(progress: GoogleProgress, token: string) {
  return [...progress.previousPages, pageFingerprint(token)].slice(-TOKEN_TAIL);
}
export function googleProgressFromCheckpoint(value: unknown): GoogleProgress | null | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (!Object.hasOwn(value, "googleScan")) return null;
  return Option.getOrUndefined(decodeGoogleProgress((value as { googleScan: unknown }).googleScan));
}
