import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { primaryServerKeybindingsAtom } from "~/environments/server";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/shortcuts/keybindings";

const AUTO_HOLD_MS = 300;

export function useDictationShortcut(
  host: RefObject<HTMLElement | null> | undefined,
  status: "idle" | "recording" | null,
  start: () => void,
  finish: () => Promise<void>,
) {
  const bindings = useAtomValue(primaryServerKeybindingsAtom);
  const mode = useClientSettings((settings) => settings.voiceShortcutMode);
  const held = useRef<{ code: string; time: number; auto: boolean } | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- a canceled recording must not stop a later one on key release
  useEffect(() => {
    if (status !== "recording") held.current = null;
  }, [status]);
  const stopHeld = useEffectEvent(() => void finish());

  const press = useEffectEvent((event: KeyboardEvent) => {
    if (
      status === null ||
      event.defaultPrevented ||
      event.isComposing ||
      resolveShortcutCommand(event, bindings) !== "composer.dictation"
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (status === "recording") {
      void finish();
      return;
    }
    start();
    return mode;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- capture only in this composer, but release even after focus moves
  useEffect(() => {
    const element = host?.current;
    if (!element) return;
    const down = (event: KeyboardEvent) => {
      const action = press(event);
      if (action === "hold" || action === "auto")
        held.current = {
          code: event.code || event.key,
          time: event.timeStamp,
          auto: action === "auto",
        };
    };
    const release = (event?: KeyboardEvent) => {
      const key = held.current;
      if (!key || (event && (event.code || event.key) !== key.code)) return;
      const tap = key.auto && event && event.timeStamp - key.time < AUTO_HOLD_MS;
      held.current = null;
      if (!tap) stopHeld();
    };
    const blur = () => release();
    element.addEventListener("keydown", down, true);
    window.addEventListener("keyup", release, true);
    window.addEventListener("blur", blur);
    return () => {
      element.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", release, true);
      window.removeEventListener("blur", blur);
    };
  }, [host]);
  return host && typeof navigator !== "undefined"
    ? shortcutLabelForCommand(bindings, "composer.dictation", { context: { editableFocus: true } })
    : null;
}
