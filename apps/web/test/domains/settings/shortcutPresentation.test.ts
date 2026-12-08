import { expect, it } from "vite-plus/test";
import { DEFAULT_KEYBINDINGS } from "@exodus/shared/keybindings";
import {
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  THREAD_JUMP_KEYBINDING_COMMANDS,
} from "@exodus/contracts/content";
import { m } from "~/i18n/messages";
import {
  SHORTCUT_LABELS,
  isKnownShortcut,
  shortcutLabel,
  shortcutGroup,
} from "~/domains/settings/sections/shortcutPresentation";

it("gives every default and indexed shortcut a human label without changing its command", () => {
  for (const command of [
    ...Object.keys(SHORTCUT_LABELS),
    ...DEFAULT_KEYBINDINGS.map((row) => row.command),
    ...THREAD_JUMP_KEYBINDING_COMMANDS,
    ...MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  ]) {
    expect(isKnownShortcut(command), command).toBe(true);
    expect(shortcutLabel(command, m), command).not.toBe(command);
    expect(shortcutLabel(command, m), command).not.toContain("Custom command:");
  }
  expect(shortcutLabel("thread.jump.9", m)).toBe("Go to conversation 9");
  expect(shortcutLabel("modelPicker.jump.2", m)).toBe("Choose model 2");
});
it("keeps unfamiliar commands identifiable and scripts distinct", () => {
  expect(shortcutLabel("future.action", m)).toBe("Custom command: future.action");
  expect(shortcutLabel("script.test-build.run", m)).toBe("Run script test-build");
  expect(shortcutLabel("thread.jump.10", m)).toBe("Custom command: thread.jump.10");
  expect(shortcutGroup("future.action")).toBe("advanced");
  expect(shortcutGroup("terminal.toggle")).toBe("tools");
  expect(shortcutGroup("thread.jump.1")).toBe("conversation");
});
