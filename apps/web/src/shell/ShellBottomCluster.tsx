import { MarbleAvatar } from "~/domains/settings/profile/MarbleAvatar";
import {
  getUserAvatarPreset,
  resolveRenderableUserAvatarSrc,
} from "~/domains/settings/profile/userAvatarPresets";
import "./shell.css";

import { useGT, useLocale } from "gt-react";
import { useState, type ReactNode } from "react";

import { ExtensionMark } from "~/ui/brand/ExtensionMark";
import { Gear, User } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

export interface ShellBottomClusterProps {
  readonly expanded: boolean;
  readonly onOpenProfile?: (() => void) | undefined;
  readonly avatarUrl?: string | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onOpenCapabilities?: (() => void) | undefined;
}

type Action = "capabilities" | "settings";
type Attention = {
  readonly pointer: Action | null;
  readonly keyboard: Action | null;
  readonly latest: "pointer" | "keyboard";
};

const REST: Attention = { pointer: null, keyboard: null, latest: "pointer" };

export function ShellBottomCluster({
  expanded,
  onOpenProfile,
  avatarUrl,
  onOpenSettings,
  onOpenCapabilities,
}: ShellBottomClusterProps) {
  const gt = useGT();
  const locale = useLocale();
  const [failedUrl, setFailedUrl] = useState<string>();
  const [attention, setAttention] = useState<Attention>(REST);
  const reveal =
    attention.latest === "pointer"
      ? (attention.pointer ?? attention.keyboard)
      : (attention.keyboard ?? attention.pointer);
  const paired = onOpenCapabilities !== undefined && onOpenSettings !== undefined;
  const actions: ReadonlyArray<{
    readonly name: Action;
    readonly label: string;
    readonly shortLabel?: string;
    readonly icon: ReactNode;
    readonly open: () => void;
  }> = [
    ...(onOpenSettings
      ? [
          {
            name: "settings" as const,
            label: gt("Settings"),
            shortLabel: gt("Setup"),
            icon: <Gear size={17} weight="regular" aria-hidden="true" />,
            open: onOpenSettings,
          },
        ]
      : []),
    ...(onOpenCapabilities
      ? [
          {
            name: "capabilities" as const,
            label: gt("Extensions"),
            shortLabel: gt("Ext."),
            icon: <ExtensionMark />,
            open: onOpenCapabilities,
          },
        ]
      : []),
  ];

  function highlight(source: Attention["latest"], name: Action) {
    setAttention((previous) =>
      previous[source] === name && previous.latest === source
        ? previous
        : { ...previous, [source]: name, latest: source },
    );
  }

  function unhighlight(source: Attention["latest"], name: Action) {
    setAttention((previous) =>
      previous[source] === name ? { ...previous, [source]: null } : previous,
    );
  }

  const launchers = (
    <div
      role="group"
      lang={locale}
      data-ex-bottom-cluster=""
      data-expanded={expanded ? "true" : "false"}
      data-paired={paired ? "" : undefined}
      data-reveal={reveal ?? undefined}
      onPointerLeave={(event) => {
        // The inter-button seam does not own hover. Hold the source while crossing into
        // the next button, so neither its hit target nor the pair collapses under the mouse.
        if (event.pointerType === "mouse")
          setAttention((previous) =>
            previous.pointer ? { ...previous, pointer: null } : previous,
          );
      }}
      onPointerCancel={() => {
        setAttention((previous) => (previous.pointer ? { ...previous, pointer: null } : previous));
      }}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          !reveal ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing
        )
          return;
        event.preventDefault();
        if (!event.repeat) setAttention(REST);
      }}
    >
      <span data-ex-cluster-sheen="" aria-hidden="true" />
      {actions.map(({ name, label, shortLabel, icon, open }) => (
        <button
          key={name}
          type="button"
          data-ex-cluster-btn=""
          data-action={name}
          data-revealed={reveal === name ? "" : undefined}
          data-testid={"shell-cluster-" + name}
          aria-label={label}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") highlight("pointer", name);
          }}
          onPointerMove={(event) => {
            if (event.pointerType === "mouse") highlight("pointer", name);
          }}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) highlight("keyboard", name);
          }}
          onBlur={() => unhighlight("keyboard", name)}
          onClick={() => {
            setAttention(REST);
            open();
          }}
        >
          <span data-ex-cluster-glyph="">{icon}</span>
          <span data-ex-cluster-word="" aria-hidden="true">
            <span data-ex-cluster-label="full">{label}</span>
            <span data-ex-cluster-label="short">{shortLabel ?? label}</span>
          </span>
        </button>
      ))}
    </div>
  );
  if (!onOpenProfile) return launchers;
  const profileLabel = gt("My profile");
  const presetAvatar = getUserAvatarPreset(avatarUrl);
  const resolvedAvatarSrc = presetAvatar ? null : resolveRenderableUserAvatarSrc(avatarUrl);
  return (
    <div data-ex-rail-actions="" data-expanded={expanded}>
      <Button
        type="button"
        size="icon"
        variant="ghost-muted"
        data-testid="shell-cluster-profile"
        aria-label={profileLabel}
        title={profileLabel}
        onClick={onOpenProfile}
      >
        {presetAvatar ? (
          <MarbleAvatar
            preset={presetAvatar.value}
            slot="shell-user-avatar"
            className="size-[26px]"
          />
        ) : resolvedAvatarSrc && failedUrl !== resolvedAvatarSrc ? (
          <img
            data-ex-user-avatar=""
            src={resolvedAvatarSrc ?? ""}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setFailedUrl(resolvedAvatarSrc)}
          />
        ) : (
          <User aria-hidden="true" />
        )}
      </Button>
      {launchers}
    </div>
  );
}
