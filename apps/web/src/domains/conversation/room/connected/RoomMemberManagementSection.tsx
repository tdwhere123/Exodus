import { PositiveInt, type BotId } from "@exodus/contracts/protocol/identity";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { Warning } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

import type {
  RoomMemberProjection,
  RoomProjectedState,
  RoomRemoveMemberPlan,
} from "./roomManagementTypes";
import "../room.css";

export interface RoomMemberManagementSectionProps {
  readonly projected: RoomProjectedState;
  readonly selectedAddBotId: string;
  readonly onSelectedAddBotIdChange: (botId: string) => void;
  readonly onAddMember: () => void;
  readonly onSetInvitationGrant: (botId: BotId, allowance: typeof PositiveInt.Type | null) => void;
  readonly onConfigureMember?: (botId: BotId) => void;
  readonly onStartRemoveMember: (botId: BotId) => void;
  readonly pendingRemoveMember: RoomMemberProjection | null;
  readonly removePlan: RoomRemoveMemberPlan | null;
  readonly successorBotId: string;
  readonly onSuccessorBotIdChange: (botId: string) => void;
  readonly onCancelRemoveMember: () => void;
  readonly onConfirmRemoveMember: () => void;
  readonly isBusy: boolean;
}

export function RoomMemberManagementSection({
  projected,
  selectedAddBotId,
  onSelectedAddBotIdChange,
  onAddMember,
  onSetInvitationGrant,
  onConfigureMember,
  onStartRemoveMember,
  pendingRemoveMember,
  removePlan,
  successorBotId,
  onSuccessorBotIdChange,
  onCancelRemoveMember,
  onConfirmRemoveMember,
  isBusy,
}: RoomMemberManagementSectionProps) {
  const gt = useGT();
  const [invitee, setInvitee] = useState<string>("");
  const [limit, setLimit] = useState("");
  const eligible = projected.members.filter(
    (member) =>
      !member.isCoordinator &&
      member.botLifecycle === "active" &&
      (projected.projectId === null || member.hasProjectGrant),
  );
  const selected = eligible.find((member) => member.botId === invitee);
  const units = Number(limit);
  const successorItems = projected.eligibleCoordinatorSuccessors.map((candidate) => ({
    label: candidate.name,
    value: candidate.botId,
  }));
  const addBotItems = projected.availableBots.map((bot) => ({
    label: bot.displayName,
    value: bot.id,
  }));

  return (
    <div data-slot="connected-room-dialog-section">
      {pendingRemoveMember ? (
        <div data-slot="connected-room-callout" data-tone="warning" role="alert">
          <Warning size={16} aria-hidden="true" />
          <div data-slot="connected-room-callout-body">
            <strong>
              <T>
                Confirm removal of <Var>{pendingRemoveMember.name}</Var>
              </T>
            </strong>
            <span>{pendingRemoveMember.interruptWarning.message}</span>
            {pendingRemoveMember.removeRequiresSuccessor ? (
              <div data-slot="connected-room-field">
                <span data-slot="connected-room-field-label">
                  <T>Required successor Coordinator</T>
                </span>
                <Select
                  items={successorItems}
                  value={successorBotId}
                  disabled={isBusy}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      onSuccessorBotIdChange(value);
                    }
                  }}
                >
                  <SelectTrigger aria-label={gt("Successor Coordinator")}>
                    <SelectValue placeholder={gt("Choose replacement Coordinator")} />
                  </SelectTrigger>
                  <SelectPopup>
                    {projected.eligibleCoordinatorSuccessors.map((candidate) => (
                      <SelectItem key={candidate.botId} value={candidate.botId}>
                        {candidate.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
            <div data-slot="connected-room-inline-row">
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={isBusy}
                onClick={onCancelRemoveMember}
              >
                <T>Cancel removal</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                disabled={isBusy || removePlan?.kind !== "ready"}
                onClick={onConfirmRemoveMember}
              >
                <T>Remove and interrupt runs</T>
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <div data-slot="connected-room-field">
        <span data-slot="connected-room-field-label">
          <T>Members</T>
        </span>
        {projected.availableBots.length > 0 ? (
          <>
            <p data-slot="connected-room-field-hint">
              <T>
                New members can read earlier Room messages. Opening attachments requires current
                access.
              </T>
            </p>
            <div data-slot="connected-room-inline-row">
              <Select
                items={addBotItems}
                value={selectedAddBotId || null}
                disabled={isBusy}
                onValueChange={(value) => {
                  if (typeof value === "string") {
                    onSelectedAddBotIdChange(value);
                  }
                }}
              >
                <SelectTrigger aria-label={gt("Add Bot to Room")}>
                  <SelectValue placeholder={gt("Choose active Bot")} />
                </SelectTrigger>
                <SelectPopup>
                  {projected.availableBots.map((bot) => (
                    <SelectItem key={bot.id} value={bot.id}>
                      {bot.displayName}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {selectedAddBotId && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={isBusy}
                  onClick={onAddMember}
                >
                  <T>Add member</T>
                </Button>
              )}
            </div>
          </>
        ) : null}

        <div data-slot="connected-room-member-picker">
          {projected.members.map((member) => (
            <div key={member.botId} data-slot="connected-room-member-row">
              <div data-slot="connected-room-member-identity">
                <NeighborAvatar
                  variant="headshot"
                  size={26}
                  avatar={member.avatar}
                  name={member.name}
                  decorative
                />
                <span data-slot="connected-room-member-name">{member.name}</span>
                {member.isCoordinator ? (
                  <Badge variant="secondary" size="sm">
                    <T>Coordinator</T>
                  </Badge>
                ) : null}
                {member.isRunning ? (
                  <Badge variant="success" size="sm">
                    <T>Running</T>
                  </Badge>
                ) : null}
              </div>
              <div data-slot="connected-room-member-actions">
                {onConfigureMember ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={isBusy}
                    onClick={() => onConfigureMember(member.botId)}
                  >
                    <T>Settings</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={isBusy || !member.canRemove}
                  onClick={() => onStartRemoveMember(member.botId)}
                >
                  <T>Remove</T>
                </Button>
              </div>
            </div>
          ))}
        </div>
        <details>
          <summary>
            <T>Automatic invitations</T>
          </summary>
          <p data-slot="connected-room-field-hint">
            <T>
              By default you decide each invitation. Set a delivery limit for one member in this
              Room. An invitation uses one delivery, or two when a return is allowed. Setting a new
              limit replaces the remaining allowance.
            </T>
          </p>
          {projected.room.invitationGrants?.map(({ botId, remaining }) => (
            <div key={botId} data-slot="connected-room-inline-row">
              <span>
                <T>
                  <Var>
                    {projected.members.find((member) => member.botId === botId)?.name ??
                      gt("Unavailable member")}
                  </Var>{" "}
                  · <Var>{remaining}</Var> deliveries left
                </T>
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={isBusy}
                onClick={() => onSetInvitationGrant(botId, null)}
              >
                <T>Revoke</T>
              </Button>
            </div>
          ))}
          {eligible.length > 0 && (
            <div data-slot="connected-room-inline-row">
              <Select
                items={eligible.map(({ botId, name }) => ({ value: botId, label: name }))}
                value={selected?.botId ?? null}
                disabled={isBusy}
                onValueChange={(value) => {
                  setInvitee(value ?? "");
                  setLimit("");
                }}
              >
                <SelectTrigger aria-label={gt("Member for automatic invitations")}>
                  <SelectValue placeholder={gt("Choose member")} />
                </SelectTrigger>
                <SelectPopup>
                  {eligible.map(({ botId, name }) => (
                    <SelectItem key={botId} value={botId}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Input
                type="number"
                min={1}
                step={1}
                aria-label={gt("Delivery limit")}
                placeholder={gt("Delivery limit")}
                value={limit}
                disabled={isBusy}
                onChange={(event) => setLimit(event.currentTarget.value)}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isBusy || !selected || !Number.isSafeInteger(units) || units < 1}
                onClick={() => {
                  if (selected) onSetInvitationGrant(selected.botId, PositiveInt.make(units));
                  setLimit("");
                }}
              >
                <T>Allow</T>
              </Button>
            </div>
          )}
        </details>
      </div>
    </div>
  );
}
