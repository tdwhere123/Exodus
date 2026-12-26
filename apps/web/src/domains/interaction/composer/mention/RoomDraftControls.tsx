import { useGT, useLocale } from "gt-react";
import {
  ConnectedRoomRecipientBar,
  RoomRoutePreview,
} from "~/domains/conversation/room/delivery/ConnectedRoomRecipientBar";
import { Warning, X } from "~/ui/icons";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "~/ui/overlays/menu";
import { Button, InlineButton } from "~/ui/primitives/button";
import type { InteractionTargetStore } from "../../target/interactionTargetStore";
import type { ConversationDraft } from "../../target/interactionTargetTypes";
import { toggleRoomDraftRecipient, type EffectiveRoomRecipients } from "../composerRoomRecipients";
import type { ExodusComposerProps, RoomComposerTargetBinding } from "../composerTypes";

export function RoomDraftControls({
  environmentId,
  target,
  draft,
  store,
  routing,
  members = [],
  conflict,
  disabled,
  onResolved,
  recordLabel,
}: {
  environmentId: ExodusComposerProps["environmentId"];
  target: RoomComposerTargetBinding;
  draft: ConversationDraft | undefined;
  store: InteractionTargetStore;
  routing: EffectiveRoomRecipients;
  members: ExodusComposerProps["mentionBots"];
  conflict: boolean;
  disabled: boolean;
  onResolved: () => void;
  recordLabel: string;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const { conversationId } = target;
  const recording = draft?.recordOnly === true;
  const reply = draft?.replyToMessageId;
  const replyBot = draft?.replyBotId;
  const names = new Map(members.map((member) => [member.botId, member.name]));
  const removals = [
    ...routing.explicitBotIds.map((id) => `@${names.get(id) ?? id}`),
    ...routing.extracted.filePaths,
    ...(draft?.attachments.map((file) => file.name) ?? []),
    draft?.selection?.label,
    draft?.roomRecipientSelectionInvalid && (zh ? gt("无效点名") : gt("Invalid recipients")),
  ]
    .filter(Boolean)
    .join(" · ");
  const replyName = members.find((m) => m.botId === replyBot)?.name ?? gt("Unavailable member");
  const toggle = () => {
    if (store.getDraft(conversationId) !== draft) return;
    store.setDraftRoomRecordOnly(conversationId, !recording);
    if (recording) onResolved();
  };
  return (
    <div data-slot="room-draft-controls" inert={disabled}>
      <InlineButton
        data-slot="room-record-toggle"
        tone={recording ? "default" : "muted"}
        aria-pressed={recording}
        onClick={toggle}
      >
        {recordLabel}
      </InlineButton>
      {recording ? (
        conflict ? (
          <div data-slot="room-record-conflict" role="status">
            <Warning size={14} aria-hidden />
            <span>
              {zh
                ? gt("保留正文和回复关系，将移除 {items}", { items: removals || gt("队列选择") })
                : gt("Keep text and reply link. Remove {items}", {
                    items: removals || gt("Queue selection"),
                  })}
            </span>
            <InlineButton
              onClick={() => {
                store.keepRoomDraftTextOnly(draft, routing.extracted.plainText);
                onResolved();
              }}
            >
              {zh ? gt("清除投递项") : gt("Remove delivery items")}
            </InlineButton>
            <InlineButton tone="muted" onClick={toggle}>
              {zh ? gt("改为发送") : gt("Switch to send")}
            </InlineButton>
          </div>
        ) : (
          <span role="status">
            {zh
              ? gt("保存到聊天室，不通知成员")
              : gt("Save to Room history without contacting members")}
          </span>
        )
      ) : (
        <>
          {reply && (
            <div data-slot="room-reply-target">
              <Menu>
                <MenuTrigger render={<InlineButton data-slot="room-reply-trigger" tone="muted" />}>
                  {!replyBot
                    ? zh
                      ? gt("选择回复对象")
                      : gt("Choose reply recipient")
                    : zh
                      ? gt("回复 {name}", { name: replyName })
                      : gt("Reply to {name}", { name: replyName })}
                </MenuTrigger>
                <MenuPopup side="top">
                  {members.map(({ botId, name }) => (
                    <MenuItem
                      key={botId}
                      onClick={() =>
                        store.setDraftRoomReply(conversationId, { messageId: reply, botId })
                      }
                    >
                      {name}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={zh ? gt("取消回复") : gt("Clear reply")}
                onClick={() => {
                  store.setDraftRoomReply(conversationId, null);
                  onResolved();
                }}
              >
                <X size={12} aria-hidden />
              </Button>
            </div>
          )}
          <ConnectedRoomRecipientBar
            composing={Boolean(draft?.text.trim() || draft?.attachments.length)}
            members={members}
            coordinator={members.find(({ botId }) => botId === target.coordinatorBotId) ?? null}
            selectedBotIds={routing.explicitBotIds}
            inlineMentionBotIds={routing.extracted.mentionedBotIds}
            unavailableRecipientLabels={routing.unavailableBotIds.map(
              (id) => target.unavailableNames?.get(id) ?? gt("Unavailable member"),
            )}
            {...(routing.blockedReason === "blocked_invalid_recipient_selection"
              ? {
                  onRemoveInvalidRecipients: () => {
                    const current = store.getDraft(conversationId);
                    if (current?.roomRecipientSelectionInvalid)
                      store.setDraftRoomRecipientBotIds(
                        conversationId,
                        current.roomRecipientBotIds ?? [],
                      );
                  },
                }
              : {})}
            onToggleMember={(id) => toggleRoomDraftRecipient(store, conversationId, target, id)}
          />
          {(draft?.text.trim() ||
            draft?.attachments.length ||
            draft?.selection ||
            routing.explicitBotIds.length > 0) && (
            <RoomRoutePreview
              key={target.roomId}
              environmentId={environmentId}
              target={target}
              recipients={routing.recipientBotIds}
              names={names}
            />
          )}
        </>
      )}
    </div>
  );
}
