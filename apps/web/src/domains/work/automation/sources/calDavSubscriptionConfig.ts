import { secretRequestReference, type SecretRequestSource } from "@exodus/client-runtime/access";
import { SecretReference } from "@exodus/contracts/access";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import {
  canonicalSubscriptionUrl,
  readStoredCalendarRecord,
  sha256Hex,
  type SubscriptionIdentity,
} from "./subscriptionRegistryWire";

export interface CalDavDraftFields {
  readonly registryValues: Readonly<Record<string, string>>;
  readonly calDavProviderId: string;
  readonly calDavReferenceText: string;
}

const calDavWindowBounds = {
  pastDays: [0, 7],
  futureDays: [1, 60],
  reminderLeadMinutes: [0, 1440],
  pollIntervalSeconds: [300, 86400],
} as const;

export function isCalDavWindowField(name: string) {
  return Object.hasOwn(calDavWindowBounds, name);
}

function canonicalCalDavUrl(value: string) {
  const target = canonicalSubscriptionUrl(value);
  return target?.startsWith("https://") ? target : undefined;
}

function validCalDavUsername(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 128 && !/[\r\n:]/.test(value)
  );
}

function calDavWindowFields(values: Readonly<Record<string, unknown>>) {
  const result: Record<string, string> = {};
  for (const [key, [minimum, maximum]] of Object.entries(calDavWindowBounds)) {
    const entry = values[key];
    if (entry === undefined) continue;
    const text = typeof entry === "string" || typeof entry === "number" ? String(entry).trim() : "";
    if (!text && typeof entry === "string") continue;
    const number = Number(text);
    if (
      !/^\d+$/.test(text) ||
      !Number.isSafeInteger(number) ||
      number < minimum ||
      number > maximum
    ) {
      return undefined;
    }
    result[key] = String(number);
  }
  return result;
}

const isSecretReference = Schema.is(SecretReference);

function storedCalDavReference(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("{")) return undefined;
  let reference: unknown;
  try {
    reference = JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
  return isSecretReference(reference) && Object.keys(reference).length === 2
    ? reference
    : undefined;
}

export function readStoredCalDavIdentity(subscription: ObservationSubscription) {
  const stored = readStoredCalendarRecord(subscription.filterDigest);
  if (stored?.record.access !== "caldav") {
    return subscription.targetKey === "caldav" ? { status: "replace" as const } : null;
  }
  const target = canonicalCalDavUrl(subscription.targetKey);
  const reference = storedCalDavReference(stored.record.credential);
  if (
    stored.marker !== "registry:v1:" ||
    target === undefined ||
    target !== subscription.targetKey ||
    target !== stored.record.calendarUrl ||
    !validCalDavUsername(stored.record.username) ||
    calDavWindowFields(stored.record) === undefined ||
    reference === undefined ||
    subscription.credentialScopeKey !== `registry:${stored.hash}` ||
    subscription.ownerKind !== "user_private" ||
    subscription.ownerId !== "user" ||
    subscription.projectId !== null ||
    subscription.exclusiveBotId !== null ||
    subscription.schedule !== null ||
    subscription.nextDueAt !== null
  ) {
    return { status: "replace" as const };
  }
  return { status: "retained" as const, target, reference };
}

export function buildCalDavIdentity(
  draft: CalDavDraftFields,
  sources: readonly SecretRequestSource[],
  editing: ObservationSubscription | null,
  stored: ReturnType<typeof readStoredCalDavIdentity>,
): SubscriptionIdentity {
  if (editing) {
    const provider =
      stored?.status === "retained"
        ? sources.find((source) => source.id === stored.reference.provider)
        : undefined;
    if (
      stored?.status !== "retained" ||
      !provider ||
      !secretRequestReference(provider, stored.reference.reference)
    ) {
      return {
        ok: false,
        message: m(
          msg(
            "This CalDAV subscription cannot be saved here. Create a new personal subscription with a supported secret reference.",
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
  const calendarUrl = canonicalCalDavUrl(draft.registryValues.calendarUrl ?? "");
  const username = (draft.registryValues.username ?? "").trim();
  const provider = sources.find((source) => source.id === draft.calDavProviderId);
  const reference = provider
    ? secretRequestReference(provider, draft.calDavReferenceText)
    : undefined;
  const windowFields = calDavWindowFields(draft.registryValues);
  if (calendarUrl === undefined || !validCalDavUsername(username)) {
    return {
      ok: false,
      message: m(
        msg(
          "Enter an HTTPS CalDAV calendar URL without embedded credentials and a valid username.",
        ),
      ),
    };
  }
  if (!reference) {
    return {
      ok: false,
      message: m(msg("Choose a configured secret provider and enter its app password reference.")),
    };
  }
  if (!windowFields) {
    return {
      ok: false,
      message: m(msg("Check the calendar window, reminder lead time, and poll interval.")),
    };
  }
  const body = JSON.stringify({
    access: "caldav",
    calendarUrl,
    username,
    credential: JSON.stringify(reference),
    ...windowFields,
  });
  const digest = sha256Hex(body);
  return {
    ok: true,
    precise: true,
    clearSchedule: true,
    targetKey: calendarUrl,
    credentialScopeKey: `registry:${digest}`,
    filterDigest: `registry:v1:${digest}:${body}`,
  };
}
