import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { pick } from "../i18n/localizedCopy";
import { RoomHeader, RoomPortrait } from "~/domains/conversation/room/RoomHeader";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { RoomDeliveryStrip } from "~/domains/conversation/room/RoomDeliveryStrip";
import { RoomRecipientBar } from "~/domains/conversation/room/RoomRecipientBar";
import type { RoomDelivery } from "~/domains/conversation/room/roomTypes";
import { SpecimenComposer } from "../composer/SpecimenComposer";
import { type SpecimenContext } from "../specimenData";
import { DelegatedWork } from "./WorkerDetail";

export function RoomConversation({ context }: { context: SpecimenContext }) {
  const { directory, activity } = context,
    room = directory.room!,
    demo = room.id === "review";
  const members = room.members.map((m) => ({
    botId: m.id,
    name: m.displayName,
    portraitSrc: m.portraitSrc,
    ...(m.opticalCenter ? { opticalCenter: m.opticalCenter } : {}),
  }));
  const memberIdSet = new Set(room.members.map((m) => m.id));
  const availableBots = directory.bots
    .filter((b) => b.lifecycle !== "archived" && !memberIdSet.has(b.id))
    .map((b) => ({
      botId: b.id,
      name: b.displayName,
      portraitSrc: b.portraitSrc,
      ...(b.opticalCenter ? { opticalCenter: b.opticalCenter } : {}),
    }));
  const coordinator = members.find((m) => m.botId === room.coordinatorId),
    recipients = activity.recipients[room.id] ?? [];
  const project = context.conversationProject;
  function deliveries(turn: string, items: RoomDelivery[]) {
    const key = (id: string) => [room.id, turn, id].join("/");
    return (
      <RoomDeliveryStrip
        deliveries={items.map((d) => ({
          ...d,
          status: activity.deliveries[key(d.botId)] ?? d.status,
        }))}
        onStopMember={(id) => activity.setDelivery(key(id), "stopped")}
        onRetryMember={(id) => activity.setDelivery(key(id), "running")}
      />
    );
  }
  const initial: RoomDelivery[] = members.map((m) => ({
    ...m,
    status:
      m.botId === "mira"
        ? "completed"
        : m.botId === "ren"
          ? "running"
          : m.botId === "ellis"
            ? "unknown"
            : "failed",
  }));
  // Ellis received the original request before leaving the Room. Its receipt is still reconciling.
  if (!initial.some((entry) => entry.botId === "ellis")) {
    const ellisAvatar = getNeighborAvatarById("ellis")!;
    initial.push({
      botId: "ellis",
      name: "Ellis",
      portraitSrc: ellisAvatar.headshot.src,
      opticalCenter: ellisAvatar.headshot.opticalCenter,
      status: "unknown",
    });
  }
  const replies = [
    {
      seq: 2,
      botId: "ren",
      body: pick(
        {
          zh: "先把隔离边界定在工作副本，暂存操作就不会穿过项目边界。",
          en: "Keep staging inside each workspace copy so changes cannot cross that boundary.",
        },
        context.locale,
      ),
    },
    {
      seq: 3,
      botId: "mira",
      body: pick(
        {
          zh: "我已委派排序修复。评审时可以直接打开副本，检查置顶联系人的位置。",
          en: "I delegated the ordering fix. Open the isolated copy to review pinned contact placement.",
        },
        context.locale,
      ),
    },
  ];
  return (
    <div data-sp="conversation">
      <RoomHeader
        title={room.displayName}
        members={members}
        coordinatorId={room.coordinatorId}
        {...(coordinator && { coordinatorName: coordinator.name })}
        {...(project && { projectName: project.name })}
        companionOpen={context.slot === "companion"}
        onOpenCompanion={() => context.setSlot("companion")}
        availableBots={availableBots}
        onAddMember={(botId) => directory.addRoomMember(room.id, botId)}
        onRemoveMember={(botId) => directory.removeRoomMember(room.id, botId)}
        onSetCoordinator={(botId) => directory.setRoomCoordinator(room.id, botId)}
        onConfigureMember={(botId) => directory.configure(botId)}
      />
      <div data-sp="timeline-frame">
        <div data-sp="timeline" data-testid="specimen-timeline">
          <div data-sp="column" className="grid gap-4 pb-64">
            {demo && (
              <>
                <article data-sp="msg" data-role="user" data-seq={1}>
                  <div data-sp="bubble">
                    {pick(
                      {
                        zh: "一起过一遍联系人排序和工作副本的边界吧。",
                        en: "Let’s review contact ordering and workspace isolation together.",
                      },
                      context.locale,
                    )}
                  </div>
                </article>
                {deliveries("initial", initial)}
                {replies.map((row) => {
                  const member = members.find((m) => m.botId === row.botId);
                  return (
                    <article key={row.seq} data-seq={row.seq} className="grid gap-2">
                      <header className="flex items-center gap-2 text-sm">
                        <RoomPortrait
                          portraitSrc={member?.portraitSrc}
                          {...(member?.opticalCenter
                            ? { opticalCenter: member.opticalCenter }
                            : {})}
                          {...(member?.name ? { name: member.name } : {})}
                        />
                        {member?.name ?? row.botId}
                      </header>
                      <ChatMarkdown text={row.body} cwd={undefined} theme={context.appearance} />
                      {row.botId === "mira" && <DelegatedWork context={context} id="sort" />}
                    </article>
                  );
                })}
              </>
            )}
            {(activity.turns[room.id] ?? []).map((t, i) => (
              <div key={t.id}>
                <article data-sp="msg" data-role="user" data-seq={i + (demo ? 4 : 1)}>
                  <div data-sp="bubble">
                    {t.references?.map((ref) => (
                      <small key={ref}>{ref}</small>
                    ))}
                    {t.text}
                  </div>
                </article>
                {deliveries(
                  t.id,
                  (t.recipients ?? []).flatMap((id) =>
                    members
                      .filter((m) => m.botId === id)
                      .map((m) => ({ ...m, status: "accepted" as const })),
                  ),
                )}
              </div>
            ))}
          </div>
        </div>
        <div data-sp="composer-dock">
          <ComposerSurface.Veil data-sp="veil" />
          <SpecimenComposer
            recipientBar={
              <RoomRecipientBar
                members={members}
                {...(coordinator && { coordinator })}
                selectedBotIds={recipients}
                onToggleMember={(id) => activity.toggleRecipient(room.id, id)}
              />
            }
            context={{ ...context, queuePaused: false }}
            recipientName={room.displayName}
            onSend={(text) =>
              activity.append(room.id, {
                role: "user",
                references: activity.references[context.draftKey] ?? [],
                text,
                branchId: "main",
                parentId: null,
                recipients: recipients.length ? recipients : coordinator ? [coordinator.botId] : [],
              })
            }
          />
        </div>
      </div>
    </div>
  );
}
