import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { Warning } from "~/ui/icons";
import { Button, type ButtonVariant } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

import type { RoomProjectedState, RoomProjectGrantBlocker } from "./roomManagementTypes";
import "../room.css";

export const ROOM_NO_PROJECT_VALUE = "__no_project__";

export interface RoomProjectSectionProps {
  readonly projected: RoomProjectedState;
  readonly selectedProjectValue: string;
  readonly onSelectedProjectValueChange: (value: string) => void;
  readonly grantBlocker: RoomProjectGrantBlocker | null;
  readonly isBusy: boolean;
  readonly primaryActionVariant?: ButtonVariant;
  readonly onApplyProject: (projectId: ProjectId | null) => void;
  readonly awaitingGrants: boolean;
  readonly onGrantAccess: (blocker: RoomProjectGrantBlocker) => void;
  readonly onConfigureMember?: (botId: BotId) => void;
}

export function RoomProjectSection({
  projected,
  selectedProjectValue,
  onSelectedProjectValueChange,
  grantBlocker,
  isBusy,
  primaryActionVariant = "secondary",
  onApplyProject,
  awaitingGrants,
  onGrantAccess,
  onConfigureMember,
}: RoomProjectSectionProps) {
  const gt = useGT();
  const projectChanged = selectedProjectValue !== (projected.projectId ?? ROOM_NO_PROJECT_VALUE);
  const projectItems = [
    { label: gt("No project mounted"), value: ROOM_NO_PROJECT_VALUE },
    ...projected.projectOptions.map((project) => ({
      label: project.title,
      value: project.id,
    })),
  ];

  return (
    <div data-slot="connected-room-field">
      <span data-slot="connected-room-field-label">
        <T>Discussion project</T>
      </span>
      <div data-slot="connected-room-inline-row">
        <Select
          items={projectItems}
          value={selectedProjectValue}
          disabled={isBusy}
          onValueChange={(value) => {
            if (typeof value === "string") {
              onSelectedProjectValueChange(value);
            }
          }}
        >
          <SelectTrigger aria-label={gt("Room project")}>
            <SelectValue placeholder={gt("No project mounted")} />
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={ROOM_NO_PROJECT_VALUE}>
              <T>No project mounted</T>
            </SelectItem>
            {projected.projectOptions.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {projectChanged && !grantBlocker && (
          <Button
            type="button"
            size="sm"
            variant={primaryActionVariant}
            disabled={isBusy}
            onClick={() =>
              onApplyProject(
                selectedProjectValue === ROOM_NO_PROJECT_VALUE
                  ? null
                  : (selectedProjectValue as ProjectId),
              )
            }
          >
            {selectedProjectValue === ROOM_NO_PROJECT_VALUE ? (
              <T>Unmount project</T>
            ) : (
              <T>Apply project</T>
            )}
          </Button>
        )}
        {!projectChanged && projected.projectId !== null ? (
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            disabled={isBusy}
            onClick={() => onApplyProject(null)}
          >
            <T>Unmount</T>
          </Button>
        ) : null}
      </div>

      {grantBlocker ? (
        <div data-slot="connected-room-callout" data-tone="warning" role="alert">
          <Warning size={16} aria-hidden="true" />
          <div data-slot="connected-room-callout-body">
            <span>
              <T>These members need access to the project.</T>
            </span>
            <div data-slot="connected-room-grant-list">
              {grantBlocker.missingMembers.map((member) => (
                <div key={member.botId} data-slot="connected-room-grant-item">
                  <div data-slot="connected-room-member-identity">
                    <NeighborAvatar
                      variant="headshot"
                      size={18}
                      avatar={member.avatar}
                      name={member.name}
                      decorative
                    />
                    <span>{member.name}</span>
                  </div>
                  {onConfigureMember ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted"
                      disabled={isBusy}
                      onClick={() => onConfigureMember(member.botId)}
                    >
                      <T>Bot settings</T>
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
            <Button
              type="button"
              size="xs"
              disabled={isBusy || awaitingGrants}
              onClick={() => onGrantAccess(grantBlocker)}
            >
              {awaitingGrants ? (
                <T>Waiting for permissions to update…</T>
              ) : (
                <T>Grant read-only access</T>
              )}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
