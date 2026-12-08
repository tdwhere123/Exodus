import type { SecretRequestSource } from "@exodus/client-runtime/access";
import { SecretProviderId } from "@exodus/contracts/access";
import type {
  ObservationSourceCatalogEntry,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import {
  EntityVersion,
  ObservationSubscriptionId,
  PositiveInt,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  draftFromSubscription,
  emptySubscriptionSourceDraft,
  resolveSubscriptionIdentity,
  sha256Hex,
} from "~/domains/work/automation/sources/subscriptionSourceConfig";

const target = "https://calendar.example.invalid/calendars/me?a=1&z=2";
const providerId = SecretProviderId.make("fixture");
const reference = "op://test-vault/test-item/password";
const fixture = {
  sourceKind: "external.calendar",
  targetKey: "",
  ownerKind: "user_private",
  subscriptionProjectId: null,
  secretSources: [
    {
      id: providerId,
      label: "Fixture vault",
      isReference: (value) => value === reference,
      referencePlaceholder: "op://vault/item/field",
      invalidReferenceMessage: "Not a reference.",
    },
  ] satisfies SecretRequestSource[],
  catalog: [
    {
      kind: "external.calendar",
      configVersion: PositiveInt.make(1),
      trustTier: "external_untrusted",
      supportedCoverageModes: ["latest_snapshot"],
      fields: [
        { name: "access", valueKind: "string", required: true },
        { name: "calendarUrl", valueKind: "string", required: false },
        { name: "username", valueKind: "string", required: false },
        { name: "credential", valueKind: "string", required: false },
        { name: "feedUrl", valueKind: "string", required: false },
        { name: "pollIntervalSeconds", valueKind: "number", required: false },
      ],
    },
  ] satisfies ObservationSourceCatalogEntry[],
  draft: {
    ...emptySubscriptionSourceDraft(),
    calDavProviderId: providerId,
    calDavReferenceText: reference,
    registryValues: {
      access: "caldav",
      calendarUrl: "HTTPS://Calendar.Example.Invalid.:443/calendars/me?z=2&a=1#anchor",
      username: "fixture-user",
      pollIntervalSeconds: "300",
    },
  },
} as const;

function savedCalDav({
  targetKey = target,
  credential = JSON.stringify({ provider: providerId, reference }),
  extras = {},
}: {
  readonly targetKey?: string;
  readonly credential?: string;
  readonly extras?: Partial<ObservationSubscription>;
} = {}): ObservationSubscription {
  const body = JSON.stringify({
    access: "caldav",
    calendarUrl: target,
    username: "fixture-user",
    credential,
  });
  const hash = sha256Hex(body);
  const timestamp = "2026-12-07T00:00:00.000Z" as ObservationSubscription["createdAt"];
  return {
    subscriptionId: ObservationSubscriptionId.make("sub.fixture.caldav"),
    sourceKind: "external.calendar",
    targetKey,
    credentialScopeKey: `registry:${hash}`,
    filterDigest: `registry:v1:${hash}:${body}`,
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: EntityVersion.make(1),
    createdAt: timestamp,
    updatedAt: timestamp,
    ...extras,
  };
}

describe("CalDAV subscription identity", () => {
  it("uses the canonical HTTPS collection URL and only its configured reference", () => {
    const result = resolveSubscriptionIdentity(fixture);
    if (!result.ok || !result.precise) throw new Error("missing precise CalDAV identity");
    const body = JSON.stringify({
      access: "caldav",
      calendarUrl: target,
      username: "fixture-user",
      credential: JSON.stringify({ provider: providerId, reference }),
      pollIntervalSeconds: "300",
    });
    const hash = sha256Hex(body);
    expect(result).toEqual({
      ok: true,
      precise: true,
      clearSchedule: true,
      targetKey: target,
      credentialScopeKey: `registry:${hash}`,
      filterDigest: `registry:v1:${hash}:${body}`,
    });
  });

  it("rejects HTTP, embedded userinfo, malformed username and invalid poll interval", () => {
    for (const patch of [
      { calendarUrl: "http://calendar.example.invalid/calendar" },
      { calendarUrl: "https://fixture-user@calendar.example.invalid/calendar" },
      { username: "user:name" },
      { pollIntervalSeconds: "150" },
    ]) {
      expect(
        resolveSubscriptionIdentity({
          ...fixture,
          draft: {
            ...fixture.draft,
            registryValues: { ...fixture.draft.registryValues, ...patch },
          },
        }),
      ).toMatchObject({ ok: false });
    }
  });

  it("rejects literals, unconfigured providers and a raw generic credential field", () => {
    for (const draft of [
      { ...fixture.draft, calDavProviderId: "not-configured" },
      { ...fixture.draft, calDavReferenceText: "not-a-reference" },
      {
        ...fixture.draft,
        calDavReferenceText: "",
        registryValues: { ...fixture.draft.registryValues, credential: "not-a-reference" },
      },
    ]) {
      expect(resolveSubscriptionIdentity({ ...fixture, draft })).toMatchObject({ ok: false });
    }
    expect(resolveSubscriptionIdentity({ ...fixture, secretSources: [] })).toMatchObject({
      ok: false,
    });
  });

  it("never prefills either credential format or migrates old identity or disclosure", () => {
    const saved = savedCalDav();
    const activeDraft = draftFromSubscription(saved);
    expect(activeDraft).toMatchObject({
      calDavReferenceText: "",
      calDavProviderId: "",
      calDavSavedPosture: "retained",
      registryValues: { access: "caldav", calendarUrl: target },
    });
    expect(
      resolveSubscriptionIdentity({ ...fixture, draft: activeDraft, editingSubscription: saved }),
    ).toMatchObject({
      ok: true,
      targetKey: saved.targetKey,
      credentialScopeKey: saved.credentialScopeKey,
      filterDigest: saved.filterDigest,
    });
    expect(
      resolveSubscriptionIdentity({
        ...fixture,
        draft: activeDraft,
        editingSubscription: saved,
        secretSources: [],
      }),
    ).toMatchObject({ ok: false });

    for (const editingSubscription of [
      savedCalDav({ targetKey: "caldav" }),
      savedCalDav({ credential: "NOT_A_REAL_PASSWORD" }),
      savedCalDav({ extras: { credentialScopeKey: "invalid" } }),
      savedCalDav({ extras: { ownerKind: "project" } }),
    ]) {
      expect(draftFromSubscription(editingSubscription)).toMatchObject({
        calDavReferenceText: "",
        calDavProviderId: "",
        calDavSavedPosture: "replace",
        registryValues: { access: "caldav" },
      });
      expect(resolveSubscriptionIdentity({ ...fixture, editingSubscription })).toMatchObject({
        ok: false,
      });
    }
  });

  it("does not carry CalDAV identity fields into an ICS subscription after changing mode", () => {
    const feedUrl = "https://calendar.example.invalid/feed.ics";
    const result = resolveSubscriptionIdentity({
      ...fixture,
      draft: {
        ...fixture.draft,
        registryValues: { ...fixture.draft.registryValues, access: "ics", feedUrl },
      },
    });
    expect(result).toMatchObject({
      ok: true,
      targetKey: feedUrl,
      filterDigest: expect.stringContaining(`"feedUrl":"${feedUrl}"`),
    });
    if (!result.ok || !result.precise) throw new Error("missing ICS identity");
    expect(result.filterDigest).not.toMatch(/calendarUrl|username|credential|fixture-user/);
  });
});
