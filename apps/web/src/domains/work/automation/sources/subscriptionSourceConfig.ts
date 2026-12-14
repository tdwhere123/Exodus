import type { SecretRequestSource } from "@exodus/client-runtime/access";
import {
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  GMAIL_OBSERVATION_SOURCE_KIND as MAIL_SOURCE_KIND,
  MailSubscriptionConfig,
  gmailConfigFromRecord,
  normalizeMailFilter,
  normalizeMailTarget,
  IMAP_CONNECTOR_KIND,
  IMAP_READONLY_SCOPE,
  ImapSubscriptionConfig,
  imapConfigFromRecord,
  normalizeImapFilter,
  normalizeImapTarget,
} from "@exodus/contracts/observation";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import type {
  ExternalAccountPublic,
  ObservationSourceCatalogEntry,
  ObservationSourceKind,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { GOOGLE_CALENDAR_READONLY_SCOPE } from "./externalAccountModel";
import {
  buildCalDavIdentity,
  isCalDavWindowField,
  readStoredCalDavIdentity,
  type CalDavDraftFields,
} from "./calDavSubscriptionConfig";
import {
  canonicalSubscriptionUrl,
  readStoredCalendarRecord,
  sha256Hex,
  type SubscriptionIdentity,
} from "./subscriptionRegistryWire";
import { CANONICAL_OBSERVATION_SOURCE_KINDS } from "../connected/grantAndSubscriptionCommands";

export {
  canonicalSubscriptionUrl as canonicalNewsFeedUrl,
  sha256Hex,
  type SubscriptionIdentity,
} from "./subscriptionRegistryWire";

export const WORKSPACE_FILES_SOURCE_KIND = "builtin.workspace-files";
const NEWS_SOURCE_KIND = "external.news";
export const CALENDAR_SOURCE_KIND = "external.calendar";
const NEWS_CREDENTIAL_SCOPE_KEY = "user:news";
const NEWS_DEFAULT_POLL_INTERVAL_SECONDS = 900;
const NEWS_DEFAULT_MAX_ITEMS = 20;
const WORKSPACE_FILE_DEFAULT_DEBOUNCE_MS = 400;

const NEWS_POLL_INTERVALS = [900, 3_600, 21_600, 86_400] as const;
const LEGACY_SOURCE_KINDS = new Set<string>([
  ...CANONICAL_OBSERVATION_SOURCE_KINDS,
  "schedule",
  "webhook",
  "pull_request",
  "issue",
  "host_perception",
  "workflow",
]);

export interface SubscriptionSourceDraft extends CalDavDraftFields {
  readonly feedUrl: string;
  readonly keywords: string;
  readonly titleIncludes: string;
  readonly pollIntervalSeconds: number;
  readonly directory: string;
  readonly includeGlobs: string;
  readonly excludeGlobs: string;
  readonly respectGitignore: boolean;
  readonly watchProjectId: string;
  readonly calDavSavedPosture: "new" | "retained" | "replace";
}

export function emptySubscriptionSourceDraft(): SubscriptionSourceDraft {
  return {
    feedUrl: "",
    keywords: "",
    titleIncludes: "",
    pollIntervalSeconds: NEWS_DEFAULT_POLL_INTERVAL_SECONDS,
    directory: "",
    includeGlobs: "",
    excludeGlobs: "",
    respectGitignore: true,
    watchProjectId: "",
    registryValues: {},
    calDavProviderId: "",
    calDavReferenceText: "",
    calDavSavedPosture: "new",
  };
}

export type SourceFormPosture =
  | "legacy"
  | "workspace-files"
  | "news"
  | "mail"
  | "registry"
  | "collection-unavailable";

function isCalendarOrMailSourceKind(kind: string): boolean {
  return /(?:^|\.)(?:calendar|caldav|ics|mail|gmail|imap)(?:\.|$)|google-calendar|google-gmail/.test(
    kind,
  );
}

function isLegacyEditorSourceKind(kind: string): boolean {
  return LEGACY_SOURCE_KINDS.has(kind);
}

export function listEditorSourceKinds(
  catalog: readonly ObservationSourceCatalogEntry[] | null,
): readonly ObservationSourceKind[] {
  if (catalog === null) return CANONICAL_OBSERVATION_SOURCE_KINDS;
  return catalog.map((entry) => entry.kind);
}

export function sourceFormPosture(
  kind: string,
  catalog: readonly ObservationSourceCatalogEntry[] | null,
): SourceFormPosture {
  const entry = catalog?.find((candidate) => candidate.kind === kind);
  if (kind === WORKSPACE_FILES_SOURCE_KIND) {
    return entry ? "workspace-files" : "collection-unavailable";
  }
  if (kind === NEWS_SOURCE_KIND) return entry ? "news" : "collection-unavailable";
  if (kind === MAIL_SOURCE_KIND) return entry ? "mail" : "collection-unavailable";
  if (isLegacyEditorSourceKind(kind)) return "legacy";
  if (!entry || entry.fields.length === 0) return "collection-unavailable";
  return "registry";
}

export function catalogCollectsCalendarOrMail(
  catalog: readonly ObservationSourceCatalogEntry[] | null,
): boolean {
  return (
    catalog?.some(
      (entry) =>
        entry.kind === MAIL_SOURCE_KIND ||
        (isCalendarOrMailSourceKind(entry.kind) && entry.fields.length > 0),
    ) ?? false
  );
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].toSorted((left, right) => left.localeCompare(right));
}

