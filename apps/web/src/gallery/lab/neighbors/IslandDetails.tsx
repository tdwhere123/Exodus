import { useState, type ReactNode } from "react";
import { CaretRight, PushPin } from "~/ui/icons";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { Sheet, SheetPopup } from "~/ui/overlays/sheet";
import { Button } from "~/ui/primitives/button";
import { pick } from "../../specimen/i18n/localizedCopy";
import { useLabConversation } from "../LabComposer";
import { NeighborProfile, type ProfileProps } from "./NeighborProfile";
import { IslandWorkers } from "../streaming/WorkReplay";

export function IslandDetails({
  id,
  onOpen,
  onPin,
  children,
  ...profile
}: ProfileProps & {
  id: string;
  onOpen: () => void;
  onPin: () => boolean;
  children: ReactNode;
}) {
  const reduced = useExodusReducedMotion();
  const [open, setOpen] = useState(false);
  const { target } = useLabConversation();
  const { locale } = profile;
  const title = pick({ zh: "个人资料", en: "Profile" }, locale);
  return (
    <>
      <div
        popover="auto"
        id={id}
        role="dialog"
        aria-label={pick({ zh: "伴侣小卡", en: "Companion card" }, locale)}
        data-island-details=""
        data-reduced={reduced || undefined}
        onBeforeToggle={(event) => {
          if (event.newState === "open") onOpen();
        }}
      >
        <button
          type="button"
          popoverTarget={id}
          popoverTargetAction="hide"
          aria-label={pick({ zh: "收起伴侣小卡", en: "Close companion card" }, locale)}
        >
          {children}
        </button>
        <div data-island-info="">
          <IslandWorkers islandId={id} />
          <button
            type="button"
            onClick={() => {
              document.getElementById(id)?.hidePopover();
              setOpen(true);
            }}
          >
            {title}
            <span>
              {pick(
                { zh: "共同经历、约定与能力", en: "Shared history, agreements & tools" },
                locale,
              )}
            </span>
            <CaretRight size={12} />
          </button>
        </div>
      </div>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetPopup
          variant="inset"
          aria-label={target.targetLabel + " · " + title}
          data-neighbor-sheet=""
        >
          <div data-profile-pin="">
            <Button
              variant="ghost"
              size="compact"
              onClick={() => {
                if (onPin()) setOpen(false);
              }}
            >
              <PushPin size={14} />
              {pick({ zh: "固定到右侧", en: "Pin to right" }, locale)}
            </Button>
          </div>
          <NeighborProfile
            {...profile}
            openSettings={(section) => {
              setOpen(false);
              profile.openSettings(section);
            }}
          />
        </SheetPopup>
      </Sheet>
    </>
  );
}
