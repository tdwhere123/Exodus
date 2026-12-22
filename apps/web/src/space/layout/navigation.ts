import {
  DEFAULT_NAVIGATION_SECTIONS,
  MAX_EXTENSION_SECTIONS,
  navigationWithEdge,
  navigationWithSections,
  resolveNavigationEdge,
  sameExtensionSection,
  type DockEdge,
  type ExtensionNavigationRef,
  type NavigationSection,
  type NavigationSlotLayout,
} from "../spaceLayout";
import { decodeExtensionSection } from "../spaceLayoutCodec";

type NavigationChange =
  | {
      readonly id: NavigationSection["id"];
      readonly action: "toggleVisible" | "toggleExpanded" | "up" | "down";
    }
  | { readonly action: "reset" };

export interface NavigationActions {
  toggleNavigationExpanded(): void;
  setNavigationEdge(edge: DockEdge): void;
  editNavigation(change: NavigationChange): void;
  setExtensionSection(ref: ExtensionNavigationRef, present: boolean): boolean;
}

export function createNavigationActions(
  read: () => NavigationSlotLayout,
  write: (navigation: NavigationSlotLayout) => void,
): NavigationActions {
  return {
    toggleNavigationExpanded() {
      const slot = read();
      write({ ...slot, expanded: !slot.expanded });
    },
    setNavigationEdge(edge) {
      const slot = read();
      if (resolveNavigationEdge(slot) === edge) return;
      write(navigationWithEdge(slot, edge));
    },
    editNavigation(change) {
      const slot = read();
      if (change.action === "reset") {
        if (slot.sections) write(navigationWithSections(slot, DEFAULT_NAVIGATION_SECTIONS));
        return;
      }
      const next = [...(slot.sections ?? DEFAULT_NAVIGATION_SECTIONS)];
      const index = next.findIndex((section) => section.id === change.id);
      const section = next[index];
      if (!section) return;
      if (change.action === "up" || change.action === "down") {
        const to = index + (change.action === "up" ? -1 : 1);
        if (!next[to]) return;
        next[index] = next[to];
        next[to] = section;
      } else {
        const key = change.action === "toggleVisible" ? "visible" : "expanded";
        next[index] = { ...section, [key]: !section[key] };
      }
      write(navigationWithSections(slot, next));
    },
    setExtensionSection(input, present) {
      const ref = decodeExtensionSection(input);
      if (!ref) return false;
      const { extensionSections = [], ...slot } = read();
      const index = extensionSections.findIndex((section) => sameExtensionSection(section, ref));
      if ((index !== -1) === present) return true;
      if (present && extensionSections.length >= MAX_EXTENSION_SECTIONS) return false;
      const next = present
        ? [...extensionSections, ref]
        : extensionSections.filter((_, position) => position !== index);
      write(next.length ? { ...slot, extensionSections: next } : slot);
      return true;
    },
  };
}
