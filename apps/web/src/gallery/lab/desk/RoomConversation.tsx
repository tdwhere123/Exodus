import { BotId, ProjectId, RoomId } from "@exodus/contracts/protocol/identity";
import { use, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { RoomHeader, RoomPortrait } from "~/domains/conversation/room/RoomHeader";
import { RoomRecipientBar } from "~/domains/conversation/room/RoomRecipientBar";
import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposer";
import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import type { RoomComposerTargetBinding } from "~/domains/interaction/composer/composerTypes";
import {
  resolveEffectiveRoomRecipients,
  toggleRoomDraftRecipient,
} from "~/domains/interaction/composer/composerSendState";
import { ContactPortrait } from "~/domains/relations/contacts/ContactsRail";
import { ArrowBendUpLeft, CaretDown, Check, Clock, Crown, PencilSimple } from "~/ui/icons";
import { ActivityShimmer } from "~/ui/motion/ActivityShimmer";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { pick, type SpecimenLocale } from "../../specimen/i18n/localizedCopy";
import { LabPreferences, environmentId, useLabConversation } from "../LabComposer";
import { useLabClockValue } from "../labClock";
import { revealedLength } from "../streaming/streamingScript";
import type { DeskRoom, DeskRooms } from "./deskRooms";
import "./roomConversation.css";

type Turn = DeskRoom["turns"][number];
interface ReplyProps {
  clock: Turn["clock"];
  reply: Turn["replies"][number];
  locale: SpecimenLocale;
}

const phases = {
  thinking: { icon: Clock, label: { zh: "思考中", en: "thinking" } },
  writing: { icon: PencilSimple, label: { zh: "正在回复", en: "replying" } },
  done: { icon: Check, label: { zh: "已回复", en: "replied" } },
};

function replyPhase(count: number, length: number) {
  return count === length ? "done" : count ? "writing" : "thinking";
}

function RoomReceipt({ clock, reply, locale }: ReplyProps) {
  const phase = useLabClockValue(clock, (s) =>
    replyPhase(revealedLength(reply.schedule, s.timeMs), reply.body.length),
  );
  const { icon: Icon, label } = phases[phase];
  const description = reply.member.name + " " + pick(label, locale);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span data-room-status={phase} />}
        role="img"
        aria-label={description}
      >
        {reply.member.name} <Icon size={12} aria-hidden />
      </TooltipTrigger>
      <TooltipPopup>{description}</TooltipPopup>
    </Tooltip>
  );
}

function RoomReply({ clock, reply, locale, onAsk }: ReplyProps & { onAsk: (id: string) => void }) {
  const { member, body, schedule } = reply;
  const { responseStreamingMode } = use(LabPreferences);
  const count = useLabClockValue(clock, (s) => revealedLength(schedule, s.timeMs));
  const phase = replyPhase(count, body.length);
  return (
    <article aria-label={member.name} data-room-reply={phase}>
      <button
        type="button"
        onClick={() => onAsk(member.botId)}
        aria-label={pick({ zh: "接着问 ", en: "Ask " }, locale) + member.name}
      >
        <span data-room-face="">
          <PortraitStage
            variant="half-body"
            src={member.portraitSrc ?? null}
            fallbackLabel={member.name}
            {...(member.opticalCenter && { opticalCenter: member.opticalCenter })}
            size={36}
            shape="open"
          />
        </span>
        {member.name}
        <span data-room-ask="">
          <ArrowBendUpLeft size={12} aria-hidden />
          {pick({ zh: "接着问", en: "Follow up" }, locale)}
        </span>
      </button>
      <p>
        {count && (responseStreamingMode !== "turn" || phase === "done") ? (
          body.slice(0, count)
        ) : (
          <ActivityShimmer>{pick(phases[phase].label, locale)}</ActivityShimmer>
        )}
      </p>
    </article>
  );
}

function RoomExchange({
  turn,
  locale,
  onAsk,
}: {
  turn: Turn;
  locale: SpecimenLocale;
  onAsk: (id: string) => void;
}) {
  const { clock, text, replies } = turn;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- release the frame loop on tab close and resume the same replay on return
  useEffect(() => {
    clock.resume();
    return () => clock.suspend();
  }, [clock]);
  return (
    <section data-room-exchange="">
      <p data-room-prompt="">{text}</p>
      <div data-room-receipts="" role="status">
        {replies.map((reply) => (
          <RoomReceipt key={reply.member.botId} clock={clock} reply={reply} locale={locale} />
        ))}
      </div>
      {replies.map((reply) => (
        <RoomReply
          key={reply.member.botId}
          clock={clock}
          reply={reply}
          locale={locale}
          onAsk={onAsk}
        />
      ))}
    </section>
  );
}

