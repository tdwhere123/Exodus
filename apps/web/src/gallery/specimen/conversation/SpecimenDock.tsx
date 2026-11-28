import { SceneCompanionCard } from "../SceneCompanionCard";
import { useEffect, useState, type RefObject } from "react";
import { type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { InboxCard } from "~/domains/work/inbox/InboxCard";
import {
  RightDockCardHost,
  RIGHT_DOCK_DEFAULT_WIDTH,
} from "~/domains/work/inbox/RightDockCardHost";
import { observeResize } from "~/lib/observeResize";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { resolveFloatingDetailsCardLayout } from "~/ui/overlays/FloatingDetailsCard";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import { neighbor, type SpecimenContext } from "../specimenData";
import { pick } from "../i18n/localizedCopy";

export function SpecimenDock({
  context,
  contactId,
  container,
  anchor,
}: {
  context: SpecimenContext;
  contactId: NeighborAvatarId;
  container: RefObject<HTMLElement | null>;
  anchor: RefObject<HTMLButtonElement | null>;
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
  const entry = neighbor(contactId);
  if (!size.width) return null;
  return (
    <>
      <RightDockCardHost
        activeSlot={context.slot}
        anchor={anchor}
        placement={placement}
        companionAriaLabel={entry.displayName}
        onOpenChange={(open) => {
          if (!open) context.setSlot(null);
        }}
        companionContent={
          <SceneCompanionCard context={context} contactId={contactId} container={container} />
        }
        inboxContent={
          <InboxCard
            pendingItems={fixtures.pendingItems}
            runningTasks={fixtures.runningTasks}
            activityEntries={[
              {
                id: "recap",
                sourceLabel: entry.displayName,
                summary: pick(
                  { zh: "周末阅读回顾已整理好", en: "Weekend reading recap is ready" },
                  locale,
                ),
                timestampLabel: "08:45",
              },
            ]}
            returnLabel={entry.displayName}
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
                      zh: "Mira 请求在 Paper Reader 项目中整理新批注。",
                      en: "Mira is requesting permission to collect new annotations in Paper Reader.",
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
