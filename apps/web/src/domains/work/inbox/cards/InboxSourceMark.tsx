import { ChatCircleDots, Envelope, Globe, Monitor, Robot, ShieldCheck, Tray } from "~/ui/icons";
import type { InboxObservedKind } from "../inboxTypes";

export function InboxSourceMark({
  kind,
}: {
  readonly kind: InboxObservedKind | "approval" | "question" | "archive";
}) {
  const Icon = {
    gmail: Envelope,
    environment: Monitor,
    bot: Robot,
    rss: Globe,
    approval: ShieldCheck,
    question: ChatCircleDots,
    archive: Tray,
  }[kind];
  return (
    <span data-inbox-source-mark="">
      <Icon size={13} aria-hidden />
    </span>
  );
}
