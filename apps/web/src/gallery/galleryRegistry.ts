import type { ReactNode } from "react";

import type { ExodusThemeId } from "~/ui/theme";

export type ExhibitState = "normal" | "loading" | "empty" | "error" | "interactive";

export const GALLERY_STATES: readonly ExhibitState[] = [
  "normal",
  "loading",
  "empty",
  "error",
  "interactive",
];

export type GalleryLocale = "zh" | "en";
export type GalleryViewport = "wide" | "narrow" | "full";

export interface ExhibitRenderContext {
  readonly state: ExhibitState;
  readonly theme: ExodusThemeId;
  readonly locale: GalleryLocale;
  readonly viewport: GalleryViewport;
}

export interface GalleryExhibit {
  readonly id: string;
  /** GT messages resolved by the active Gallery provider. */
  readonly title: string;
  readonly domain: string;
  readonly description: string;
  readonly render: (ctx: ExhibitRenderContext) => ReactNode;
}

export interface GalleryRegistry {
  register(exhibit: GalleryExhibit): void;
  registerAll(exhibits: readonly GalleryExhibit[]): void;
  list(): readonly GalleryExhibit[];
  get(id: string): GalleryExhibit | undefined;
}

function createGalleryRegistry(initial?: readonly GalleryExhibit[]): GalleryRegistry {
  const exhibits = new Map<string, GalleryExhibit>();

  const register = (exhibit: GalleryExhibit) => {
    exhibits.set(exhibit.id, exhibit);
  };

  if (initial) {
    for (const exhibit of initial) {
      register(exhibit);
    }
  }

  return {
    register,
    registerAll: (items) => {
      for (const item of items) {
        register(item);
      }
    },
    list: () => [...exhibits.values()],
    get: (id) => exhibits.get(id),
  };
}

export const defaultGalleryRegistry = createGalleryRegistry();
