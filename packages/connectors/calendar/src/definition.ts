// @effect-diagnostics-next-line nodeBuiltinImport:off -- Filter digests hash the canonical subscription config.
import * as NodeCrypto from "node:crypto";

import { SecretReference } from "@exodus/contracts/access";
import {
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import { PositiveInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { defineEnvironmentSource, ObservationSourceKind } from "@exodus/observation-core/source";
import * as Schema from "effect/Schema";

export const CALENDAR_SOURCE_KIND = ObservationSourceKind.make("external.calendar");
export { CALENDAR_GOOGLE_CONNECTOR_KIND, CALENDAR_GOOGLE_READONLY_SCOPE };
export const CALENDAR_GOOGLE_ORIGIN = "https://www.googleapis.com/calendar/v3";
export const CALENDAR_MIN_POLL_INTERVAL_SECONDS = 300;
export const CALENDAR_DEFAULT_POLL_INTERVAL_SECONDS = 900;
export const CALENDAR_MAX_POLL_INTERVAL_SECONDS = 86_400;
export const CALENDAR_DEFAULT_PAST_DAYS = 1;
export const CALENDAR_DEFAULT_FUTURE_DAYS = 14;
export const CALENDAR_DEFAULT_REMINDER_LEAD_MINUTES = 30;
export const CALENDAR_MAX_RESPONSE_BYTES = 1_048_576;
export const CALENDAR_DEFAULT_AUDIENCE = { kind: "user_private" } as const;

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

const described = <S extends Schema.Top>(schema: S, description: string): S =>
  schema.annotate({ description }) as S;

const PollIntervalSeconds = Schema.Int.check(
  Schema.isBetween({
    minimum: CALENDAR_MIN_POLL_INTERVAL_SECONDS,
    maximum: CALENDAR_MAX_POLL_INTERVAL_SECONDS,
  }),
);
const PastDays = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 7 }));
const FutureDays = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 }));
const ReminderLeadMinutes = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_440 }));
const AccountId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
);
const CalendarId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9@._+-]{0,127}$/),
);
const Username = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[^\r\n:]+$/),
);

/** Canonical http(s) URL with no userinfo, or undefined when it cannot be a calendar target. */
export function canonicalCalendarUrl(input: string): string | undefined {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname.length === 0 || hostname.includes("%")) return undefined;
  url.username = "";
  url.password = "";
  url.hostname = hostname;
  url.hash = "";
  if (
    (url.protocol === "http:" && url.port === "80") ||
    (url.protocol === "https:" && url.port === "443")
  ) {
    url.port = "";
  }
  const params = [...url.searchParams.entries()].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  url.search = "";
  for (const [key, value] of params) url.searchParams.append(key, value);
  const canonical = url.toString();
  return canonical.length <= 512 ? canonical : undefined;
}

const CalendarHttpUrl = TrimmedNonEmptyString.check(Schema.isMaxLength(2048)).check(
  Schema.makeFilter((value) => canonicalCalendarUrl(value) !== undefined, {
    expected: "an http(s) calendar URL without credentials",
  }),
);

export function canonicalCalDavUrl(input: string): string | undefined {
  const canonical = canonicalCalendarUrl(input);
  return canonical?.startsWith("https://") ? canonical : undefined;
}

const CalDavHttpsUrl = CalendarHttpUrl.check(
  Schema.makeFilter((value) => canonicalCalDavUrl(value) !== undefined, {
    expected: "an HTTPS CalDAV collection URL without credentials",
  }),
);

export const CalDavCredentialReference = SecretReference.annotate({
  parseOptions: { onExcessProperty: "error" },
});
const decodeCalDavCredentialReference = Schema.decodeUnknownOption(CalDavCredentialReference, {
  onExcessProperty: "error",
});

