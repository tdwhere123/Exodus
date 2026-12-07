import type {
  ExternalAccountPublic,
  ObservationSourceCatalogEntry,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import {
  EntityVersion,
  ObservationSubscriptionId,
  PositiveInt,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import { GOOGLE_CALENDAR_READONLY_SCOPE } from "~/domains/work/automation/sources/externalAccountModel";
import {
  draftFromSubscription,
  emptySubscriptionSourceDraft,
  resolveSubscriptionIdentity,
  sha256Hex,
} from "~/domains/work/automation/sources/subscriptionSourceConfig";

const observedAt = "2026-11-21T00:00:00.000Z" as ObservationSubscription["createdAt"];
const account = {
  accountId: "fixture.calendar",
  connectorKind: "google-calendar",
  scopes: [GOOGLE_CALENDAR_READONLY_SCOPE],
  subject: "Fixture Calendar",
  credentialScopeKey: sha256Hex("external-account\0google-calendar\0fixture.calendar"),
  status: "active",
  createdAt: observedAt,
  updatedAt: observedAt,
  revokedAt: null,
} satisfies ExternalAccountPublic;

const catalog = [
  {
    kind: "external.calendar",
    trustTier: "external_untrusted",
    configVersion: PositiveInt.make(1),
    supportedCoverageModes: ["latest_snapshot"],
    fields: [
      { name: "access", required: true, valueKind: "string" },
      { name: "accountId", required: false, valueKind: "string" },
      { name: "calendarId", required: false, valueKind: "string" },
      { name: "feedUrl", required: false, valueKind: "string" },
      { name: "pastDays", required: false, valueKind: "string" },
    ],
  },
] as const satisfies readonly ObservationSourceCatalogEntry[];

const fixture = {
  sourceKind: "external.calendar",
  catalog,
  targetKey: "",
  draft: {
    ...emptySubscriptionSourceDraft(),
    registryValues: { access: "google", accountId: account.accountId },
  },
  ownerKind: "user_private",
  subscriptionProjectId: null,
  externalAccounts: [account],
} as const;

describe("Google Calendar subscription identity", () => {
  it("uses the connected read-only account scope and clears the generic schedule", () => {
    expect(resolveSubscriptionIdentity(fixture)).toMatchObject({
      ok: true,
      precise: true,
      targetKey: "google:fixture.calendar/primary",
      credentialScopeKey: account.credentialScopeKey,
      clearSchedule: true,
    });
  });
});

function savedGoogleCalendar(
  targetKey: string,
  filterDigest: string,
  credentialScopeKey = account.credentialScopeKey,
): ObservationSubscription {
  return {
    subscriptionId: ObservationSubscriptionId.make("sub.calendar"),
    sourceKind: "external.calendar",
    targetKey,
    filterDigest,
    credentialScopeKey,
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: EntityVersion.make(5),
    createdAt: observedAt,
    updatedAt: observedAt,
  };
}

it("rejects missing, pending, revoked and non-Calendar credentials", () => {
  const cases: readonly (readonly ExternalAccountPublic[])[] = [
    [],
    [{ ...account, status: "pending" }],
    [{ ...account, status: "revoked", revokedAt: observedAt }],
    [{ ...account, scopes: ["https://www.googleapis.com/auth/calendar"] }],
    [{ ...account, connectorKind: "google-profile" }],
    [{ ...account, connectorKind: "google-gmail" }],
    [{ ...account, accountId: "another.calendar" }],
  ];
  for (const externalAccounts of cases) {
    expect(resolveSubscriptionIdentity({ ...fixture, externalAccounts })).toMatchObject({
      ok: false,
      message: "Choose a connected Google Calendar account with read-only access.",
    });
  }
});

it("keeps authorized saved identities and does not convert an old unlinked subscription in place", () => {
  const oldBody = JSON.stringify({
    access: "google",
    accountId: account.accountId,
    calendarId: "shared@example.invalid",
  });
  const oldFilter = `registry:v1:${sha256Hex(oldBody)}:${oldBody}`;
  const legacy = savedGoogleCalendar("google", oldFilter, `registry:${sha256Hex(oldBody)}`);
  expect(draftFromSubscription(legacy).registryValues).toMatchObject({
    access: "google",
    accountId: account.accountId,
    calendarId: "shared@example.invalid",
  });
  expect(
    resolveSubscriptionIdentity({
      ...fixture,
      editingSubscription: legacy,
      draft: draftFromSubscription(legacy),
    }),
  ).toMatchObject({
    ok: false,
    message: expect.stringContaining("Create a new personal subscription"),
  });
  const supportedLegacy = savedGoogleCalendar(account.accountId, oldFilter);
  const canonicalBody = JSON.stringify({
    access: "google",
    futureDays: 14,
    pastDays: 1,
    pollIntervalSeconds: 900,
    reminderLeadMinutes: 30,
  });
  const canonical = savedGoogleCalendar(
    "google:fixture.calendar/shared@example.invalid",
    `calendar:v1:${sha256Hex(canonicalBody)}:${canonicalBody}`,
  );
  for (const editingSubscription of [supportedLegacy, canonical]) {
    const draft = draftFromSubscription(editingSubscription);
    expect(draft.registryValues).toMatchObject({
      access: "google",
      accountId: account.accountId,
      calendarId: "shared@example.invalid",
    });
    expect(resolveSubscriptionIdentity({ ...fixture, draft, editingSubscription })).toMatchObject({
      ok: true,
      precise: true,
      targetKey: editingSubscription.targetKey,
      credentialScopeKey: editingSubscription.credentialScopeKey,
      filterDigest: editingSubscription.filterDigest,
    });
    expect(
      resolveSubscriptionIdentity({
        ...fixture,
        externalAccounts: [{ ...account, status: "revoked", revokedAt: observedAt }],
        draft,
        editingSubscription,
      }),
    ).toMatchObject({ ok: false });
  }
});

it("leaves direct ICS subscriptions on the existing registry path with no OAuth account", () => {
  const feedUrl = "https://calendar.example.invalid/public.ics";
  const body = JSON.stringify({ access: "ics", feedUrl });
  expect(
    resolveSubscriptionIdentity({
      ...fixture,
      draft: { ...emptySubscriptionSourceDraft(), registryValues: { access: "ics", feedUrl } },
      externalAccounts: [],
    }),
  ).toEqual({
    ok: true,
    precise: true,
    clearSchedule: false,
    targetKey: feedUrl,
    credentialScopeKey: `registry:${sha256Hex(body)}`,
    filterDigest: `registry:v1:${sha256Hex(body)}:${body}`,
  });
});
