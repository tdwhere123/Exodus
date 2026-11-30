import type { BotId } from "@exodus/contracts/protocol/identity";
import { T, useGT, Var } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { MinusCircle, Plus, Warning } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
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
import "./room-connected.css";

export interface RoomMemberManagementSectionProps {
  readonly projected: RoomProjectedState;
  readonly selectedAddBotId: string;
  readonly onSelectedAddBotIdChange: (botId: string) => void;
  readonly onAddMember: () => void;
  readonly onSetCoordinator: (botId: BotId) => void;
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
  onSetCoordinator,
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
                variant="outline"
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
                <MinusCircle size={12} aria-hidden="true" />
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
          <div data-slot="connected-room-inline-row">
            <Select
              items={addBotItems}
              value={selectedAddBotId}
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
            <Button
              type="button"
              size="sm"
              disabled={isBusy || selectedAddBotId.length === 0}
              onClick={onAddMember}
            >
              <Plus size={14} aria-hidden="true" />
              <T>Add member</T>
            </Button>
          </div>
        ) : null}

        <div data-slot="connected-room-member-picker">
          {projected.members.map((member) => (
            <div key={member.botId} data-slot="connected-room-member-row">
              <div data-slot="connected-room-member-identity">
                <NeighborAvatar
                  variant="headshot"
                  size={20}
                  avatar={member.avatar}
                  name={member.name}
                  decorative
                />
                <span data-slot="connected-room-member-name">{member.name}</span>
                {member.isCoordinator ? (
                  <Badge variant="info" size="sm">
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
                {member.canSetAsCoordinator ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isBusy}
                    onClick={() => onSetCoordinator(member.botId)}
                  >
                    <T>Set Coordinator</T>
                  </Button>
                ) : null}
                {onConfigureMember ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isBusy}
                    onClick={() => onConfigureMember(member.botId)}
                  >
                    <T>Settings</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={isBusy || !member.canRemove}
                  onClick={() => onStartRemoveMember(member.botId)}
                >
                  <T>Remove</T>
                </Button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