export const CalendarSubscriptionConfig = strictStruct({
  access: described(
    Schema.Literals(["google", "caldav", "ics"]),
    "google, caldav, or ics. Collection stays read-only.",
  ),
  accountId: Schema.optionalKey(described(AccountId, "Google account id from advanced sign-in.")),
  calendarId: Schema.optionalKey(described(CalendarId, "Google calendar id. Defaults to primary.")),
  calendarUrl: Schema.optionalKey(
    described(CalDavHttpsUrl, "HTTPS CalDAV collection URL without credentials."),
  ),
  feedUrl: Schema.optionalKey(described(CalendarHttpUrl, "Read-only ICS http(s) URL.")),
  username: Schema.optionalKey(described(Username, "CalDAV username.")),
  credential: Schema.optionalKey(
    described(
      CalDavCredentialReference,
      "CalDAV app password reference from a configured secret provider. Do not enter the password.",
    ),
  ),
  pastDays: Schema.optionalKey(described(PastDays, "Days before now included in the window.")),
  futureDays: Schema.optionalKey(described(FutureDays, "Days after now included in the window.")),
  reminderLeadMinutes: Schema.optionalKey(
    described(ReminderLeadMinutes, "Minutes before start for an upcoming reminder. 0 disables it."),
  ),
  pollIntervalSeconds: Schema.optionalKey(
    described(PollIntervalSeconds, "Poll interval in seconds."),
  ),
}).check(
  Schema.makeFilter(
    (config) => {
      if (config.access === "google") {
        return (
          config.accountId !== undefined &&
          config.calendarUrl === undefined &&
          config.feedUrl === undefined &&
          config.username === undefined &&
          config.credential === undefined
        );
      }
      if (config.access === "caldav") {
        return (
          config.calendarUrl !== undefined &&
          config.username !== undefined &&
          config.credential !== undefined &&
          config.accountId === undefined &&
          config.feedUrl === undefined
        );
      }
      return (
        config.feedUrl !== undefined &&
        config.accountId === undefined &&
        config.calendarUrl === undefined &&
        config.username === undefined &&
        config.credential === undefined
      );
    },
    { expected: "the fields for the selected calendar access mode" },
  ),
);
export type CalendarSubscriptionConfig = typeof CalendarSubscriptionConfig.Type;

export function calendarGoogleTarget(accountId: string, calendarId: string | undefined): string {
  return `google:${accountId}/${calendarId ?? "primary"}`;
}

export function normalizeCalendarTarget(config: CalendarSubscriptionConfig): string {
  if (config.access === "google") {
    return calendarGoogleTarget(config.accountId ?? "", config.calendarId);
  }
  const raw = config.access === "caldav" ? config.calendarUrl : config.feedUrl;
  const canonical = config.access === "caldav" ? canonicalCalDavUrl : canonicalCalendarUrl;
  return canonical(raw ?? "") ?? (raw ?? "").trim();
}

function canonicalCalendarFilter(config: CalendarSubscriptionConfig) {
  return {
    access: config.access,
    futureDays: config.futureDays ?? CALENDAR_DEFAULT_FUTURE_DAYS,
    pastDays: config.pastDays ?? CALENDAR_DEFAULT_PAST_DAYS,
    pollIntervalSeconds: config.pollIntervalSeconds ?? CALENDAR_DEFAULT_POLL_INTERVAL_SECONDS,
    reminderLeadMinutes: config.reminderLeadMinutes ?? CALENDAR_DEFAULT_REMINDER_LEAD_MINUTES,
    ...(config.access === "caldav"
      ? {
          credential:
            config.credential === undefined
              ? undefined
              : {
                  provider: config.credential.provider,
                  reference: config.credential.reference,
                },
          username: config.username?.trim() ?? "",
        }
      : {}),
  };
}

export function normalizeCalendarFilterDigest(config: CalendarSubscriptionConfig): string {
  const body = JSON.stringify(canonicalCalendarFilter(config));
  const digest = NodeCrypto.createHash("sha256").update(body, "utf8").digest("hex");
  return `calendar:v1:${digest}:${body}`;
}

export function resolveCalendarPollIntervalMs(config: CalendarSubscriptionConfig): number {
  return (config.pollIntervalSeconds ?? CALENDAR_DEFAULT_POLL_INTERVAL_SECONDS) * 1_000;
}

export function describeCalendarSource(config: CalendarSubscriptionConfig): string {
  return normalizeCalendarTarget(config);
}

