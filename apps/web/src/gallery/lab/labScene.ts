import { createContext, use, useSyncExternalStore } from "react";
import type { SettingsSectionId } from "~/domains/settings/settingsTypes";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import type { DockDragController } from "~/space/dock/useDockDrag";
import type { SpaceStore } from "~/space/spaceStore";
import type { useSpecimenDirectory } from "../specimen/conversation/useSpecimenDirectory";
import { pick } from "../specimen/i18n/localizedCopy";
import type { useSpecimenSettings } from "../specimen/settings/useSpecimenSettings";
import { useConversationClock, useDeskPeers } from "./desk/DeskConversations";
import type { useDeskNavigation } from "./desk/DeskNavigation";
import type { DeskRooms } from "./desk/deskRooms";
import { useLabClockValue } from "./labClock";
import { target, useLabConversation } from "./LabComposer";
import type { LabRenderContext } from "./labExperiment";
import { WorkContext } from "./streaming/WorkReplay";

export type Placement = "corner" | "page" | "rail" | "topbar" | "glide" | "collage";
interface Scene extends LabRenderContext {
  readonly placement: Placement;
  readonly islandId: string;
  readonly startDragRef: React.RefObject<DockDragController["startTabDrag"] | null>;
  readonly navigation: ReturnType<typeof useDeskNavigation>;
  readonly directory: ReturnType<typeof useSpecimenDirectory>;
  readonly rooms: DeskRooms;
  readonly fixtures: ReturnType<typeof useSpecimenSettings>;
  readonly store: SpaceStore;
  readonly slot: RightDockSlot;
  readonly setSlot: (slot: RightDockSlot) => void;
  readonly openSettings: (section: SettingsSectionId | "extensions") => void;
  readonly pending: boolean;
  readonly resolve: () => void;
}
export const SceneContext = createContext<Scene | null>(null);

export function useScene() {
  const scene = use(SceneContext);
  if (!scene) throw new Error("Missing workspace fixture");
  return scene;
}

export function usePresence() {
  const { clock: primary, locale, placement } = useScene();
  const clock = useConversationClock(primary);
  const work = use(WorkContext);
  const { firstMeeting } = useLabConversation();
  const replying = useLabClockValue(clock, (s) => s.timeMs < clock.duration);
  if (firstMeeting)
    return {
      replying: false,
      label: pick({ zh: "初次见面", en: "First meeting" }, locale),
      pose: undefined,
    };
  const label = replying
    ? pick({ zh: "正在回复", en: "Replying" }, locale)
    : placement === "collage"
      ? pick({ zh: "已回复", en: "Replied" }, locale)
      : pick({ zh: "示例回复已结束", en: "Sample reply finished" }, locale);
  return { replying, label: work?.presence ?? label, pose: work?.pose };
}

export function useDeskLayout(store: SpaceStore) {
  const { views: conversationViews } = useDeskPeers();
  const { effectiveLayout, viewConversationId } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
  );
  const selected =
    conversationViews.find((c) => c.owner.conversationId === viewConversationId)?.owner ?? target;
  return { effectiveLayout, selected, viewConversationId };
}
