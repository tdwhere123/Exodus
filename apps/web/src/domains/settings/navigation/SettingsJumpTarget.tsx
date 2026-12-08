import { createContext, use, useLayoutEffect, useRef, type ReactNode } from "react";

import type { SettingsRowId, SettingsRowNavigation } from "../settingsTypes";

export const SettingsJumpContext = createContext<SettingsRowNavigation | undefined>(undefined);

/** Focus the label rather than firing a command, even if its control is unavailable. */
export function SettingsJumpTarget({ id, children }: { id: SettingsRowId; children: ReactNode }) {
  const target = useRef<HTMLSpanElement>(null);
  const navigation = use(SettingsJumpContext);
  const request = navigation?.row === id ? navigation : undefined;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- A new Settings jump scrolls and focuses the committed DOM label.
  useLayoutEffect(() => {
    if (!request || !target.current) return;
    target.current.focus({ preventScroll: true });
    target.current.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [request]);
  return (
    <span
      ref={target}
      tabIndex={request ? -1 : undefined}
      data-settings-jump={id}
      data-settings-jump-active={request ? "" : undefined}
    >
      {children}
    </span>
  );
}
