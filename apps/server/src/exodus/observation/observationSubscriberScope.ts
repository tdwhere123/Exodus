import { PositiveInt } from "@exodus/contracts";
import {
  ObservationEvent,
  ObservationInstant,
  type ObservationProjectionEntity,
  type ObservationProjectionKey,
  type ObservationProjectionSnapshot,
  type ObservationSubscribeRequest,
  ObservationSubscription,
} from "@exodus/contracts/exodus";
import { redactPrivateEvent } from "./observationProjectionRows.ts";

function entityKeyFromEntityOrKey(
  entity: ObservationProjectionEntity | ObservationProjectionKey,
): string {
  switch (entity.entity) {
    case "subscription":
    case "cursor": {
      const value = "value" in entity ? entity.value : entity;
      return `${entity.entity}:${value.subscriptionId}`;
    }
    case "coverage_interval": {
      const value = "value" in entity ? entity.value : entity;
      return `coverage_interval:${value.subscriptionId}:${value.cursorVersion}:${value.intervalOrdinal}`;
    }
    case "event": {
      const value = "value" in entity ? entity.value : entity;
      return `event:${value.eventId}`;
    }
    case "correlation": {
      const value = "value" in entity ? entity.value : entity;
      return `correlation:${value.correlationId}`;
    }
    case "rule": {
      const value = "value" in entity ? entity.value : entity;
      return `rule:${value.ruleId}`;
    }
    case "delivery": {
      const value = "value" in entity ? entity.value : entity;
      return `delivery:${value.deliveryId}`;
    }
    case "automation_grant": {
      const value = "value" in entity ? entity.value : entity;
      return `automation_grant:${value.grantId}`;
    }
    case "disclosure_grant": {
      const value = "value" in entity ? entity.value : entity;
      return `disclosure_grant:${value.disclosureId}`;
    }
  }
}

export function keyForEntity(entity: ObservationProjectionEntity): ObservationProjectionKey {
  switch (entity.entity) {
    case "subscription":
      return { entity: "subscription", subscriptionId: entity.value.subscriptionId };
    case "cursor":
      return { entity: "cursor", subscriptionId: entity.value.subscriptionId };
    case "coverage_interval":
      return {
        entity: "coverage_interval",
        subscriptionId: entity.value.subscriptionId,
        cursorVersion: entity.value.cursorVersion,
        intervalOrdinal: entity.value.intervalOrdinal,
      };
    case "event":
      return { entity: "event", eventId: entity.value.eventId };
    case "correlation":
      return { entity: "correlation", correlationId: entity.value.correlationId };
    case "rule":
      return { entity: "rule", ruleId: entity.value.ruleId };
    case "delivery":
      return { entity: "delivery", deliveryId: entity.value.deliveryId };
    case "automation_grant":
      return { entity: "automation_grant", grantId: entity.value.grantId };
    case "disclosure_grant":
      return { entity: "disclosure_grant", disclosureId: entity.value.disclosureId };
  }
}

export function versionForEntity(entity: ObservationProjectionEntity): typeof PositiveInt.Type {
  switch (entity.entity) {
    case "subscription":
    case "cursor":
    case "rule":
      return PositiveInt.make(entity.value.version);
    case "automation_grant":
    case "disclosure_grant":
      return PositiveInt.make(entity.value.revision);
    default:
      return PositiveInt.make(1);
  }
}

export class ScopedStreamTracker {
  private readonly entities = new Map<
    string,
    {
      readonly key: ObservationProjectionKey;
      readonly version: number;
      readonly subscriptionId?: string;
    }
  >();
  private readonly subOwnerKinds = new Map<string, ObservationSubscription["ownerKind"]>();
  private readonly eventSubIds = new Map<string, string>();
  private readonly activeSubIds = new Set<string>();
  private readonly ruleOwners = new Map<string, string | null>();
  private readonly disclosureTargets = new Map<
    string,
    { readonly botId: string; readonly subId: string | null }
  >();
  private readonly automationGrantBots = new Map<string, string>();

  seedSnapshot(snapshot: ObservationProjectionSnapshot): void {
    this.entities.clear();
    this.subOwnerKinds.clear();
    this.eventSubIds.clear();
    this.activeSubIds.clear();
    this.ruleOwners.clear();
    this.disclosureTargets.clear();
    this.automationGrantBots.clear();

    for (const value of snapshot.subscriptions ?? []) {
      this.record({ entity: "subscription", value });
    }
    for (const value of snapshot.cursors ?? []) this.record({ entity: "cursor", value });
    for (const value of snapshot.coverageIntervals ?? []) {
      this.record({ entity: "coverage_interval", value });
    }
    for (const value of snapshot.events ?? []) this.record({ entity: "event", value });
    for (const value of snapshot.correlations ?? []) this.record({ entity: "correlation", value });
    for (const value of snapshot.rules ?? []) this.record({ entity: "rule", value });
    for (const value of snapshot.deliveries ?? []) this.record({ entity: "delivery", value });
    for (const value of snapshot.automationGrants ?? []) {
      this.record({ entity: "automation_grant", value });
    }
    for (const value of snapshot.disclosureGrants ?? []) {
      this.record({ entity: "disclosure_grant", value });
    }
  }

