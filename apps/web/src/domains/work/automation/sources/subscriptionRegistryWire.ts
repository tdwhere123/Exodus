import type { ObservationSourceCatalogEntry } from "@exodus/contracts/observation";
import { sha256Hex } from "@exodus/shared/observation/registryConfig";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

export { sha256Hex };

export function readRegistryValues(
  fields: ObservationSourceCatalogEntry["fields"],
  values: Readonly<Record<string, string>>,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly message: string } {
  const record: Record<string, string> = Object.create(null);
  for (const field of fields) {
    const value = Object.hasOwn(values, field.name) ? values[field.name]!.trim() : "";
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

export type SubscriptionIdentity =
  | {
      readonly ok: true;
      readonly precise: false;
      readonly targetKey: string;
      readonly clearSchedule: false;
    }
  | {
      readonly ok: true;
      readonly precise: true;
      readonly targetKey: string;
      readonly credentialScopeKey: string;
      readonly filterDigest: string;
      readonly clearSchedule: boolean;
    }
  | { readonly ok: false; readonly message: string };

/** Canonical http(s) URL with no userinfo, matching the connector wire target. */
export function canonicalSubscriptionUrl(input: string): string | undefined {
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

export function readStoredCalendarRecord(digest: string) {
  const marker = digest.startsWith("calendar:v1:") ? "calendar:v1:" : "registry:v1:";
  if (!digest.startsWith(marker) || digest[marker.length + 64] !== ":") return null;
  const hash = digest.slice(marker.length, marker.length + 64);
  const body = digest.slice(marker.length + 65);
  if (sha256Hex(body) !== hash) return null;
  try {
    const decoded = JSON.parse(body) as unknown;
    return decoded !== null && typeof decoded === "object" && !Array.isArray(decoded)
      ? { marker, hash, record: decoded as Readonly<Record<string, unknown>> }
      : null;
  } catch {
    return null;
  }
}