export const calendarSourceDefinition = defineEnvironmentSource<CalendarSubscriptionConfig>({
  kind: CALENDAR_SOURCE_KIND,
  entityOrder: "cursor",
  trustTier: "external_untrusted",
  configVersion: PositiveInt.make(1),
  configSchema: CalendarSubscriptionConfig,
  supportedCoverageModes: ["full_catchup", "latest_snapshot"],
  normalizeTarget: normalizeCalendarTarget,
  normalizeFilter: normalizeCalendarFilterDigest,
  describeSource: describeCalendarSource,
  admitSubscription: calendarSubscriptionAdmitted,
  privateExternalAccount: (record) => {
    const config = calendarConfigFromRecord(record);
    if (config === undefined) return undefined;
    if (config.access !== "google") return null;
    if (config.accountId === undefined) return undefined;
    return {
      connectorKind: CALENDAR_GOOGLE_CONNECTOR_KIND,
      accountId: config.accountId,
      requiredScope: CALENDAR_GOOGLE_READONLY_SCOPE,
    };
  },
});

const decodeConfig = Schema.decodeUnknownOption(CalendarSubscriptionConfig);

function sha256(value: string): string {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function splitSignedDigest(
  digest: string,
  marker: string,
): { readonly hash: string; readonly body: string } | undefined {
  if (!digest.startsWith(marker) || digest.length > 1024) return undefined;
  const rest = digest.slice(marker.length);
  const hash = rest.slice(0, 64);
  if (!/^[0-9a-f]{64}$/.test(hash) || rest[64] !== ":") return undefined;
  const body = rest.slice(65);
  return sha256(body) === hash ? { hash, body } : undefined;
}

function parseGoogleTarget(
  target: string,
): { readonly accountId: string; readonly calendarId: string } | undefined {
  if (!target.startsWith("google:")) return undefined;
  const rest = target.slice("google:".length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash === rest.length - 1) return undefined;
  return { accountId: rest.slice(0, slash), calendarId: rest.slice(slash + 1) };
}

const FilterBody = strictStruct({
  access: Schema.Literals(["google", "caldav", "ics"]),
  futureDays: FutureDays,
  pastDays: PastDays,
  pollIntervalSeconds: PollIntervalSeconds,
  reminderLeadMinutes: ReminderLeadMinutes,
  credential: Schema.optionalKey(CalDavCredentialReference),
  username: Schema.optionalKey(Schema.String),
});
const decodeFilterBody = Schema.decodeUnknownOption(FilterBody);

function configFromSignedFilter(
  targetKey: string,
  filterDigest: string,
  body: unknown,
): CalendarSubscriptionConfig | undefined {
  const parsed = decodeFilterBody(body);
  if (parsed._tag === "None") return undefined;
  const filter = parsed.value;
  const google = filter.access === "google" ? parseGoogleTarget(targetKey) : undefined;
  const url = filter.access === "google" ? undefined : canonicalCalendarUrl(targetKey);
  if (filter.access === "google" && google === undefined) return undefined;
  if (filter.access !== "google" && url === undefined) return undefined;
  const config = {
    access: filter.access,
    pastDays: filter.pastDays,
    futureDays: filter.futureDays,
    reminderLeadMinutes: filter.reminderLeadMinutes,
    pollIntervalSeconds: filter.pollIntervalSeconds,
    ...(google === undefined
      ? {}
      : {
          accountId: google.accountId,
          ...(google.calendarId === "primary" ? {} : { calendarId: google.calendarId }),
        }),
    ...(filter.access === "caldav" && url !== undefined ? { calendarUrl: url } : {}),
    ...(filter.access === "ics" && url !== undefined ? { feedUrl: url } : {}),
    ...(filter.username === undefined ? {} : { username: filter.username }),
    ...(filter.credential === undefined ? {} : { credential: filter.credential }),
  };
  const decoded = decodeConfig(config);
  if (decoded._tag === "None") return undefined;
  if (normalizeCalendarTarget(decoded.value) !== targetKey) return undefined;
  if (normalizeCalendarFilterDigest(decoded.value) !== filterDigest) return undefined;
  return decoded.value;
}

function numberField(record: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = record[key];
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return undefined;
  return Number(value.trim());
}

function stringField(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

const calDavRegistryKeys = new Set([
  "access",
  "calendarUrl",
  "credential",
  "username",
  "pastDays",
  "futureDays",
  "reminderLeadMinutes",
  "pollIntervalSeconds",
]);

function configFromRegistry(
  targetKey: string,
  body: unknown,
): CalendarSubscriptionConfig | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
  const record = body as Readonly<Record<string, unknown>>;
  const access = record.access;
  if (access !== "google" && access !== "caldav" && access !== "ics") return undefined;
  const credentialText = stringField(record, "credential");
  let credential: typeof CalDavCredentialReference.Type | undefined;
  if (access === "caldav") {
    if (
      credentialText === undefined ||
      Object.keys(record).some((key) => !calDavRegistryKeys.has(key))
    ) {
      return undefined;
    }
    try {
      const decoded = decodeCalDavCredentialReference(JSON.parse(credentialText) as unknown);
      if (decoded._tag === "None") return undefined;
      credential = decoded.value;
    } catch {
      return undefined;
    }
  } else if (credentialText !== undefined) return undefined;
  const config = {
    access,
    ...(stringField(record, "accountId") === undefined
      ? {}
      : { accountId: stringField(record, "accountId") }),
    ...(stringField(record, "calendarId") === undefined
      ? {}
      : { calendarId: stringField(record, "calendarId") }),
    ...(stringField(record, "calendarUrl") === undefined
      ? {}
      : { calendarUrl: stringField(record, "calendarUrl") }),
    ...(stringField(record, "feedUrl") === undefined
      ? {}
      : { feedUrl: stringField(record, "feedUrl") }),
    ...(stringField(record, "username") === undefined
      ? {}
      : { username: stringField(record, "username") }),
    ...(credential === undefined ? {} : { credential }),
    ...(numberField(record, "pastDays") === undefined
      ? {}
      : { pastDays: numberField(record, "pastDays") }),
    ...(numberField(record, "futureDays") === undefined
      ? {}
      : { futureDays: numberField(record, "futureDays") }),
    ...(numberField(record, "reminderLeadMinutes") === undefined
      ? {}
      : { reminderLeadMinutes: numberField(record, "reminderLeadMinutes") }),
    ...(numberField(record, "pollIntervalSeconds") === undefined
      ? {}
      : { pollIntervalSeconds: numberField(record, "pollIntervalSeconds") }),
  };
  const decoded = decodeConfig(config);
  if (decoded._tag === "None") return undefined;
  const target = normalizeCalendarTarget(decoded.value);
  const formTarget =
    decoded.value.access === "ics"
      ? decoded.value.feedUrl
      : decoded.value.access === "caldav"
        ? decoded.value.calendarUrl
        : decoded.value.accountId;
  if (decoded.value.access === "caldav" && (target !== targetKey || record.calendarUrl !== target))
    return undefined;
  if (targetKey !== target && targetKey !== formTarget) return undefined;
  return decoded.value;
}

/** Rebuilds a subscription config from its stored target and signed filter. */
export function calendarConfigFromRecord(input: {
  readonly targetKey: string;
  readonly filterDigest: string;
}): CalendarSubscriptionConfig | undefined {
  const precise = splitSignedDigest(input.filterDigest, "calendar:v1:");
  if (precise !== undefined) {
    try {
      return configFromSignedFilter(
        input.targetKey,
        input.filterDigest,
        JSON.parse(precise.body) as unknown,
      );
    } catch {
      return undefined;
    }
  }
  const registry = splitSignedDigest(input.filterDigest, "registry:v1:");
  if (registry === undefined) return undefined;
  try {
    return configFromRegistry(input.targetKey, JSON.parse(registry.body) as unknown);
  } catch {
    return undefined;
  }
}

// CalDAV can use a configured provider reference only in the Desktop owner's
// personal, connector-polled subscription. Old incompatible records can be
// paused or deleted; they never fall back to a literal or a different scope.
export function calendarSubscriptionAdmitted(
  input: ObservationSubscription,
  previous?: ObservationSubscription,
): boolean {
  const config = calendarConfigFromRecord(input);
  if (config === undefined) return false;
  if (
    previous !== undefined &&
    (input.targetKey !== previous.targetKey ||
      input.filterDigest !== previous.filterDigest ||
      input.credentialScopeKey !== previous.credentialScopeKey) &&
    (config.access === "caldav" || calendarConfigFromRecord(previous)?.access === "caldav")
  ) {
    return false;
  }
  if (config.access !== "caldav") return true;
  const filter = splitSignedDigest(input.filterDigest, "registry:v1:");
  return (
    filter !== undefined &&
    input.credentialScopeKey === "registry:" + filter.hash &&
    input.ownerKind === "user_private" &&
    input.ownerId === "user" &&
    input.projectId === null &&
    input.exclusiveBotId === null &&
    input.schedule === null &&
    input.nextDueAt === null
  );
}