  has(key: ObservationProjectionKey): boolean {
    return this.entities.has(entityKeyFromEntityOrKey(key));
  }

  ownerKindForEvent(event: ObservationEvent): ObservationSubscription["ownerKind"] | undefined {
    return this.subOwnerKinds.get(event.subscriptionId);
  }

  cacheOwnerKind(subscriptionId: string, ownerKind: ObservationSubscription["ownerKind"]): void {
    this.subOwnerKinds.set(subscriptionId, ownerKind);
  }

  private record(entity: ObservationProjectionEntity): void {
    const k = keyForEntity(entity);
    const mapKey = entityKeyFromEntityOrKey(k);
    const prev = this.entities.get(mapKey);
    const version = Math.max(prev?.version ?? 0, versionForEntity(entity));
    let subscriptionId: string | undefined;
    switch (entity.entity) {
      case "subscription":
        subscriptionId = entity.value.subscriptionId;
        this.activeSubIds.add(entity.value.subscriptionId);
        this.subOwnerKinds.set(entity.value.subscriptionId, entity.value.ownerKind);
        break;
      case "cursor":
      case "coverage_interval":
        subscriptionId = entity.value.subscriptionId;
        break;
      case "event":
        subscriptionId = entity.value.subscriptionId;
        this.eventSubIds.set(entity.value.eventId, entity.value.subscriptionId);
        break;
      case "correlation":
        subscriptionId = this.eventSubIds.get(entity.value.eventId);
        break;
      case "rule":
        subscriptionId = entity.value.subscriptionId;
        this.ruleOwners.set(entity.value.ruleId, entity.value.responsibleBotId);
        break;
      case "delivery":
        subscriptionId = entity.value.subscriptionId;
        break;
      case "automation_grant":
        this.automationGrantBots.set(entity.value.grantId, entity.value.botId);
        break;
      case "disclosure_grant":
        subscriptionId = entity.value.subscriptionId ?? undefined;
        this.disclosureTargets.set(entity.value.disclosureId, {
          botId: entity.value.targetBotId,
          subId: entity.value.subscriptionId,
        });
        break;
    }
    this.entities.set(mapKey, {
      key: k,
      version,
      ...(subscriptionId === undefined ? {} : { subscriptionId }),
    });
  }

  removeKey(
    key: ObservationProjectionKey,
    explicitVersion?: number,
  ): ReadonlyArray<{
    readonly key: ObservationProjectionKey;
    readonly version: typeof PositiveInt.Type;
  }> {
    const mapKey = entityKeyFromEntityOrKey(key);
    const existing = this.entities.get(mapKey);
    if (existing === undefined) return [];
    const removed: Array<{
      readonly key: ObservationProjectionKey;
      readonly version: typeof PositiveInt.Type;
    }> = [
      {
        key,
        version: PositiveInt.make(Math.max(existing.version + 1, explicitVersion ?? 1)),
      },
    ];
    this.entities.delete(mapKey);
    if (key.entity === "subscription") {
      this.activeSubIds.delete(key.subscriptionId);
      for (const [childMapKey, entry] of this.entities.entries()) {
        if (entry.subscriptionId === key.subscriptionId) {
          this.entities.delete(childMapKey);
          removed.push({
            key: entry.key,
            version: PositiveInt.make(Math.max(entry.version + 1, 1)),
          });
        }
      }
    }
    if (key.entity === "rule") this.ruleOwners.delete(key.ruleId);
    if (key.entity === "automation_grant") this.automationGrantBots.delete(key.grantId);
    if (key.entity === "disclosure_grant") this.disclosureTargets.delete(key.disclosureId);
    return removed;
  }

  applyUpsert(
    entity: ObservationProjectionEntity,
    inScope: boolean,
  ):
    | { readonly action: "emit_upsert"; readonly entity: ObservationProjectionEntity }
    | {
        readonly action: "emit_removes";
        readonly removals: ReadonlyArray<{
          readonly key: ObservationProjectionKey;
          readonly version: typeof PositiveInt.Type;
        }>;
      }
    | { readonly action: "skip" } {
    const k = keyForEntity(entity);
    if (inScope) {
      const sanitized: ObservationProjectionEntity =
        entity.entity === "event"
          ? {
              entity: "event",
              value: redactPrivateEvent(
                entity.value,
                this.subOwnerKinds.get(entity.value.subscriptionId),
              ),
            }
          : entity;
      this.record(sanitized);
      return { action: "emit_upsert", entity: sanitized };
    }
    const removals = this.removeKey(k, versionForEntity(entity));
    return removals.length > 0 ? { action: "emit_removes", removals } : { action: "skip" };
  }

