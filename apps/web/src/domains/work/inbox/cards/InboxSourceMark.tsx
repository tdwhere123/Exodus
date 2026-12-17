import { useGT } from "gt-react";

import { NeighborAvatar, resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import { ServiceMark } from "~/ui/brand/ServiceMark";
import {
  AppleLogo,
  CalendarBlank,
  Envelope,
  GitPullRequest,
  GithubLogo,
  WarningCircle,
  ChatCircleDots,
  LinuxLogo,
  Monitor,
  Robot,
  RssSimple,
  ShieldCheck,
  Tray,
  WindowsLogo,
} from "~/ui/icons";
import type { InboxBotSource, InboxHostPlatform, InboxObservedKind } from "../inboxTypes";

const platformLabel: Readonly<Record<InboxHostPlatform, string>> = {
  windows: "Windows",
  wsl: "WSL",
  darwin: "macOS",
  linux: "Linux",
};

function EnvironmentSign({
  platform,
}: {
  readonly platform: InboxHostPlatform | null | undefined;
}) {
  if (platform === "wsl")
    return (
      <span data-inbox-wsl-sign="" aria-hidden="true">
        <WindowsLogo size={10} />
        WSL
      </span>
    );
  const Icon =
    platform === "windows"
      ? WindowsLogo
      : platform === "darwin"
        ? AppleLogo
        : platform === "linux"
          ? LinuxLogo
          : Monitor;
  return <Icon size={14} weight="regular" aria-hidden />;
}

export function InboxSourceMark({
  kind,
  googleCalendar = false,
  githubFeed = false,
  hostPlatform,
  responsibleBot,
}: {
  readonly googleCalendar?: boolean;
  readonly githubFeed?: boolean;
  readonly kind: InboxObservedKind | "approval" | "question" | "archive";
  readonly hostPlatform?: InboxHostPlatform | null | undefined;
  readonly responsibleBot?: InboxBotSource | undefined;
}) {
  const gt = useGT();
  const visibleBot = kind === "bot" ? responsibleBot : undefined;
  const portrait = visibleBot ? resolveNeighborPortrait(visibleBot.avatar).src : null;
  const labels = {
    gmail: gt("Gmail"),
    imap: gt("IMAP"),
    calendar: googleCalendar ? gt("Google Calendar") : gt("Calendar"),
    issue: gt("Issue"),
    "pull-request": gt("Pull request"),
    rss: gt("RSS"),
    bot: visibleBot?.name ?? gt("Bot"),
    environment: hostPlatform ? platformLabel[hostPlatform] : undefined,
    approval: undefined,
    question: undefined,
    archive: undefined,
  };
  const label = labels[kind];
  return (
    <span
      data-inbox-source-mark=""
      data-source-kind={kind}
      data-host-platform={kind === "environment" ? (hostPlatform ?? undefined) : undefined}
      data-inbox-portrait={portrait !== null || undefined}
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
    >
      {kind === "gmail" ? (
        <ServiceMark service="gmail" size={15} />
      ) : kind === "imap" ? (
        <Envelope size={15} aria-hidden />
      ) : kind === "calendar" ? (
        googleCalendar ? (
          <ServiceMark service="calendar" size={15} />
        ) : (
          <CalendarBlank size={15} aria-hidden />
        )
      ) : kind === "issue" ? (
        <WarningCircle size={15} aria-hidden />
      ) : kind === "pull-request" ? (
        <GitPullRequest size={15} aria-hidden />
      ) : kind === "rss" ? (
        githubFeed ? (
          <GithubLogo size={16} weight="fill" aria-hidden />
        ) : (
          <RssSimple size={14} aria-hidden />
        )
      ) : kind === "environment" ? (
        <EnvironmentSign platform={hostPlatform} />
      ) : kind === "bot" ? (
        visibleBot && portrait ? (
          <NeighborAvatar
            name={visibleBot.name}
            avatar={visibleBot.avatar}
            size={23}
            shape="soft-round"
          />
        ) : (
          <Robot size={14} aria-hidden />
        )
      ) : kind === "approval" ? (
        <ShieldCheck size={13} aria-hidden />
      ) : kind === "question" ? (
        <ChatCircleDots size={13} aria-hidden />
      ) : (
        <Tray size={13} aria-hidden />
      )}
    </span>
  );
}
