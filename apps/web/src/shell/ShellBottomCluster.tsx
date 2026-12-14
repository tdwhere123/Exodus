import "./shell.css";

import { useGT, useLocale } from "gt-react";
import { useState, type ReactNode } from "react";

import { Gear } from "~/ui/icons";

export interface ShellBottomClusterProps {
  readonly expanded: boolean;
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

/** The extensions launcher mark is local to the rail, not the directory's plugin category. */
function ExtensionMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={17}
      height={17}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-ex-extension-mark=""
    >
      <path d="M16.8 20.25A9.25 9.25 0 1 1 21.2 12.1c0 2.8-1.74 5.03-4.56 5.03-2.52 0-4.4-.96-6.12-2.73" />
      <path
        d="M9.1 10.55h5.8v2.18a2.9 2.9 0 0 1-5.8 0v-2.18Zm1.02 0V7.98m3.76 2.57V7.98"
        transform="rotate(43 12 12)"
      />
    </svg>
  );
}

export function ShellBottomCluster({
  expanded,
  onOpenSettings,
  onOpenCapabilities,
}: ShellBottomClusterProps) {
  const gt = useGT();
  const locale = useLocale();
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

  return (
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
}
