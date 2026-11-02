/**
 * UI-only state (§18.8): selection, drafts, expand/collapse.
 * Must NOT be treated as server business truth.
 */
import { useSyncExternalStore } from "react";

export type NavId =
  | "inbox"
  | "agents"
  | "rooms"
  | "work-items"
  | "approvals"
  | "artifacts"
  | "automation"
  | "workspaces"
  | "settings"
  | "setup";

export type UiState = {
  nav: NavId;
  selectedId: string | null;
  inspectorOpen: boolean;
  theme: "light" | "dark";
  draftByRoom: Record<string, string>;
  expanded: Record<string, boolean>;
  /** Demo state picker for §18.3 surfaces (review-only). */
  demoStateKey: string;
};

let state: UiState = {
  nav: "inbox",
  selectedId: null,
  inspectorOpen: true,
  theme: "light",
  draftByRoom: {},
  expanded: {},
  demoStateKey: "default",
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function getUiState(): UiState {
  return state;
}

export function setUiState(patch: Partial<UiState>): void {
  state = { ...state, ...patch };
  emit();
}

export function setDraft(roomId: string, text: string): void {
  state = {
    ...state,
    draftByRoom: { ...state.draftByRoom, [roomId]: text },
  };
  emit();
}

export function toggleExpanded(key: string): void {
  state = {
    ...state,
    expanded: { ...state.expanded, [key]: !state.expanded[key] },
  };
  emit();
}

export function subscribeUi(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useUiState(): UiState {
  return useSyncExternalStore(subscribeUi, getUiState, getUiState);
}
