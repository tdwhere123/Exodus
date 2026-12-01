import { SceneCompanionCard } from "../SceneCompanionCard";
import { useEffect, useState, type RefObject } from "react";
import { RoomCompanionCard } from "~/domains/relations/companion/RoomCompanionCard";
import { workerSummaries } from "./WorkerDetail";
import { InboxCard } from "~/domains/work/inbox/InboxCard";
import {
  RightDockCardHost,
  RIGHT_DOCK_DEFAULT_WIDTH,
} from "~/domains/work/inbox/RightDockCardHost";
import { observeResize } from "~/ui/dom/observeResize";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { resolveFloatingDetailsCardLayout } from "~/ui/overlays/FloatingDetailsCard";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import { type SpecimenContext } from "../specimenData";
import { pick } from "../i18n/localizedCopy";

export function SpecimenDock({
  context,
  container,
  inboxAnchorRef,
}: {
  context: SpecimenContext;
  container: RefObject<HTMLElement | null>;
  inboxAnchorRef: RefObject<HTMLButtonElement | null>;
}) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [reviewItemId, setReviewItemId] = useState<string | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- dock placement follows the actual activity viewport, including Studio frame resizing
  useEffect(() => {
    const node = container.current;
    if (!node) return;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    return observeResize(node, measure);
  }, [container]);
  const placement = resolveFloatingDetailsCardLayout({
    container: size,
    lane: { padding: 20, minContentWidth: 440 },
    width: RIGHT_DOCK_DEFAULT_WIDTH,
    topInset: 44,
    blockedBottomY: size.height - 132,
  });
  const { fixtures, locale } = context;
  const reviewItem = fixtures.pendingItems.find((item) => item.id === reviewItemId);
  const { room, bot } = context.directory;
  const name = room?.displayName ?? bot?.displayName ?? "";
  if (!size.width) return null;
  return (
    <>
      <RightDockCardHost
        popoverSideOffset={52}
        activeSlot={context.slot}
        anchor={context.slot === "companion" ? context.companionAnchorRef : inboxAnchorRef}
        placement={placement}
        companionAriaLabel={name}
        onOpenChange={(open) => {
          if (!open) context.setSlot(null);
        }}
        companionContent={
          room ? (
            <RoomCompanionCard
              room={{
                ...room,
                members: room.members.map((m) => ({
                  ...m,
                  state:
                    context.activity.deliveries[room.id + "/initial/" + m.id] === "stopped"
                      ? "paused"
                      : (context.activity.deliveries[room.id + "/initial/" + m.id] === "running" ||
                            m.id === "ren") &&
                          room.id === "review"
                        ? "running"
                        : "idle",
                })),
                project: fixtures.projects.find((p) => p.id === room.projectId) ?? null,
                runningWorkers:
                  room.id === "review"
                    ? workerSummaries(context)
                        .filter((w) => w.id === "sort")
                        .map((w) => ({ ...w, responsibleBotId: "mira" }))
                    : [],
              }}
              availableBots={context.directory.bots.filter(
                (candidate) =>
                  candidate.lifecycle !== "archived" &&
                  !room.members.some((member) => member.id === candidate.id),
              )}
              onSelectMember={context.selectConversation}
              onManageRoom={() => {
                if (!placement) context.setSlot(null);
                context.directory.setModal({ kind: "room-config", id: room.id });
              }}
              onSelectProject={() => {
                if (!placement) context.setSlot(null);
                context.directory.setModal({ kind: "room-config", id: room.id });
              }}
              onMountProject={() => {
                if (!placement) context.setSlot(null);
                context.directory.setModal({ kind: "room-config", id: room.id });
              }}
              onAddMember={(botId) => context.directory.addRoomMember(room.id, botId)}
              onRemoveMember={(botId) => context.directory.removeRoomMember(room.id, botId)}
              onSetCoordinator={(botId) => context.directory.setRoomCoordinator(room.id, botId)}
              onConfigureMember={(botId) => {
                if (!placement) context.setSlot(null);
                context.directory.configure(botId);
              }}
              onStopMember={(id) =>
                context.activity.setDelivery(room.id + "/initial/" + id, "stopped")
              }
              onOpenWorker={context.openWorker}
            />
          ) : (
            <SceneCompanionCard context={context} />
          )
        }
        inboxContent={
          <InboxCard
            pendingItems={fixtures.pendingItems}
            runningTasks={fixtures.runningTasks}
            activityEntries={[
              {
                id: "recap",
                sourceLabel: name,
                summary: pick(
                  { zh: "周末阅读回顾已整理好", en: "Weekend reading recap is ready" },
                  locale,
                ),
                timestampLabel: "08:45",
              },
            ]}
            returnLabel={name}
            onReturnToCompanion={() => context.setSlot("companion")}
            onApproveItem={fixtures.approve}
            onReviewItem={setReviewItemId}
            onDismissItem={fixtures.dismiss}
            onClose={() => context.setSlot(null)}
          />
        }
      />
      <Dialog
        open={!!reviewItem}
        onOpenChange={(open) => {
          if (!open) setReviewItemId(null);
        }}
      >
        <DialogPopup {...resolveExodusThemeAttributes(context.theme)}>
          <DialogHeader>
            <DialogTitle>{reviewItem?.summary}</DialogTitle>
            <DialogDescription>
              {reviewItem?.sourceLabel} · {reviewItem?.timestampLabel}
            </DialogDescription>
            <p>
              {reviewItem?.kind === "decision"
                ? pick(
                    {
                      zh: "同一条批注在两台设备上离线修改，两份版本都已留在同步记录中。",
                      en: "The same annotation was edited offline on two devices. Both versions are in the sync log.",
                    },
                    locale,
                  )
                : pick(
                    {
                      zh: "Mira 请求在 Exodus 项目中整理新批注。",
                      en: "Mira is requesting permission to collect new annotations in Exodus.",
                    },
                    locale,
                  )}
            </p>
          </DialogHeader>
        </DialogPopup>
      </Dialog>
    </>
  );
}
