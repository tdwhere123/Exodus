import type { SecretRequestSource } from "@exodus/client-runtime/access";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  ExternalAccountPublic,
  ObservationSourceCatalogEntry,
  ObservationSourceKind,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import { T, msg, useMessages } from "gt-react";

import { FormRow } from "~/ui/form/FormRow";
import { Input } from "~/ui/primitives/input";
import { EditorSelectRow } from "../sources/automationEditorControls";
import { SENTINEL_NONE, type SchedulePreset } from "./automationEditorSubmit";
import { formatSourceKindLabel, type AutomationProjectOption } from "./automationProjection";
import { SubscriptionSourceFields } from "../sources/SubscriptionSourceFields";
import {
  isCalDavDraft,
  isGoogleCalendarDraft,
  listEditorSourceKinds,
  sourceFormPosture,
  type SubscriptionSourceDraft,
} from "../sources/subscriptionSourceConfig";

export { EditorSelectRow, type EditorSelectOption } from "../sources/automationEditorControls";

export function AutomationEditorTriggerFields({
  editingSubscription,
  sourceKind,
  onSourceKindChange,
  sourceCatalog,
  catalogStatus,
  accountStatus,
  externalAccounts,
  secretSources,
  draft,
  onDraftChange,
  targetKey,
  onTargetKeyChange,
  schedulePreset,
  onSchedulePresetChange,
  ownerKind,
  onOwnerKindChange,
  projectId,
  onProjectIdChange,
  roomId,
  onRoomIdChange,
  projects,
  domainState,
  disabled,
}: {
  readonly editingSubscription: ObservationSubscription | null;
  readonly sourceKind: ObservationSourceKind;
  readonly onSourceKindChange: (next: ObservationSourceKind) => void;
  readonly sourceCatalog: readonly ObservationSourceCatalogEntry[] | null;
  readonly catalogStatus: "idle" | "loading" | "ready" | "error" | "unavailable";
  readonly externalAccounts: readonly ExternalAccountPublic[];
  readonly secretSources: readonly SecretRequestSource[];
  readonly accountStatus: "idle" | "loading" | "ready" | "error" | "unavailable";
  readonly draft: SubscriptionSourceDraft;
  readonly onDraftChange: (patch: Partial<SubscriptionSourceDraft>) => void;
  readonly targetKey: string;
  readonly onTargetKeyChange: (next: string) => void;
  readonly schedulePreset: SchedulePreset;
  readonly onSchedulePresetChange: (next: SchedulePreset) => void;
  readonly ownerKind: ObservationSubscription["ownerKind"];
  readonly onOwnerKindChange: (next: ObservationSubscription["ownerKind"]) => void;
  readonly projectId: string;
  readonly onProjectIdChange: (next: string) => void;
  readonly roomId: string;
  readonly onRoomIdChange: (next: string) => void;
  readonly projects: ReadonlyArray<AutomationProjectOption>;
  readonly domainState: DomainProjectionState;
  readonly disabled: boolean;
}) {
  const t = useMessages();
  const rooms = Object.values(domainState.rooms);
  const sourceKinds = editingSubscription
    ? [editingSubscription.sourceKind]
    : listEditorSourceKinds(sourceCatalog);
  const posture = sourceFormPosture(sourceKind, sourceCatalog);
  const catalogEntry = sourceCatalog?.find((entry) => entry.kind === sourceKind) ?? null;
  const legacyTarget = posture === "legacy";
  const privateSource =
    posture === "mail" ||
    (posture === "registry" &&
      (isGoogleCalendarDraft(sourceKind, draft) || isCalDavDraft(sourceKind, draft)));

  return (
    <>
      {catalogStatus === "loading" ? (
        <p role="status">
          <T>Loading the source catalog.</T>
        </p>
      ) : null}
      {catalogStatus === "error" ? (
        <p role="status">
          <T>The source catalog did not load. File and news subscriptions stay hidden.</T>
        </p>
      ) : null}
      {!editingSubscription ? (
        <EditorSelectRow
          label={<T>Source kind</T>}
          ariaLabel={t(msg("Source kind"))}
          value={sourceKind}
          onValueChange={(next) => onSourceKindChange(next as ObservationSourceKind)}
          items={sourceKinds.map((kind) => ({
            value: kind,
            label: formatSourceKindLabel(kind, t),
          }))}
          disabled={disabled}
        />
      ) : null}

      <SubscriptionSourceFields
        posture={posture}
        draft={draft}
        onDraftChange={onDraftChange}
        projects={projects}
        showWatchProject={ownerKind !== "project"}
        catalogEntry={catalogEntry}
        accountStatus={accountStatus}
        externalAccounts={externalAccounts}
        secretSources={secretSources}
        readOnlyIdentity={editingSubscription !== null}
        disabled={disabled}
      />

      {legacyTarget ? (
        <FormRow
          label={<T>Target key</T>}
          htmlFor="connected-subscription-target"
          control={
            <Input
              id="connected-subscription-target"
              size="sm"
              value={targetKey}
              onValueChange={onTargetKeyChange}
              placeholder={t(msg("repo:org/app or schedule label"))}
              disabled={disabled}
            />
          }
        />
      ) : null}

      {legacyTarget || (posture === "registry" && !privateSource) ? (
        <EditorSelectRow
          label={<T>Schedule</T>}
          ariaLabel={t(msg("Subscription schedule"))}
          value={schedulePreset}
          onValueChange={(next) => onSchedulePresetChange(next as SchedulePreset)}
          items={[
            { value: "weekdays_0900", label: t(msg("Weekdays 09:00")) },
            { value: "daily_0900", label: t(msg("Daily 09:00")) },
            { value: "interval_15m", label: t(msg("Every 15 minutes")) },
            { value: "interval_1h", label: t(msg("Every hour")) },
            { value: "webhook", label: t(msg("Webhook push")) },
            { value: "none", label: t(msg("Event stream only")) },
          ]}
          disabled={disabled}
        />
      ) : null}

      {!editingSubscription && !privateSource ? (
        <EditorSelectRow
          label={<T>Visibility</T>}
          description={
            ownerKind === "user_private" ? (
              <T>Personal sources stay private until you grant disclosure to a Bot.</T>
            ) : undefined
          }
          ariaLabel={t(msg("Subscription scope"))}
          value={ownerKind}
          onValueChange={(next) => onOwnerKindChange(next as ObservationSubscription["ownerKind"])}
          items={[
            { value: "user_private", label: t(msg("Personal (disclosure gated)")) },
            { value: "project", label: t(msg("Project workspace")) },
            { value: "bot_private", label: t(msg("Bot private")) },
            { value: "room", label: t(msg("Shared room")) },
          ]}
          disabled={disabled}
        />
      ) : null}

      {!editingSubscription && !privateSource && ownerKind === "project" ? (
        <EditorSelectRow
          label={<T>Project</T>}
          ariaLabel={t(msg("Project scope"))}
          value={projectId}
          onValueChange={onProjectIdChange}
          items={[
            { value: SENTINEL_NONE, label: t(msg("Select project")) },
            ...projects.map((p) => ({ value: p.id, label: p.title })),
          ]}
          disabled={disabled}
        />
      ) : null}

      {!editingSubscription && !privateSource && ownerKind === "room" ? (
        <EditorSelectRow
          label={<T>Room</T>}
          ariaLabel={t(msg("Room scope"))}
          value={roomId}
          onValueChange={onRoomIdChange}
          items={[
            { value: SENTINEL_NONE, label: t(msg("Select room")) },
            ...rooms.map((r) => ({ value: r.roomId, label: r.name })),
          ]}
          disabled={disabled}
        />
      ) : null}
    </>
  );
}
