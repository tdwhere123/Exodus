import { useState } from "react";
import { RoomManageDialog } from "../connected/RoomManageDialog";
import type { BotId, EnvironmentId, RoomId, ProjectId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useLocale } from "gt-react";

import { Warning } from "~/ui/icons";
import { Button, InlineButton } from "~/ui/primitives/button";

import { RoomRecipientBar } from "../RoomRecipientBar";
import type { RoomMember } from "../roomTypes";
import "./roomDelivery.css";

interface ConnectedRoomRecipientBarProps {
  readonly composing?: boolean;
  readonly members: readonly RoomMember[];
  readonly coordinator: RoomMember | null;
  readonly inlineMentionBotIds?: readonly BotId[];
  readonly selectedBotIds: readonly BotId[];
  readonly unavailableRecipientLabels: readonly string[];
  readonly onRemoveInvalidRecipients?: () => void;
  readonly onToggleMember: (botId: string) => void;
}

export function ConnectedRoomRecipientBar({
  composing,
  members,
  coordinator,
  selectedBotIds,
  inlineMentionBotIds = [],
  unavailableRecipientLabels,
  onRemoveInvalidRecipients,
  onToggleMember,
}: ConnectedRoomRecipientBarProps) {
  const gt = useGT();
  const inline = new Set(inlineMentionBotIds);
  const named = selectedBotIds.flatMap((id) => {
    const member = members.find((m) => m.botId === id);
    return member && inline.has(id) ? [member.name] : [];
  });
  const savedRecipients = selectedBotIds.filter(
    (id) => !inline.has(id) || !members.some((member) => member.botId === id),
  );
  const savedControls =
    savedRecipients.length > 0 || (!coordinator && selectedBotIds.length === 0) ? (
      <RoomRecipientBar
        members={members}
        {...(coordinator === null ? {} : { coordinator })}
        selectedBotIds={savedRecipients}
        onToggleMember={onToggleMember}
        hideMemberOptions
      />
    ) : null;
  const blocked = !!onRemoveInvalidRecipients || unavailableRecipientLabels.length > 0;
  if (!composing && !blocked && selectedBotIds.length === 0 && coordinator) return null;
  const summarize =
    !blocked && named.length > 0 && (savedRecipients.length > 0 || named.length > 3);
  return (
    <div data-slot="connected-room-recipient-bar">
      {!blocked &&
        (selectedBotIds.length === 0 && coordinator ? (
          <span>{gt("{name} replies by default", { name: coordinator.name })}</span>
        ) : summarize ? (
          <details>
            <summary>{gt("To {count} members", { count: selectedBotIds.length })}</summary>
            {named.join(" · ")}
            {savedControls}
          </details>
        ) : named.length > 0 ? (
          <span>{gt("To {name}", { name: named.join(" · ") })}</span>
        ) : null)}
      {!summarize && savedControls}
      {onRemoveInvalidRecipients !== undefined && (
        <div className="flex flex-wrap items-center gap-2">
          <span data-slot="room-recipient-warning" role="status">
            <Warning size={13} aria-hidden="true" />
            <T>Remove invalid saved recipients before sending.</T>
          </span>
          <Button size="xs" variant="ghost-muted" onClick={onRemoveInvalidRecipients}>
            <T>Remove invalid recipients</T>
          </Button>
        </div>
      )}
      {unavailableRecipientLabels.length > 0 && (
        <span data-slot="room-recipient-warning" role="status">
          <Warning size={13} aria-hidden="true" />
          <T>Remove unavailable recipients before sending.</T>{" "}
          {unavailableRecipientLabels.join(", ")}
        </span>
      )}
    </div>
  );
}

export function RoomRoutePreview({
  environmentId,
  target,
  recipients,
  names,
}: {
  environmentId: EnvironmentId | null | undefined;
  target: {
    roomId: RoomId;
    projectId: ProjectId | null;
    projectName: string | null;
    projectMemberBotIds?: ReadonlySet<BotId>;
  };
  recipients: readonly BotId[];
  names: ReadonlyMap<BotId, string>;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const [manage, setManage] = useState(false);
  if (!target.projectId || !recipients.length) return null;
  const project = target.projectName ?? target.projectId;
  const noProject = zh ? gt("无项目") : gt("No project");
  const scopes = target.projectMemberBotIds;
  const list = recipients
    .map((id) => {
      const scope = !scopes
        ? zh
          ? gt("范围未确认")
          : gt("Scope unknown")
        : scopes.has(id)
          ? project
          : noProject;
      return `${names.get(id) ?? id} (${scope})`;
    })
    .join(" · ");
  return (
    <>
      <span data-slot="room-route-preview">
        {zh ? gt("投递给 {list}", { list }) : gt("Deliver to {list}", { list })}
      </span>
      {environmentId && scopes && recipients.some((id) => !scopes.has(id)) && (
        <InlineButton onClick={() => setManage(true)}>
          {zh ? gt("管理项目授权") : gt("Manage project access")}
        </InlineButton>
      )}
      {manage && environmentId && (
        <RoomManageDialog
          open
          onOpenChange={setManage}
          environmentId={environmentId}
          roomId={target.roomId}
          initialIntent="mount_project"
        />
      )}
    </>
  );
}