export function RoomConversation({
  room,
  projectName,
  locale,
  onSend,
}: {
  room: DeskRoom;
  projectName: string | undefined;
  locale: SpecimenLocale;
  onSend: DeskRooms["send"];
}) {
  const { store } = useLabConversation();
  const { sendShortcut } = use(LabPreferences);
  const reduced = useExodusReducedMotion();
  const { conversationId } = room.resource;
  const draft = useSyncExternalStore(store.subscribe, () => store.getDraft(conversationId));
  const members = room.members.map((m) => ({
    botId: BotId.make(m.id),
    name: m.displayName,
    portraitSrc: m.portraitSrc,
    opticalCenter: m.opticalCenter,
  }));
  const coordinator = members.find((m) => m.botId === room.coordinatorId);
  const membership = {
    activeMemberBotIds: members.map((m) => m.botId),
    coordinatorBotId: coordinator?.botId ?? null,
    explicitRecipientBotIds: draft?.roomRecipientBotIds ?? [],
    roomRecipientSelectionInvalid: draft?.roomRecipientSelectionInvalid,
  };
  const routing = resolveEffectiveRoomRecipients(membership, draft?.text ?? "");
  const inlineRecipients = routing.extracted.mentionedBotIds;
  const roomId = RoomId.make(room.id);
  const target: RoomComposerTargetBinding = {
    ...membership,
    kind: "room",
    roomId,
    conversationId,
    targetLabel: room.displayName,
    projectId: room.projectId ? ProjectId.make(room.projectId) : null,
    projectName: projectName ?? null,
    recipientBotIds: routing.recipientBotIds,
    recipientBindings: [],
  };
  const toggle = (id: string) => toggleRoomDraftRecipient(store, conversationId, membership, id);
  const first = room.turns.length === 0;
  const log = useRef<HTMLDivElement>(null);
  const compose = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLDivElement>(null);
  const ask = (id: string) => {
    if (!routing.explicitBotIds.some((selected) => selected === id)) toggle(id);
    compose.current
      ?.querySelector<HTMLTextAreaElement>('[data-slot="composer-input"]')
      ?.focus({ preventScroll: true });
  };
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- follow local sends, then let the reader scroll away during replay
  useLayoutEffect(() => {
    const node = log.current;
    if (node && room.turns.length) node.scrollTop = node.scrollHeight;
  }, [room.turns.length]);
  return (
    <div
      data-desk-chat=""
      data-room-chat=""
      data-room-empty={first || undefined}
      data-room-motion={!reduced || undefined}
    >
      {!first && (
        <RoomHeader
          title={room.displayName}
          members={members}
          coordinatorId={room.coordinatorId}
          {...(projectName && { projectName })}
        />
      )}
      <div data-room-log="" ref={log}>
        {first ? (
          <div data-room-welcome="">
            <div data-room-people="">
              {room.members.map((member) => (
                <button
                  type="button"
                  key={member.id}
                  aria-pressed={routing.explicitBotIds.some((id) => id === member.id)}
                  onClick={() => toggle(member.id)}
                >
                  <ContactPortrait contact={member} size={66} />
                  <span>
                    {member.id === room.coordinatorId && <Crown size={12} aria-hidden />}
                    {member.displayName}
                  </span>
                </button>
              ))}
            </div>
            <h2>{room.displayName}</h2>
            <p>
              {pick(
                {
                  zh: "点头像选择想问的人，也可以直接和协调者聊。",
                  en: "Pick who to ask, or write directly to the coordinator.",
                },
                locale,
              )}
            </p>
            {projectName && <p>{projectName}</p>}
          </div>
        ) : (
          <div data-room-thread="">
            {room.turns.map((turn) => (
              <RoomExchange key={turn.requestId} turn={turn} locale={locale} onAsk={ask} />
            ))}
            <div data-room-end="" />
          </div>
        )}
      </div>
      <div data-room-compose="" ref={compose}>
        <ExodusComposer
          sendShortcut={sendShortcut}
          target={target}
          environmentId={environmentId}
          store={store}
          showTargetStrip={false}
          attachmentUploadTarget={{ environmentId, upload: async (file) => file.id }}
          queueState={createDefaultQueueState(target, null, { status: "ready" })}
          mentionBots={members.map((m) => ({
            botId: m.botId,
            name: m.name,
            avatar: m.portraitSrc ?? null,
            lifecycle: "active",
            isMain: m.botId === "mira",
          }))}
          leftToolbarSlot={
            <div data-room-address="" ref={address}>
              {/* The composer already provides removal controls for saved recipients. */}
              {(inlineRecipients.length > 0 ||
                (routing.explicitBotIds.length === 0 && coordinator)) && (
                <RoomRecipientBar
                  members={members}
                  {...(coordinator && { coordinator })}
                  hideMemberOptions
                  selectedBotIds={inlineRecipients}
                  onToggleMember={toggle}
                />
              )}
              <Menu>
                <MenuTrigger
                  data-room-pick=""
                  aria-label={pick({ zh: "选择收件人", en: "Choose recipients" }, locale)}
                >
                  <CaretDown size={12} aria-hidden />
                </MenuTrigger>
                <MenuPopup
                  side="top"
                  align="start"
                  anchor={address}
                  data-room-picker=""
                  data-ex-glass="dropdown"
                >
                  {members.map((member) => (
                    <MenuCheckboxItem
                      key={member.botId}
                      closeOnClick={false}
                      checked={routing.explicitBotIds.includes(member.botId)}
                      onCheckedChange={() => toggle(member.botId)}
                    >
                      <span data-room-option="">
                        <RoomPortrait {...member} size={20} />
                        <span>{member.name}</span>
                        {member === coordinator && <Crown size={12} aria-hidden />}
                      </span>
                    </MenuCheckboxItem>
                  ))}
                </MenuPopup>
              </Menu>
            </div>
          }
          placeholder={pick(
            { zh: "发条消息，或用 @ 点名…", en: "Write a message or use @ to choose…" },
            locale,
          )}
          onDispatchEnvelope={async ({ requestId }) => {
            const recipients = routing.recipientBotIds.map((id) =>
              members.find((m) => m.botId === id)!,
            );
            const prompt = [
              ...(draft?.attachments.map((a) => a.name) ?? []),
              routing.extracted.plainText,
            ]
              .filter(Boolean)
              .join("\n");
            onSend(room.id, requestId, prompt, recipients);
            return { kind: "accepted_running", accepted: true };
          }}
        />
        <small>
          {pick({ zh: "实验室 · 本地示例回复", en: "Lab · Local sample replies" }, locale)}
        </small>
      </div>
    </div>
  );
}
