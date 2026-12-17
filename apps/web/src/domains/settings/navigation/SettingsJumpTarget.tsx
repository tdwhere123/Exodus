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
    const disclosure = target.current.closest("details");
    if (disclosure) disclosure.open = true;
    target.current.focus({ preventScroll: true });
    target.current.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  }, [request]);
  if (!request) return children;
  return (
    <span ref={target} tabIndex={-1} data-settings-jump={id} data-settings-jump-active="">
      {children}
    </span>
  );
}
