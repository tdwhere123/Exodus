import { useGT } from "gt-react";

import { cn } from "~/ui/cn";
import { ChatCircle, UsersThree } from "~/ui/icons";
import { HoverScatterStack } from "~/ui/motion/HoverScatterStack";
import { NeighborAvatar } from "./NeighborAvatar";
import "./avatar.css";

export interface RoomAvatarMember {
  readonly id: string;
  readonly name: string;
  readonly avatar?: string | null;
}

export type RoomAvatarSurface = "canvas" | "rail";

export interface RoomAvatarStackProps {
  readonly members: readonly RoomAvatarMember[];
  readonly coordinatorId?: string | null;
  readonly size?: number;
  readonly maxVisible?: number;
  readonly interactive?: boolean;
  readonly surface?: RoomAvatarSurface;
  readonly decorative?: boolean;
  readonly ariaLabel?: string;
  readonly className?: string;
}

const MIN_VISIBLE_PORTRAITS = 1;
const MAX_VISIBLE_PORTRAITS = 4;

function orderMembersWithCoordinatorFirst(
  members: readonly RoomAvatarMember[],
  coordinatorId?: string | null,
): {
  readonly ordered: readonly RoomAvatarMember[];
  readonly hasCoordinator: boolean;
} {
  if (!coordinatorId) {
    return { ordered: members, hasCoordinator: false };
  }

  const coordinator = members.find((member) => member.id === coordinatorId);
  if (!coordinator) {
    return { ordered: members, hasCoordinator: false };
  }

  return {
    ordered: [coordinator, ...members.filter((member) => member !== coordinator)],
    hasCoordinator: true,
  };
}

export function RoomAvatarStack({
  members,
  coordinatorId,
  size = 28,
  maxVisible = 3,
  interactive = false,
  surface = "canvas",
  decorative = true,
  ariaLabel,
  className,
}: RoomAvatarStackProps) {
  const gt = useGT();
  const { ordered, hasCoordinator } = orderMembersWithCoordinatorFirst(members, coordinatorId);
  const cappedMaxVisible = Math.min(
    MAX_VISIBLE_PORTRAITS,
    Math.max(MIN_VISIBLE_PORTRAITS, Math.floor(maxVisible)),
  );
  const resolvedAriaLabel =
    ariaLabel ??
    (ordered.length === 0
      ? gt("Empty room")
      : gt("{count} room members", { count: ordered.length }));

  if (ordered.length === 0) {
    return (
      <span
        data-slot="room-avatar-stack"
        data-surface={surface}
        data-empty=""
        className={cn(className)}
        role={decorative ? undefined : "img"}
        aria-label={decorative ? undefined : resolvedAriaLabel}
        aria-hidden={decorative ? true : undefined}
      >
        <span
          data-slot="room-avatar-stack-empty"
          style={{ width: size, height: size }}
          aria-hidden="true"
        >
          <UsersThree
            size={Math.max(14, Math.round(size * 0.56))}
            weight="regular"
            aria-hidden="true"
          />
        </span>
      </span>
    );
  }

  const visibleMembers = ordered.slice(0, cappedMaxVisible);
  const overflowCount = Math.max(0, ordered.length - visibleMembers.length);
  const overlapPx = Math.max(6, Math.round(size * 0.28));
  const markSize = Math.max(10, Math.round(size * 0.4));

  const renderMemberItem = (member: RoomAvatarMember, index: number, stackDepth: number) => {
    const isCoordinator = hasCoordinator && index === 0;
    return (
      <span
        key={member.id}
        data-slot="room-avatar-stack-item"
        data-member-id={member.id}
        data-coordinator={isCoordinator ? "true" : undefined}
        style={
          interactive
            ? undefined
            : {
                zIndex: stackDepth - index,
                marginInlineStart: index === 0 ? 0 : -overlapPx,
              }
        }
      >
        <NeighborAvatar
          avatar={member.avatar ?? null}
          name={member.name}
          variant="headshot"
          size={size}
          shape="soft-round"
          decorative
        />
        {isCoordinator ? (
          <span data-slot="room-avatar-stack-coordinator-mark" aria-hidden="true">
            <ChatCircle size={markSize} weight="fill" aria-hidden="true" />
          </span>
        ) : null}
      </span>
    );
  };

  const overflowLabel =
    overflowCount > 0 ? gt("+{count} more", { count: overflowCount }) : undefined;

  return (
    <span
      data-slot="room-avatar-stack"
      data-surface={surface}
      data-count={visibleMembers.length}
      data-interactive={interactive ? "true" : undefined}
      className={cn(className)}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : resolvedAriaLabel}
      aria-hidden={decorative ? true : undefined}
    >
      {interactive ? (
        <HoverScatterStack
          items={ordered.map((member, index) => renderMemberItem(member, index, ordered.length))}
          overlapPx={overlapPx}
          scatterGapPx={4}
          maxVisible={cappedMaxVisible}
          {...(overflowLabel ? { overflowLabel } : {})}
        />
      ) : (
        <>
          {visibleMembers.map((member, index) =>
            renderMemberItem(member, index, visibleMembers.length),
          )}
          {overflowCount > 0 ? (
            <span
              data-slot="room-avatar-stack-overflow"
              style={{
                minWidth: size,
                height: size,
                marginInlineStart: -Math.round(overlapPx * 0.65),
                zIndex: visibleMembers.length + 1,
              }}
              aria-hidden="true"
            >
              +{overflowCount}
            </span>
          ) : null}
        </>
      )}
    </span>
  );
}
