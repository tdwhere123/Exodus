import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ObservationSourceKind, ObservationSubscription } from "@exodus/contracts/observation";
import { T, msg, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { SENTINEL_NONE, type SchedulePreset } from "./automationEditorSubmit";
import {
  CANONICAL_OBSERVATION_SOURCE_KINDS,
  formatSourceKindLabel,
  type AutomationProjectOption,
} from "./automationProjection";

export interface EditorSelectOption {
  readonly value: string;
  readonly label: string;
}

export function EditorSelectRow({
  label,
  description,
  ariaLabel,
  value,
  onValueChange,
  items,
  disabled,
}: {
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly ariaLabel: string;
  readonly value: string;
  readonly onValueChange: (next: string) => void;
  readonly items: ReadonlyArray<EditorSelectOption>;
  readonly disabled: boolean;
}) {
  return (
    <FormRow
      label={label}
      description={description}
      control={
        <Select<string>
          value={value}
          onValueChange={(next) => {
            if (next !== null) onValueChange(next);
          }}
          items={items}
          disabled={disabled}
        >
          <SelectTrigger size="sm" aria-label={ariaLabel}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function AutomationEditorTriggerFields({
  editingSubscription,
  sourceKind,
  onSourceKindChange,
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

  return (
    <>
      {!editingSubscription ? (
        <EditorSelectRow
          label={<T>Source kind</T>}
          ariaLabel={t(msg("Source kind"))}
          value={sourceKind}
          onValueChange={(next) => onSourceKindChange(next as ObservationSourceKind)}
          items={CANONICAL_OBSERVATION_SOURCE_KINDS.map((kind) => ({
            value: kind,
            label: formatSourceKindLabel(kind, t),
          }))}
          disabled={disabled}
        />
      ) : null}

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

      {!editingSubscription ? (
        <EditorSelectRow
          label={<T>Visibility</T>}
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

      {!editingSubscription && ownerKind === "project" ? (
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

      {!editingSubscription && ownerKind === "room" ? (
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