  hasSubscription(subscriptionId: string): boolean {
    return this.activeSubIds.has(subscriptionId);
  }
}

export function isEntityInSubscriberScope(
  entity: ObservationProjectionEntity,
  request: ObservationSubscribeRequest,
  tracker: ScopedStreamTracker,
  visibleSubIdsForBot: ReadonlySet<string>,
  nowIso: ObservationInstant,
): boolean {
  const { subscriptionId: filterSubId, botId: filterBotId } = request;
  switch (entity.entity) {
    case "subscription": {
      const sub = entity.value;
      if (sub.status === "deleted" || sub.status === "revoked") return false;
      if (filterSubId !== undefined && sub.subscriptionId !== filterSubId) return false;
      if (filterBotId === undefined) return true;
      return (
        sub.exclusiveBotId === filterBotId ||
        (sub.ownerKind === "bot_private" && sub.ownerId === filterBotId) ||
        visibleSubIdsForBot.has(sub.subscriptionId)
      );
    }
    case "cursor":
    case "coverage_interval":
    case "event": {
      const subId = entity.value.subscriptionId;
      if (filterSubId !== undefined && subId !== filterSubId) return false;
      return filterBotId === undefined
        ? tracker.hasSubscription(subId) || visibleSubIdsForBot.has(subId)
        : visibleSubIdsForBot.has(subId) || tracker.hasSubscription(subId);
    }
    case "correlation": {
      if (filterSubId === undefined && filterBotId === undefined) return true;
      const eventKey: ObservationProjectionKey = { entity: "event", eventId: entity.value.eventId };
      return tracker.has(eventKey);
    }
    case "rule": {
      const rule = entity.value;
      if (rule.status === "revoked") return false;
      if (filterSubId !== undefined && rule.subscriptionId !== filterSubId) return false;
      if (filterBotId !== undefined && rule.responsibleBotId !== filterBotId) return false;
      return true;
    }
    case "delivery": {
      const delivery = entity.value;
      if (filterSubId !== undefined && delivery.subscriptionId !== filterSubId) return false;
      if (filterBotId === undefined) return true;
      if (delivery.ruleId !== null) {
        return tracker.has({ entity: "rule", ruleId: delivery.ruleId });
      }
      return (
        delivery.channel === "notification_view" &&
        (visibleSubIdsForBot.has(delivery.subscriptionId) ||
          tracker.hasSubscription(delivery.subscriptionId))
      );
    }
    case "automation_grant": {
      const grant = entity.value;
      if (grant.revokedAt !== null) return false;
      if (filterBotId !== undefined && grant.botId !== filterBotId) return false;
      return true;
    }
    case "disclosure_grant": {
      const disclosure = entity.value;
      if (disclosure.revokedAt !== null) return false;
      if (disclosure.expiresAt !== null && disclosure.expiresAt <= nowIso) return false;
      if (filterBotId !== undefined && disclosure.targetBotId !== filterBotId) return false;
      if (filterSubId !== undefined && disclosure.subscriptionId !== filterSubId) {
        return false;
      }
      return true;
    }
  }
}

export function isTerminalRemovalInCatchUpScope(
  entity: ObservationProjectionEntity,
  request: ObservationSubscribeRequest,
  nowIso: ObservationInstant,
): boolean {
  const { subscriptionId: filterSubId, botId: filterBotId } = request;
  switch (entity.entity) {
    case "subscription": {
      const sub = entity.value;
      if (sub.status !== "deleted" && sub.status !== "revoked") return false;
      if (filterSubId !== undefined && sub.subscriptionId !== filterSubId) return false;
      if (filterBotId === undefined) return true;
      return (
        sub.exclusiveBotId === null ||
        sub.exclusiveBotId === filterBotId ||
        (sub.ownerKind === "bot_private" && sub.ownerId === filterBotId)
      );
    }
    case "rule": {
      const rule = entity.value;
      if (rule.status !== "revoked") return false;
      if (filterSubId !== undefined && rule.subscriptionId !== filterSubId) return false;
      return filterBotId === undefined || rule.responsibleBotId === filterBotId;
    }
    case "automation_grant": {
      const grant = entity.value;
      if (grant.revokedAt === null) return false;
      return filterBotId === undefined || grant.botId === filterBotId;
    }
    case "disclosure_grant": {
      const disclosure = entity.value;
      const expired = disclosure.expiresAt !== null && disclosure.expiresAt <= nowIso;
      if (disclosure.revokedAt === null && !expired) return false;
      if (filterBotId !== undefined && disclosure.targetBotId !== filterBotId) return false;
      return filterSubId === undefined || disclosure.subscriptionId === filterSubId;
    }
    default:
      return false;
  }
}