function splitList(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

interface CanonicalWorkspaceFileDraft {
  readonly projectId?: string;
  readonly directory?: string;
  readonly includeGlobs: readonly string[];
  readonly excludeGlobs: readonly string[];
  readonly respectGitignore: boolean;
  readonly debounceMs: number;
}

interface WorkspaceFileIdentity {
  readonly targetKey: string;
  readonly credentialScopeKey: string;
  readonly filterDigest: string;
}

export function buildWorkspaceFileIdentity(input: {
  readonly ownerKind: ObservationSubscription["ownerKind"];
  readonly subscriptionProjectId: string | null;
  readonly draft: SubscriptionSourceDraft;
}):
  | {
      readonly ok: true;
      readonly identity: WorkspaceFileIdentity;
      readonly config: CanonicalWorkspaceFileDraft;
    }
  | { readonly ok: false; readonly message: string } {
  const watchProject =
    input.ownerKind === "project"
      ? input.subscriptionProjectId?.trim() || ""
      : input.draft.watchProjectId.trim();
  const directory = input.draft.directory.trim();
  if (input.ownerKind === "project" && watchProject.length === 0) {
    return {
      ok: false,
      message: m(msg("Select a project for project-scoped subscriptions.")),
    };
  }
  if (watchProject.length === 0 && directory.length === 0) {
    return {
      ok: false,
      message: m(msg("Choose a project or a directory to watch.")),
    };
  }
  if (directory.length > 1024) {
    return { ok: false, message: m(msg("The watch directory is too long.")) };
  }
  const includeGlobs = uniqueSorted(splitList(input.draft.includeGlobs));
  const excludeGlobs = uniqueSorted(splitList(input.draft.excludeGlobs));
  if (includeGlobs.length > 64 || excludeGlobs.length > 64) {
    return { ok: false, message: m(msg("Use at most 64 glob rules.")) };
  }
  if ([...includeGlobs, ...excludeGlobs].some((pattern) => pattern.length > 256)) {
    return { ok: false, message: m(msg("A glob rule is too long.")) };
  }
  const canonical = {
    ...(watchProject.length === 0 ? {} : { projectId: watchProject }),
    ...(directory.length === 0 ? {} : { directory }),
    includeGlobs,
    excludeGlobs,
    respectGitignore: input.draft.respectGitignore,
    debounceMs: WORKSPACE_FILE_DEFAULT_DEBOUNCE_MS,
  };
  const filterDigest = JSON.stringify({
    includeGlobs,
    excludeGlobs,
    respectGitignore: canonical.respectGitignore,
    debounceMs: canonical.debounceMs,
  });
  return {
    ok: true,
    config: canonical,
    identity: {
      targetKey: JSON.stringify(canonical),
      credentialScopeKey: watchProject.length > 0 ? watchProject : directory,
      filterDigest,
    },
  };
}

function canonicalNewsFilter(draft: SubscriptionSourceDraft) {
  const keywords = uniqueSorted(splitList(draft.keywords).map((keyword) => keyword.toLowerCase()));
  return {
    keywords,
    maxItems: NEWS_DEFAULT_MAX_ITEMS,
    pollIntervalSeconds: draft.pollIntervalSeconds,
    titleIncludes: draft.titleIncludes.trim().toLowerCase(),
  };
}

/** SHA-256 hex of UTF-8 bytes. Works on LAN HTTP, where `crypto.subtle` is absent. */
export function buildNewsIdentity(draft: SubscriptionSourceDraft):
  | {
      readonly ok: true;
      readonly identity: {
        readonly targetKey: string;
        readonly credentialScopeKey: string;
        readonly filterDigest: string;
      };
    }
  | { readonly ok: false; readonly message: string } {
  const targetKey = canonicalSubscriptionUrl(draft.feedUrl);
  if (targetKey === undefined) {
    return {
      ok: false,
      message: m(msg("Enter an http or https feed URL without embedded credentials.")),
    };
  }
  const keywords = splitList(draft.keywords);
  if (keywords.length > 8 || keywords.some((keyword) => keyword.length > 64)) {
    return { ok: false, message: m(msg("Use at most 8 keywords, each up to 64 characters.")) };
  }
  if (draft.titleIncludes.trim().length > 160) {
    return { ok: false, message: m(msg("The title filter is too long.")) };
  }
  if (!NEWS_POLL_INTERVALS.some((interval) => interval === draft.pollIntervalSeconds)) {
    return { ok: false, message: m(msg("Choose a supported poll interval.")) };
  }
  const body = JSON.stringify(canonicalNewsFilter(draft));
  const digest = sha256Hex(body);
  return {
    ok: true,
    identity: {
      targetKey,
      credentialScopeKey: NEWS_CREDENTIAL_SCOPE_KEY,
      filterDigest: `news:v1:${digest}:${body}`,
    },
  };
}

function readRegistryValues(
  fields: ObservationSourceCatalogEntry["fields"],
  values: Readonly<Record<string, string>>,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly message: string } {
  const record: Record<string, string> = {};
  for (const field of fields) {
    const value = (values[field.name] ?? "").trim();
    if (field.required && value.length === 0) {
      return {
        ok: false,
        message: m(msg("Fill every required field for this connector.")),
      };
    }
    if (value.length > 0) record[field.name] = value;
  }
  if (Object.keys(record).length === 0) {
    return {
      ok: false,
      message: m(msg("This connector has no saved configuration yet.")),
    };
  }
  return { ok: true, record };
}

export function isGoogleCalendarDraft(
  sourceKind: string,
  draft: SubscriptionSourceDraft | undefined,
) {
  return sourceKind === CALENDAR_SOURCE_KIND && draft?.registryValues.access?.trim() === "google";
}

export function isCalDavDraft(sourceKind: string, draft: SubscriptionSourceDraft | undefined) {
  return sourceKind === CALENDAR_SOURCE_KIND && draft?.registryValues.access?.trim() === "caldav";
}

export function directCalendarFields(
  fields: ObservationSourceCatalogEntry["fields"],
  access: string | undefined,
) {
  switch (access?.trim()) {
    case "caldav":
      return fields.filter((field) => field.name === "access" || isCalDavWindowField(field.name));
    case "ics":
      return fields.filter(
        (field) =>
          field.name === "access" || field.name === "feedUrl" || isCalDavWindowField(field.name),
      );
    default:
      return fields.filter((field) => field.name === "access");
  }
}

const googleCalendarFieldNames = new Set([
  "access",
  "accountId",
  "calendarId",
  "pastDays",
  "futureDays",
  "reminderLeadMinutes",
  "pollIntervalSeconds",
]);

export function googleCalendarFields(fields: ObservationSourceCatalogEntry["fields"]) {
  return fields.filter((field) => googleCalendarFieldNames.has(field.name));
}

export function availableGoogleCalendarAccounts(accounts: readonly ExternalAccountPublic[]) {
  return accounts.filter(
    (account) =>
      account.status === "active" &&
      account.revokedAt === null &&
      account.connectorKind === "google-calendar" &&
      account.scopes.includes(GOOGLE_CALENDAR_READONLY_SCOPE),
  );
}

function readStoredGoogleCalendarValues(
  subscription: ObservationSubscription | null,
): Readonly<Record<string, string>> | null {
  if (subscription?.sourceKind !== CALENDAR_SOURCE_KIND) return null;
  const stored = readStoredCalendarRecord(subscription.filterDigest);
  if (stored?.record.access !== "google") return null;
  const fields = Object.fromEntries(
    Object.entries(stored.record).flatMap(([name, value]) =>
      googleCalendarFieldNames.has(name) && (typeof value === "string" || typeof value === "number")
        ? [[name, String(value)]]
        : [],
    ),
  );
  const storedTarget = /^google:([^/]+)\/([^/]+)$/.exec(subscription.targetKey);
  if (stored.marker === "calendar:v1:" && storedTarget?.[1] && storedTarget[2]) {
    fields.accountId = storedTarget[1];
    fields.calendarId = storedTarget[2];
  }
  return { ...fields, access: "google" };
}

function readStoredCalDav(subscription: ObservationSubscription | null) {
  return subscription?.sourceKind === CALENDAR_SOURCE_KIND
    ? readStoredCalDavIdentity(subscription)
    : null;
}

function buildGoogleCalendarIdentity(
  draft: SubscriptionSourceDraft,
  accounts: readonly ExternalAccountPublic[],
  entry: ObservationSourceCatalogEntry,
  editing: ObservationSubscription | null,
  stored: ReturnType<typeof readStoredGoogleCalendarValues>,
): SubscriptionIdentity {
  const accountId = (stored ?? draft.registryValues).accountId;
  const account = availableGoogleCalendarAccounts(accounts).find(
    (item) => item.accountId === accountId,
  );
  if (editing) {
    if (
      stored === null ||
      !account ||
      editing.ownerKind !== "user_private" ||
      editing.ownerId !== "user" ||
      editing.projectId !== null ||
      editing.exclusiveBotId !== null ||
      editing.credentialScopeKey !== account.credentialScopeKey
    ) {
      return {
        ok: false,
        message: m(
          msg(
            "This Google Calendar subscription cannot be reconnected in place. Create a new personal subscription.",
          ),
        ),
      };
    }
    return {
      ok: true,
      precise: true,
      clearSchedule: true,
      targetKey: editing.targetKey,
      credentialScopeKey: editing.credentialScopeKey,
      filterDigest: editing.filterDigest,
    };
  }
  if (!account) {
    return {
      ok: false,
      message: m(msg("Choose a connected Google Calendar account with read-only access.")),
    };
  }
  const fields = readRegistryValues(googleCalendarFields(entry.fields), draft.registryValues);
  if (!fields.ok) return fields;
  const calendarId = fields.record.calendarId ?? "primary";
  const body = JSON.stringify({ ...fields.record, accountId: account.accountId, access: "google" });
  return {
    ok: true,
    precise: true,
    clearSchedule: true,
    targetKey: `google:${account.accountId}/${calendarId}`,
    credentialScopeKey: account.credentialScopeKey,
    filterDigest: `registry:v1:${sha256Hex(body)}:${body}`,
  };
}

export function availableGmailAccounts(accounts: readonly ExternalAccountPublic[]) {
  return accounts.filter(
    (account) =>
      account.status === "active" &&
      account.connectorKind === GMAIL_CONNECTOR_KIND &&
      account.scopes.includes(GMAIL_READONLY_SCOPE),
  );
}

export function availableImapAccounts(accounts: readonly ExternalAccountPublic[]) {
  return accounts.filter(
    (account) =>
      account.status === "active" &&
      account.connectorKind === IMAP_CONNECTOR_KIND &&
      account.scopes.includes(IMAP_READONLY_SCOPE),
  );
}

const decodeImapForm = Schema.decodeUnknownOption(ImapSubscriptionConfig);
const decodeGmailForm = Schema.decodeUnknownOption(MailSubscriptionConfig);
function buildMailIdentity(
  draft: SubscriptionSourceDraft,
  accounts: readonly ExternalAccountPublic[],
  editing: ObservationSubscription | null,
): SubscriptionIdentity {
  if (editing?.sourceKind === MAIL_SOURCE_KIND) {
    return {
      ok: true,
      precise: true,
      clearSchedule: true,
      targetKey: editing.targetKey,
      credentialScopeKey: editing.credentialScopeKey,
      filterDigest: editing.filterDigest,
    };
  }
  if (draft.registryValues.mailProvider === "imap") {
    const account = availableImapAccounts(accounts).find(
      (item) => item.accountId === draft.registryValues.accountId,
    );
    if (!account)
      return {
        ok: false,
        message: m(msg("Choose a registered IMAP account with read-only access.")),
      };
    const config = Option.getOrUndefined(
      decodeImapForm({
        accountId: account.accountId,
        mailbox: draft.registryValues.mailbox?.trim() || "INBOX",
      }),
    );
    if (!config) return { ok: false, message: m(msg("Enter a valid IMAP mailbox name.")) };
    return {
      ok: true,
      precise: true,
      clearSchedule: true,
      targetKey: normalizeImapTarget(config),
      credentialScopeKey: account.credentialScopeKey,
      filterDigest: normalizeImapFilter(config),
    };
  }
  const account = availableGmailAccounts(accounts).find(
    (item) => item.accountId === draft.registryValues.accountId,
  );
  if (!account)
    return {
      ok: false,
      message: m(msg("Choose a connected Gmail account with read-only access.")),
    };
  const label = draft.registryValues.label?.trim() ?? "";
  const sender = draft.registryValues.sender?.trim() ?? "";
  const config = Option.getOrUndefined(
    decodeGmailForm({
      accountId: account.accountId,
      ...(label === "" ? {} : { label }),
      ...(sender === "" ? {} : { sender }),
    }),
  );
  if (!config)
    return { ok: false, message: m(msg("Enter a valid Gmail label ID and sender address.")) };
  return {
    ok: true,
    precise: true,
    clearSchedule: true,
    targetKey: normalizeMailTarget(config),
    credentialScopeKey: account.credentialScopeKey,
    filterDigest: normalizeMailFilter(config),
  };
}

export function resolveSubscriptionIdentity(input: {
  readonly sourceKind: string;
  readonly targetKey: string;
  readonly catalog: readonly ObservationSourceCatalogEntry[] | null;
  readonly draft: SubscriptionSourceDraft;
  readonly ownerKind: ObservationSubscription["ownerKind"];
  readonly subscriptionProjectId: string | null;
  readonly externalAccounts?: readonly ExternalAccountPublic[] | undefined;
  readonly secretSources?: readonly SecretRequestSource[] | undefined;
  readonly editingSubscription?: ObservationSubscription | null | undefined;
}): SubscriptionIdentity {
  const posture = sourceFormPosture(input.sourceKind, input.catalog);
  if (posture === "collection-unavailable") {
    return {
      ok: false,
      message: isCalendarOrMailSourceKind(input.sourceKind)
        ? m(
            msg(
              "Calendar and mail collection is not registered, so this subscription cannot be created.",
            ),
          )
        : m(msg("This source is not registered, so collection cannot be started.")),
    };
  }
  if (posture === "legacy") {
    return {
      ok: true,
      precise: false,
      targetKey: input.targetKey.trim(),
      clearSchedule: false,
    };
  }
  if (posture === "mail")
    return buildMailIdentity(
      input.draft,
      input.externalAccounts ?? [],
      input.editingSubscription ?? null,
    );
  if (posture === "workspace-files") {
    const built = buildWorkspaceFileIdentity({
      ownerKind: input.ownerKind,
      subscriptionProjectId: input.subscriptionProjectId,
      draft: input.draft,
    });
    if (!built.ok) return built;
    return { ok: true, precise: true, clearSchedule: true, ...built.identity };
  }
  if (posture === "news") {
    const built = buildNewsIdentity(input.draft);
    if (!built.ok) return built;
    return { ok: true, precise: true, clearSchedule: true, ...built.identity };
  }
  const entry = input.catalog?.find((candidate) => candidate.kind === input.sourceKind);
  if (!entry) {
    return {
      ok: false,
      message: m(msg("This source is not registered, so collection cannot be started.")),
    };
  }
  const editing = input.editingSubscription ?? null;
  const storedCalDav = readStoredCalDav(editing);
  if (storedCalDav !== null || isCalDavDraft(input.sourceKind, input.draft)) {
    return buildCalDavIdentity(input.draft, input.secretSources ?? [], editing, storedCalDav);
  }
  const storedGoogleCalendar =
    input.sourceKind === CALENDAR_SOURCE_KIND ? readStoredGoogleCalendarValues(editing) : null;
  if (storedGoogleCalendar !== null || isGoogleCalendarDraft(input.sourceKind, input.draft)) {
    return buildGoogleCalendarIdentity(
      input.draft,
      input.externalAccounts ?? [],
      entry,
      editing,
      storedGoogleCalendar,
    );
  }
  const fields = readRegistryValues(
    entry.kind === CALENDAR_SOURCE_KIND
      ? directCalendarFields(entry.fields, input.draft.registryValues.access)
      : entry.fields,
    input.draft.registryValues,
  );
  if (!fields.ok) return fields;
  const body = JSON.stringify(fields.record);
  const digest = sha256Hex(body);
  const targetField =
    fields.record.url ??
    fields.record.feedUrl ??
    fields.record.directory ??
    Object.values(fields.record)[0] ??
    body;
  return {
    ok: true,
    precise: true,
    clearSchedule: false,
    targetKey: targetField,
    credentialScopeKey: `registry:${digest}`,
    filterDigest: `registry:v1:${digest}:${body}`,
  };
}

export function draftFromSubscription(
  subscription: ObservationSubscription | null,
): SubscriptionSourceDraft {
  const empty = emptySubscriptionSourceDraft();
  if (!subscription) return empty;
  const googleCalendar = readStoredGoogleCalendarValues(subscription);
  if (googleCalendar) return { ...empty, registryValues: googleCalendar };
  const calDav = readStoredCalDav(subscription);
  if (calDav) {
    return {
      ...empty,
      calDavSavedPosture: calDav.status,
      registryValues:
        calDav.status === "retained"
          ? { access: "caldav", calendarUrl: calDav.target }
          : { access: "caldav" },
    };
  }
  if (subscription.sourceKind === MAIL_SOURCE_KIND) {
    const imap = imapConfigFromRecord(subscription);
    if (imap)
      return {
        ...empty,
        registryValues: { mailProvider: "imap", accountId: imap.accountId, mailbox: imap.mailbox },
      };
    const config = gmailConfigFromRecord(subscription);
    return config
      ? {
          ...empty,
          registryValues: {
            accountId: config.accountId,
            label: config.label ?? "",
            sender: config.sender ?? "",
          },
        }
      : empty;
  }
  if (subscription.sourceKind === WORKSPACE_FILES_SOURCE_KIND) {
    try {
      const parsed = JSON.parse(subscription.targetKey) as {
        projectId?: unknown;
        directory?: unknown;
        includeGlobs?: unknown;
        excludeGlobs?: unknown;
        respectGitignore?: unknown;
      };
      return {
        ...empty,
        watchProjectId: typeof parsed.projectId === "string" ? parsed.projectId : "",
        directory: typeof parsed.directory === "string" ? parsed.directory : "",
        includeGlobs: Array.isArray(parsed.includeGlobs)
          ? parsed.includeGlobs.filter((item) => typeof item === "string").join(", ")
          : "",
        excludeGlobs: Array.isArray(parsed.excludeGlobs)
          ? parsed.excludeGlobs.filter((item) => typeof item === "string").join(", ")
          : "",
        respectGitignore: parsed.respectGitignore !== false,
      };
    } catch {
      return empty;
    }
  }
  if (subscription.sourceKind === NEWS_SOURCE_KIND) {
    const marker = "news:v1:";
    const digest = subscription.filterDigest;
    let keywords = "";
    let titleIncludes = "";
    let pollIntervalSeconds: number = NEWS_DEFAULT_POLL_INTERVAL_SECONDS;
    if (
      digest.startsWith(marker) &&
      digest.length >= marker.length + 65 &&
      digest[marker.length + 64] === ":"
    ) {
      try {
        const body = JSON.parse(digest.slice(marker.length + 65)) as {
          keywords?: unknown;
          titleIncludes?: unknown;
          pollIntervalSeconds?: unknown;
        };
        if (Array.isArray(body.keywords)) {
          keywords = body.keywords.filter((item) => typeof item === "string").join(", ");
        }
        if (typeof body.titleIncludes === "string") titleIncludes = body.titleIncludes;
        if (
          typeof body.pollIntervalSeconds === "number" &&
          NEWS_POLL_INTERVALS.some((interval) => interval === body.pollIntervalSeconds)
        ) {
          pollIntervalSeconds = body.pollIntervalSeconds;
        }
      } catch {
        // The URL still prefills. Saving rebuilds a valid filter.
      }
    }
    return {
      ...empty,
      feedUrl: subscription.targetKey,
      keywords,
      titleIncludes,
      pollIntervalSeconds,
    };
  }
  return empty;
}

export const NEWS_POLL_INTERVAL_OPTIONS = [
  { value: "900", labelKey: "15m" },
  { value: "3600", labelKey: "1h" },
  { value: "21600", labelKey: "6h" },
  { value: "86400", labelKey: "1d" },
] as const;
