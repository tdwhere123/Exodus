import { MAX_WEBHOOK_FILTERS } from "@exodus/contracts/observation";

import type { WebhookFilterRule } from "./definition.ts";
import { createWebhookExpressionResolver, type WebhookDeliveryRequest } from "./redaction.ts";

export interface FailedWebhookFilter {
  readonly index: number;
  readonly path: string;
}

const WILDCARD_PATH_PATTERN = /\[\]/;

function extractScalarText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function matchesScalarValue(filter: WebhookFilterRule, text: string): boolean {
  switch (filter.op) {
    case "equals":
      return text === filter.value;
    case "notEquals":
      return text !== filter.value;
    case "in":
      return filter.value.includes(text);
    case "startsWith":
      return text.startsWith(filter.value);
    case "exists":
      return true;
  }
}

function matchesResolvedFilter(filter: WebhookFilterRule, value: unknown): boolean {
  if (Array.isArray(value) && WILDCARD_PATH_PATTERN.test(filter.path)) {
    if (filter.op === "exists") {
      return value.some((element) => element !== null && element !== undefined);
    }
    const texts = value.map(extractScalarText).filter((text): text is string => text !== undefined);
    if (filter.op === "notEquals") return texts.every((text) => text !== filter.value);
    return texts.some((text) => matchesScalarValue(filter, text));
  }
  if (filter.op === "exists") return value !== undefined && value !== null;
  const text = extractScalarText(value);
  if (text === undefined) return false;
  return matchesScalarValue(filter, text);
}

export function findFailedWebhookFilter(
  filters: ReadonlyArray<WebhookFilterRule>,
  request: WebhookDeliveryRequest,
): FailedWebhookFilter | null {
  if (filters.length === 0) return null;
  if (filters.length > MAX_WEBHOOK_FILTERS) {
    const excess = filters[MAX_WEBHOOK_FILTERS]!;
    return { index: MAX_WEBHOOK_FILTERS, path: excess.path };
  }
  const resolve = createWebhookExpressionResolver(request);
  for (const [index, filter] of filters.entries()) {
    if (!matchesResolvedFilter(filter, resolve(filter.path))) {
      return { index, path: filter.path };
    }
  }
  return null;
}

export function matchesWebhookFilters(
  filters: ReadonlyArray<WebhookFilterRule>,
  request: WebhookDeliveryRequest,
): boolean {
  return findFailedWebhookFilter(filters, request) === null;
}

export function describeFailedWebhookFilter(failed: FailedWebhookFilter): string {
  return `Filter ${failed.index + 1} (${failed.path}) did not match.`;
}
