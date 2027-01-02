import { PopoverTrigger, type PopoverCreateHandle } from "~/ui/overlays/popover";
import { useId, type ReactNode, type Ref } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { botNameLines } from "~/domains/relations/contacts/contactsTypes";
import { RoomAvatarStack, type RoomAvatarMember } from "~/domains/relations/avatar/RoomAvatarStack";
import type { PortraitActivity } from "~/ui/motion/PortraitStage";
import { CaretRight, GitFork } from "~/ui/icons";

export type ConversationHeaderSubject =
  | {
      readonly kind: "bot";
      readonly name: string;
      readonly avatar?: string | null | undefined;
    }
  | {
      readonly kind: "room";
      readonly name: string;
      readonly members: readonly RoomAvatarMember[];
      readonly coordinatorId?: string | null | undefined;
    }
  | {
      readonly kind: "fork";
      readonly name: string;
      readonly sourceName?: string | undefined;
      readonly avatar?: string | null | undefined;
    };

function subjectAvatar(
  subject: ConversationHeaderSubject,
  island: boolean,
  activity: PortraitActivity | null,
) {
  switch (subject.kind) {
    case "bot":
      return (
        <NeighborAvatar
          variant="headshot"
          size={island ? 66 : 24}
          avatar={subject.avatar ?? null}
          name={subject.name}
          decorative
          activity={activity ?? "static"}
          gesture={island && activity !== null}
          surface={island ? "island" : "card"}
        />
      );
    case "room":
      return (
        <RoomAvatarStack
          members={subject.members}
          coordinatorId={subject.coordinatorId ?? null}
          size={22}
          maxVisible={3}
          surface="canvas"
          decorative
        />
      );
    case "fork":
      return <GitFork size={14} weight="regular" aria-hidden="true" />;
  }
}

export function ConversationSubject({
  subject,
  activity,
  status,
  open,
  anchorRef,
  handle,
  onClick,
}: {
  readonly subject: ConversationHeaderSubject;
  readonly activity: PortraitActivity | null;
  readonly status: ReactNode;
  readonly open: boolean;
  readonly anchorRef: Ref<HTMLButtonElement> | undefined;
  readonly handle: ReturnType<typeof PopoverCreateHandle> | undefined;
  readonly onClick: (() => void) | undefined;
}) {
  const statusId = useId();
  const island = status != null;
  const interactive = Boolean(handle || onClick);
  const label = island && subject.kind === "bot" ? botNameLines(subject.name).name : subject.name;
  const title = <span data-slot="conversation-header-title">{label}</span>;
  const identity = (
    <>
      {subjectAvatar(subject, island, activity)}
      {island ? (
        <span data-slot="companion-island-caption">
          <span data-slot="companion-island-pill">
            {title}
            {interactive ? (
              <CaretRight
                data-slot="companion-island-chevron"
                size={11}
                weight="bold"
                aria-hidden="true"
              />
            ) : null}
          </span>
          <span id={statusId} data-slot="companion-island-status" aria-live="polite">
            {status}
          </span>
        </span>
      ) : (
        title
      )}
    </>
  );
  if (handle)
    return (
      <PopoverTrigger
        handle={handle}
        data-slot="conversation-header-subject"
        aria-pressed={open}
        aria-label={subject.name}
        aria-describedby={statusId}
      >
        {identity}
      </PopoverTrigger>
    );
  if (!onClick) return <div data-slot="conversation-header-subject">{identity}</div>;
  return (
    <button
      type="button"
      ref={anchorRef}
      data-slot="conversation-header-subject"
      aria-pressed={open}
      aria-label={island ? subject.name : undefined}
      aria-describedby={island ? statusId : undefined}
      onClick={onClick}
    >
      {identity}
    </button>
  );
}
