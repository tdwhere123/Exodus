import type { KeybindingCommand } from "@exodus/contracts/content";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

type FixedCommand = Exclude<
  KeybindingCommand,
  `script.${string}.run` | `thread.jump.${number}` | `modelPicker.jump.${number}`
>;
export const SHORTCUT_LABELS = {
  "workspace.focusNext": msg("Focus next workspace area"),
  "workspace.focusPrevious": msg("Focus previous workspace area"),
  "sidebar.toggle": msg("Show or hide sidebar"),
  "navigation.back": msg("Go back"),
  "navigation.forward": msg("Go forward"),
  "terminal.toggle": msg("Show or hide terminal"),
  "terminal.split": msg("Split terminal horizontally"),
  "terminal.splitVertical": msg("Split terminal vertically"),
  "terminal.new": msg("New terminal"),
  "terminal.close": msg("Close terminal"),
  "rightPanel.toggle": msg("Show or hide right panel"),
  "rightPanel.new": msg("New right-panel view"),
  "threadPanel.toggle": msg("Show or hide conversation panel"),
  "rightPanel.toggleMaximized": msg("Maximize or restore right panel"),
  "rightPanel.close": msg("Close right-panel view"),
  "view.reopenClosed": msg("Reopen closed view"),
  "pullRequest.copyNumber": msg("Copy pull request number"),
  "diff.toggle": msg("Show or hide diff"),
  "preview.toggle": msg("Show or hide preview"),
  "preview.refresh": msg("Refresh preview"),
  "preview.focusUrl": msg("Focus preview address"),
  "preview.zoomIn": msg("Zoom in preview"),
  "preview.zoomOut": msg("Zoom out preview"),
  "preview.resetZoom": msg("Reset preview zoom"),
  "preview.find": msg("Find in preview"),
  "commandPalette.toggle": msg("Open command palette"),
  "filePicker.toggle": msg("Find a file"),
  "projectSearch.toggle": msg("Search project"),
  "usage.open": msg("Open usage"),
  "theme.select": msg("Choose theme"),
  "appearance.cycle": msg("Cycle appearance"),
  "themeEditor.toggle": msg("Open theme editor"),
  "composer.stash": msg("Save draft for later"),
  "composer.sendAlternate": msg("Send with alternate behavior"),
  "composer.sendBackground": msg("Send in background"),
  "composer.sendAndNewThread": msg("Send and start new conversation"),
  "composer.dictation": msg("Start or stop dictation"),
  "composer.host": msg("Choose host"),
  "composer.cycleHost": msg("Switch host"),
  "composer.effort": msg("Choose reasoning effort"),
  "composer.increaseEffort": msg("Increase reasoning effort"),
  "composer.decreaseEffort": msg("Decrease reasoning effort"),
  "composer.mode": msg("Choose conversation mode"),
  "composer.workspace": msg("Choose workspace"),
  "composer.previousWorktree": msg("Use previous worktree"),
  "composer.branch": msg("Choose branch"),
  "chat.new": msg("New conversation"),
  "chat.newLocal": msg("New local conversation"),
  "chat.newWithoutProject": msg("New conversation without a project"),
  "chat.find": msg("Find in conversation"),
  "editor.openFavorite": msg("Open favorite editor"),
  "usage.cost": msg("Show usage cost"),
  "usage.tokens": msg("Show token usage"),
  "usage.limits": msg("Show usage limits"),
  "usage.period.day": msg("Show daily usage"),
  "usage.period.week": msg("Show weekly usage"),
  "usage.period.month": msg("Show monthly usage"),
  "usage.period.quarter": msg("Show quarterly usage"),
  "modelPicker.toggle": msg("Open model picker"),
  "modelPicker.previousProvider": msg("Previous model provider"),
  "modelPicker.nextProvider": msg("Next model provider"),
  "thread.stop": msg("Stop current reply"),
  "thread.steerQueuedMessage": msg("Send queued message as guidance"),
  "thread.editQueuedMessage": msg("Edit queued message"),
  "thread.previous": msg("Previous conversation"),
  "thread.next": msg("Next conversation"),
  "thread.copyReference": msg("Copy conversation reference"),
  "thread.settle": msg("Settle conversation"),
  "thread.pin": msg("Pin conversation"),
  "thread.regenerateTitle": msg("Regenerate conversation title"),
  "thread.undo": msg("Undo last conversation action"),
} satisfies Record<FixedCommand, string>;

export const SHORTCUT_GROUPS = [
  { id: "workspace", label: msg("Workspace & navigation") },
  { id: "conversation", label: msg("Conversation") },
  { id: "composer", label: msg("Writing & sending") },
  { id: "models", label: msg("Model selection") },
  { id: "tools", label: msg("Terminal & preview") },
  { id: "usage", label: msg("Usage shortcuts") },
  { id: "advanced", label: msg("Custom commands") },
] as const;

export function shortcutGroup(command: string): (typeof SHORTCUT_GROUPS)[number]["id"] {
  if (command.startsWith("script.") || !isKnownShortcut(command)) return "advanced";
  if (/^(chat|thread|threadPanel)\./.test(command)) return "conversation";
  if (command.startsWith("composer.")) return "composer";
  if (command.startsWith("modelPicker.")) return "models";
  if (/^(terminal|preview|diff|pullRequest)\./.test(command)) return "tools";
  if (command.startsWith("usage.")) return "usage";
  return "workspace";
}
export function isKnownShortcut(command: string): boolean {
  return (
    Object.hasOwn(SHORTCUT_LABELS, command) || /^(thread|modelPicker)\.jump\.[1-9]$/.test(command)
  );
}
export function shortcutLabel(command: string, resolve: MessageResolver): string {
  if (Object.hasOwn(SHORTCUT_LABELS, command))
    return resolve(SHORTCUT_LABELS[command as FixedCommand]);
  const thread = /^thread\.jump\.([1-9])$/.exec(command);
  if (thread) return resolve(msg("Go to conversation {number}"), { number: thread[1] });
  const model = /^modelPicker\.jump\.([1-9])$/.exec(command);
  if (model) return resolve(msg("Choose model {number}"), { number: model[1] });
  const script = /^script\.([a-z0-9][a-z0-9-]{0,23})\.run$/.exec(command);
  if (script) return resolve(msg("Run script {name}"), { name: script[1] });
  return resolve(msg("Custom command: {command}"), { command });
}

const shortcutContexts = new Map([
  ["!terminalFocus", msg("Outside the terminal")],
  ["terminalFocus", msg("In the terminal")],
  ["previewFocus", msg("In the preview")],
  ["usagePageOpen", msg("On the usage page")],
  ["modelPickerOpen", msg("In the model picker")],
  ["composerFocus", msg("In the composer")],
  ["composerFocus && turnRunning", msg("In the composer during a reply")],
  ["composerFocus && draftThreadRoute", msg("In a new conversation draft")],
  ["composerFocus && !draftThreadRoute", msg("In an existing conversation composer")],
  ["!terminalFocus && !editableFocus", msg("Outside terminals and text fields")],
  ["!terminalFocus && !previewFocus", msg("Outside terminals and previews")],
  ["rightPanelOpen && !terminalFocus", msg("Right panel open, outside the terminal")],
  ["modelPickerOpen && isDesktop", msg("Desktop, model picker open")],
  ["!modelPickerOpen && isDesktop", msg("Desktop, model picker closed")],
]);

export function shortcutContext(when: string, resolve: MessageResolver): string {
  const label = shortcutContexts.get(when);
  return label ? resolve(label) : when;
}
