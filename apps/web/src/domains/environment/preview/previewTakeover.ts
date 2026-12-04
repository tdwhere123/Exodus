import type { PreviewStreamControl } from "@exodus/client-runtime/workspace";

import type { AiTakeoverPhase } from "~/domains/files/writer-status/FileWriterBanner";

export function previewStreamPhase(control: PreviewStreamControl | null): AiTakeoverPhase {
  if (control === null) return "unknown";
  switch (control.controller) {
    case "agent":
      return "agent";
    case "you":
      return "you";
    case "another-viewer":
      return "another";
    case "unclaimed":
      return "idle";
  }
}

export interface DesktopPreviewTakeover {
  readonly phase: "agent" | "unknown";
  readonly actor: string | null;
  readonly step: string | null;
}

/** Desktop Electron owns the real page. This only describes what the snapshot can show. */
export function desktopPreviewTakeover(input: {
  readonly automationOwner?: string | null;
  readonly navigating: boolean;
  readonly pageTitle: string | null;
}): DesktopPreviewTakeover | null {
  const actor = input.automationOwner?.trim() ?? "";
  if (actor.length === 0 && !input.navigating && input.pageTitle === null) return null;
  return {
    phase: actor.length > 0 ? "agent" : "unknown",
    actor: actor.length > 0 ? actor : null,
    step: input.pageTitle,
  };
}
